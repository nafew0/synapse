"""Fill a copy of an institution's Excel form from a format bundle and the values in content.json.

    python3 fill_xlsx.py <name>.format.json content.json <output>.xlsx

The original layout stays as uploaded: merges, borders, fonts, print setup and formulas. Sample
data in the spec's `clear` cells is removed, missing values become highlighted placeholders, item
rows are added when there are more items than the blank form has, and every formula gets its
computed value so the file shows totals before Excel recalculates.
Prints a JSON report: placeholders, missing required fields and the table total.
"""

import json
import re
import shutil
import sys
import tempfile
import zipfile
from copy import copy
from pathlib import Path

from lxml import etree
from openpyxl import load_workbook
from openpyxl.styles import PatternFill
from openpyxl.utils import column_index_from_string, get_column_letter

import compute
from common import Bundle, Values, is_blank, load_content, plain

HIGHLIGHT = PatternFill(fill_type="solid", start_color="FFFF00", end_color="FFFF00")
REF = re.compile(r"(\$?)([A-Z]{1,3})(\$?)([0-9]+)")
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def top_left(ws, ref):
    """The writable cell for `ref`: the top-left one when it sits inside a merge."""
    for merged in ws.merged_cells.ranges:
        if ref in merged:
            return ws.cell(row=merged.min_row, column=merged.min_col)
    return ws[ref]


def write(ws, ref, value, hole):
    cell = top_left(ws, ref)
    cell.value = value
    if hole:
        cell.fill = HIGHLIGHT


def shift_formula(formula, at, count):
    """Moves every reference at or below row `at` down by `count` rows."""

    def move(match):
        col_abs, col, row_abs, row = match.groups()
        row = int(row)
        return f"{col_abs}{col}{row_abs}{row + count if row >= at else row}"

    return REF.sub(move, formula)


def insert_rows(ws, at, count, style_row):
    """Inserts rows before `at`, keeping merges, row heights, styles and formulas in step."""
    moved = [rng for rng in list(ws.merged_cells.ranges) if rng.min_row >= at]
    for rng in moved:
        ws.unmerge_cells(str(rng))
    heights = {
        row: ws.row_dimensions[row].height for row in range(at, ws.max_row + 1)
        if ws.row_dimensions[row].height is not None
    }
    ws.insert_rows(at, count)
    for rng in moved:
        rng.shift(0, count)
        ws.merge_cells(rng.coord)
    for row in sorted(heights, reverse=True):
        ws.row_dimensions[row + count].height = heights[row]
    for offset in range(count):
        row = at + offset
        ws.row_dimensions[row].height = ws.row_dimensions[style_row].height
        for col in range(1, ws.max_column + 1):
            source = ws.cell(row=style_row, column=col)
            target = ws.cell(row=row, column=col)
            if source.has_style:
                target._style = copy(source._style)
    for row in ws.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                cell.value = shift_formula(cell.value, at, count)


def retarget(formula, from_row, to_row):
    return REF.sub(
        lambda m: f"{m.group(1)}{m.group(2)}{m.group(3)}{to_row if int(m.group(4)) == from_row else m.group(4)}",
        formula,
    )


def fill_table(ws, table, items, values):
    """Writes item rows; returns (first row, last row) of the table after any inserted rows."""
    start, end = (int(part) for part in table["rows"].split(":"))
    columns = table.get("columns", {})
    fields = table.get("fields", {})
    keep = set(table.get("keepFormulas", []))
    serial = table.get("serialColumn")
    templates = {
        col: next(
            (
                ws[f"{col}{row}"].value for row in range(start, end + 1)
                if isinstance(ws[f"{col}{row}"].value, str) and ws[f"{col}{row}"].value.startswith("=")
            ),
            None,
        )
        for col in keep
    }
    template_rows = {
        col: next(
            (row for row in range(start, end + 1) if ws[f"{col}{row}"].value == formula), start
        )
        for col, formula in templates.items()
    }
    extra = max(0, len(items) - (end - start + 1))
    if extra:
        # Inserting above the last item row, as Excel does, stretches SUM ranges over the new rows.
        insert_rows(ws, end, extra, max(start, end - 1))
        template_rows = {col: row + extra if row >= end else row for col, row in template_rows.items()}
        end += extra
    number_formats = {
        col: ws[f"{col}{start}"].number_format for col, name in columns.items()
        if fields.get(name, {}).get("type") == "number"
    }
    for offset, row in enumerate(range(start, end + 1)):
        item = items[offset] if offset < len(items) else None
        for col, name in columns.items():
            if col in keep:
                continue
            cell = top_left(ws, f"{col}{row}")
            if item is None:
                cell.value = None
                continue
            if col == serial:
                cell.value = offset + 1
                continue
            value = item.get(name)
            field = fields.get(name, {})
            if is_blank(value):
                cell.value = field.get("placeholder") or f"[{field.get('label') or name}]"
                cell.fill = HIGHLIGHT
                values.placeholders.append(
                    (f"items.{offset}.{name}", f"{table.get('label', 'Items')} row {offset + 1}: {field.get('label') or name}")
                )
            elif field.get("type") == "number":
                number = compute.to_number(value)
                cell.value = number if number is not None else value
                if cell.number_format == "General" and number_formats.get(col, "General") != "General":
                    cell.number_format = number_formats[col]
            else:
                cell.value = value
        if serial and serial not in columns:
            top_left(ws, f"{serial}{row}").value = offset + 1 if item is not None else None
        for col, formula in templates.items():
            cell = ws[f"{col}{row}"]
            cell.value = retarget(formula, template_rows[col], row) if item is not None else None
    return start, end, extra


