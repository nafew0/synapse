"""Keep a workbook's last results, so a change of wording does not start LibreOffice again.

`Snapshot` records what decides the results and the look of a workbook: every number, formula and
style, and any text a formula reads. When the next build matches it, the results saved from the
last run are still right. Anything that cannot be proven unchanged counts as changed.
"""

import hashlib
import json
import shutil
import zipfile
from pathlib import Path

from openpyxl.formula.tokenizer import Token
from openpyxl.xml.functions import tostring

from cache import graft
from formulas import Unknown, formula_text, function_name, parse_ref, tokens_of

# Results that can change while the workbook stays the same, or that read cells no reference names.
VOLATILE = {"TODAY", "NOW", "RAND", "RANDBETWEEN", "RANDARRAY", "INDIRECT", "OFFSET", "CELL", "INFO", "SUBTOTAL", "AGGREGATE"}
IGNORED_PARTS = ("docProps/", "xl/comments", "xl/worksheets/sheet", "xl/sharedStrings.xml", "xl/workbook.xml", "xl/calcChain.xml", "[Content_Types].xml")
VERSION = 1


def referenced(workbook):
    """The ranges the formulas read, or None when they cannot all be told from the formulas."""
    refs = {}
    for ws in workbook.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                text = formula_text(cell.value)
                if not text:
                    if cell.data_type == "f":
                        return None
                    continue
                try:
                    tokens = tokens_of(text)
                except Unknown:
                    return None
                for token in tokens:
                    if token.type == Token.FUNC and token.subtype == Token.OPEN and function_name(token) in VOLATILE:
                        return None
                    if token.type == Token.OPERAND and token.subtype == Token.RANGE:
                        ref = parse_ref(token.value, ws.title)
                        if ref is None or ":" in ref.sheet:
                            return None
                        refs.setdefault(ref.sheet.lower(), set()).add(ref[1:])
    return refs


def is_read(refs, row, column):
    return any(c1 <= column <= c2 and r1 <= row <= r2 for c1, r1, c2, r2 in refs)


def dimensions(ws):
    columns = [(key, d.min, d.max, d.width, d.hidden, d.outlineLevel) for key, d in sorted(ws.column_dimensions.items())]
    rows = [(key, d.height, d.hidden, d.outlineLevel) for key, d in sorted(ws.row_dimensions.items())]
    return columns, rows


def layout(ws):
    page = [ws.page_setup, ws.page_margins, ws.print_options, ws.sheet_format, ws.sheet_properties]
    return repr([
        ws.title, ws.sheet_state, dimensions(ws), sorted(str(m) for m in ws.merged_cells.ranges),
        [repr(part) for part in page], tostring(ws.HeaderFooter.to_tree("headerFooter")),
        str(ws.print_area), ws.print_title_rows, ws.print_title_cols, ws.freeze_panes,
        [(str(r.sqref), [repr(rule) for rule in r.rules]) for r in ws.conditional_formatting],
        [b.id for b in ws.row_breaks.brk], [b.id for b in ws.col_breaks.brk],
    ])


def other_parts(path):
    """Styles, charts, pictures and the rest, byte for byte."""
    with zipfile.ZipFile(path) as archive:
        for name in sorted(archive.namelist()):
            if not name.startswith(IGNORED_PARTS):
                yield name.encode()
                yield archive.read(name)


def snapshot(path, workbook):
    """{'key': ..., 'texts': {...}}, or None when a rerun is always needed."""
    refs = referenced(workbook)
    if refs is None:
        return None
    digest = hashlib.sha256(f"{VERSION}|{workbook.epoch}".encode())
    texts = {}
    for ws in workbook.worksheets:
        digest.update(layout(ws).encode())
        reads = refs.get(ws.title.lower(), ())
        for row in ws.iter_rows():
            for cell in row:
                if cell.value is None and not cell.has_style:
                    continue
                value = cell.value
                if isinstance(value, str) and not formula_text(value) and not is_read(reads, cell.row, cell.column):
                    texts[f"{ws.title}!{cell.coordinate}"] = value
                    value = "text"
                digest.update(repr((cell.coordinate, value, cell.style_id)).encode())
    for chunk in other_parts(path):
        digest.update(chunk)
    return {"key": digest.hexdigest(), "texts": texts}


def longer(before, now):
    """Wording that grew enough to spill or wrap, so the printed page has to be looked at again."""
    return any(len(text) > len(before.get(cell, "")) * 1.2 + 4 or text.count("\n") > before.get(cell, "").count("\n")
               for cell, text in now.items())


class Results:
    """The last run's snapshot and computed copy, kept in the qa folder beside the printed page."""

    def __init__(self, folder, stem):
        self.note = Path(folder) / f"{stem}-results.json"
        self.copy = Path(folder) / f"{stem}-results.xlsx"

    def match(self, now):
        """'same' when only wording changed, 'longer' when it also grew, else None."""
        if now is None or not (self.note.exists() and self.copy.exists()):
            return None
        try:
            before = json.loads(self.note.read_text())
        except ValueError:
            return None
        if before.get("key") != now["key"]:
            return None
        return "longer" if longer(before["texts"], now["texts"]) else "same"

    def restore(self, path):
        return graft(self.copy, path)

    def save(self, now, path):
        self.forget()
        if now is not None:
            shutil.copy2(path, self.copy)
            self.note.write_text(json.dumps(now, ensure_ascii=False))

    def forget(self):
        self.note.unlink(missing_ok=True)
        self.copy.unlink(missing_ok=True)