def shift_ref(ref, after, count):
    """A cell below the table's blank rows moves down with the rows inserted above it."""
    match = REF.fullmatch(ref)
    if not match or not count or int(match.group(4)) <= after:
        return ref
    return f"{match.group(2)}{int(match.group(4)) + count}"


class Evaluator:
    """Enough of Excel to give a form's formulas their values: + - * / ( ), cells, SUM(range)."""

    TOKEN = re.compile(r"\s*(?:(SUM)\(|(\$?[A-Z]{1,3}\$?[0-9]+(?::\$?[A-Z]{1,3}\$?[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)|(.))")

    def __init__(self, ws):
        self.ws = ws
        self.cache = {}

    def value(self, ref):
        ref = ref.replace("$", "")
        if ref in self.cache:
            return self.cache[ref]
        self.cache[ref] = 0
        raw = self.ws[ref].value
        if isinstance(raw, str) and raw.startswith("="):
            result = self.formula(raw[1:])
        elif isinstance(raw, (int, float)) and not isinstance(raw, bool):
            result = raw
        elif isinstance(raw, str) and re.fullmatch(r"\s*-?[\d,]+(?:\.\d+)?\s*", raw):
            result = compute.to_number(raw)
        else:
            result = 0
        self.cache[ref] = result
        return result

    def range_sum(self, rng):
        first, last = rng.replace("$", "").split(":")
        c1, r1 = REF.match(first).group(2), int(REF.match(first).group(4))
        c2, r2 = REF.match(last).group(2), int(REF.match(last).group(4))
        total = 0
        for col in range(column_index_from_string(c1), column_index_from_string(c2) + 1):
            for row in range(r1, r2 + 1):
                value = self.value(f"{get_column_letter(col)}{row}")
                total += value if isinstance(value, (int, float)) else 0
        return total

    def formula(self, text):
        python = []
        position = 0
        for match in self.TOKEN.finditer(text):
            position = match.end()
            func, ref, number, other = match.groups()
            if func:
                python.append("_sum(")
            elif ref and ":" in ref:
                python.append(f"_range({ref!r})")
            elif ref:
                python.append(f"_cell({ref!r})")
            elif number:
                python.append(number)
            elif other in "+-*/(),":
                python.append(other)
            elif other.strip():
                return None
        if position != len(text):
            return None
        try:
            result = eval(  # noqa: S307 - only arithmetic tokens built above reach here
                "".join(python),
                {"__builtins__": {}},
                {"_sum": lambda *xs: sum(xs), "_range": self.range_sum, "_cell": self.value},
            )
        except Exception:
            return None
        return int(result) if isinstance(result, float) and result.is_integer() else result


def sheet_part(archive, sheet_name):
    workbook = etree.fromstring(archive.read("xl/workbook.xml"))
    rels = etree.fromstring(archive.read("xl/_rels/workbook.xml.rels"))
    targets = {rel.get("Id"): rel.get("Target") for rel in rels}
    for sheet in workbook.iter(f"{{{MAIN_NS}}}sheet"):
        if sheet.get("name") == sheet_name:
            target = targets[sheet.get(f"{{{REL_NS}}}id")].lstrip("/")
            return target if target.startswith("xl/") else f"xl/{target}"
    return None


def write_cached_values(path, sheet_name, results):
    """Puts each formula's value in the file and asks Excel to recalculate on open."""
    with zipfile.ZipFile(path) as archive:
        part = sheet_part(archive, sheet_name)
        items = {info.filename: archive.read(info.filename) for info in archive.infolist()}
    sheet = etree.fromstring(items[part])
    for cell in sheet.iter(f"{{{MAIN_NS}}}c"):
        if cell.find(f"{{{MAIN_NS}}}f") is None or cell.get("r") not in results:
            continue
        result = results[cell.get("r")]
        if not isinstance(result, (int, float)):
            continue
        cell.attrib.pop("t", None)
        v = cell.find(f"{{{MAIN_NS}}}v")
        if v is None:
            v = etree.SubElement(cell, f"{{{MAIN_NS}}}v")
        v.text = repr(result) if isinstance(result, float) else str(result)
    items[part] = etree.tostring(sheet, xml_declaration=True, encoding="UTF-8", standalone=True)
    workbook = etree.fromstring(items["xl/workbook.xml"])
    calc = workbook.find(f"{{{MAIN_NS}}}calcPr")
    if calc is None:
        calc = etree.SubElement(workbook, f"{{{MAIN_NS}}}calcPr")
    calc.set("fullCalcOnLoad", "1")
    items["xl/workbook.xml"] = etree.tostring(workbook, xml_declaration=True, encoding="UTF-8", standalone=True)
    with tempfile.NamedTemporaryFile(delete=False, suffix=".xlsx") as handle:
        temp = handle.name
    with zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in items.items():
            archive.writestr(name, data)
    shutil.move(temp, path)


def fill(bundle, content, out):
    spec = bundle.spec
    wb = load_workbook(bundle.original)
    for name in spec.get("dropSheets", []):
        if name in wb.sheetnames and name != spec["sheet"]:
            del wb[name]
    ws = wb[spec["sheet"]]
    wb.active = wb.sheetnames.index(spec["sheet"])
    values = Values(spec.get("fields", {}), content, bundle.lang)
    table = spec.get("table")
    first = last = None
    after, extra = 0, 0
    if table:
        items = content.get("items") or []
        after = int(table["rows"].split(":")[1])
        first, last, extra = fill_table(ws, table, items, values)
    for ref in spec.get("clear", []):
        top_left(ws, shift_ref(ref, after, extra)).value = None

    evaluator = Evaluator(ws)
    if table and table.get("totalColumn"):
        col = table["totalColumn"]
        values.table_total = sum(
            value for value in (evaluator.value(f"{col}{row}") for row in range(first, last + 1))
            if isinstance(value, (int, float))
        ) if content.get("items") else None

    for name, field in spec.get("fields", {}).items():
        if field.get("type") == "choice":
            chosen = values.raw(name)
            for key, ref in (field.get("options") or {}).items():
                cell = top_left(ws, shift_ref(ref, after, extra))
                label = re.sub(r"^\S+\s+(?=\S)", "", str(cell.value)) if str(cell.value or "").startswith(field.get("mark", "✔")) else cell.value
                cell.value = f"{field.get('mark', '✔')} {label}" if key == chosen else label
            if chosen is None:
                values.text(name)
            continue
        if not field.get("cell"):
            continue
        ref = shift_ref(field["cell"], after, extra)
        if field.get("template"):
            text, hole = values.fill_template(field["template"])
            write(ws, ref, text, hole)
            continue
        text, filled = values.text(name)
        text = plain(text)
        if filled and field.get("type") == "number":
            number = compute.to_number(text)
            text = number if number is not None else text
        write(ws, ref, text, not filled)

    wb.save(out)
    results = {}
    evaluator = Evaluator(ws)
    for row in ws.iter_rows():
        for cell in row:
            if isinstance(cell.value, str) and cell.value.startswith("="):
                results[cell.coordinate] = evaluator.formula(cell.value[1:])
    write_cached_values(out, spec["sheet"], results)
    report = values.report()
    report["file"] = str(out)
    if table:
        report["table_rows"] = f"{first}:{last}"
        report["table_total"] = values.table_total
    return report


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    bundle = Bundle(sys.argv[1])
    if bundle.spec.get("kind") != "xlsx-cells":
        sys.exit("This format is a Word layout: use build_docx.py")
    report = fill(bundle, load_content(sys.argv[2]), Path(sys.argv[3]))
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
