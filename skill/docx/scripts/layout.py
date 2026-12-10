"""Build a Word file from a layout spec that cites the reader's text instead of retyping it.

    python3 layout.py units <elements.json> <source pdf or image> > units.json
    python3 layout.py build <layout.json> <elements.json> <source pdf or image> <out.docx> [--report r.json]

read_document writes <name>.layout.json as {"units": [...], "plan": {...}}: the backend numbered the
units and the vision model cited them. A bare plan ({"blocks": ...}) is also taken; its units are
then numbered here from the elements.

A model sees the page image and the numbered units (lines, table cells, pictures) and writes the
spec: which units form a heading, paragraph, list or table, what sits side by side, and where to
crop the handwriting. This script copies each unit's text exactly as read, so the model decides
structure only and can never change a word or a number. It then checks that every unit appears
once, that no column is too narrow and that Bangla runs use Nikosh, and prints the report.
Before building it puts right what the scan clearly shows and the plan missed (a picture stacked
against the text beside it; a one-line block's alignment), with a "note:" for each change, and
after it prints a "layout:" line for each block still placed differently from the scan. Those
lines do not fail the check.
Exit code: 0 passed, 2 the checks failed (the file is still written), 1 the build broke.
"""

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor
from PIL import Image, ImageDraw, ImageOps

sys.path.insert(0, str(Path(__file__).resolve().parent))
from elements_spec import table_rows, with_colons  # noqa: E402
from letter import P_PR_ORDER, TBL_PR_ORDER, insert_ordered  # noqa: E402
from office.embed import embed_font  # noqa: E402

A4 = (21.0, 29.7)
LATIN_FONT = "Times New Roman"
BANGLA_FONT = "Nikosh"
SIZES = {"small": 9.0, "normal": 11.0, "large": 14.0, "title": 18.0}
ALIGN = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}
BANGLA = re.compile("[ঀ-৿]")
SPLIT_REF = re.compile(r"^([^<>]+)([<>])(.+)$")
ROW_REF = re.compile(r"^(e\d+)\.r(\d+)$")
CELL_BULLET = re.compile(r"(?<=[^\d\s])\s+(?=[*•●▪]\s)")
LIST_MARKER = re.compile(r"^\s*((?:[০-৯\d]+(?:\s*[-–]\s*[০-৯\d]+)?|[a-zA-Zক-হ])\s*[।.)]|[•\-–])\s*")
MIN_COLUMN_CM = 1.0
MIN_MARGIN_CM, MAX_MARGIN_CM = 1.0, 3.0
PICTURE_TYPES = {"Image", "Picture", "Figure"}
BLOCK_TYPES = {"text", "list", "table", "picture", "spacer", "rule", "row", "page_break"}
HEX_COLOR = re.compile(r"^#?([0-9a-fA-F]{6})$")
INK_CHROMA = 48
RULE_STYLES = {"thin": ("single", 6), "thick": ("single", 18)}
DOUBLE_RULE = ("thickThinSmallGap", 18)
# Pictures cut from among printed lines: any line the plan places as text is painted out of them,
# so a signature does not carry the name printed under it, or a logo the office name beside it.
MASKED_KINDS = {"signature", "handwriting", "initials", "logo", "figure"}
MASK_PAD = 2
HAND_KINDS = {"signature", "handwriting", "initials"}
# A handwriting box that loses more than this share of its ink to masked print was drawn over print.
KEPT_INK = 0.4
INK = 200


def box_of(element, width, height):
    """The element's box on a 0–1000 page grid, or None."""
    coordinates = (element.get("metadata") or {}).get("coordinates") or {}
    if isinstance(coordinates, list):
        # A table the reader joined across pages carries one box per page; the first places it.
        coordinates = coordinates[0] if coordinates else {}
    points = coordinates.get("points")
    if not points:
        return None
    lw, lh = coordinates.get("layout_width") or width, coordinates.get("layout_height") or height
    xs, ys = [p[0] / lw for p in points], [p[1] / lh for p in points]
    return [round(min(xs) * 1000), round(min(ys) * 1000), round(max(xs) * 1000), round(max(ys) * 1000)]


def page_images(source, qa):
    """One image per page, in order. A PDF is rendered at 150 dpi; an image is its own page."""
    source = Path(source)
    if source.suffix.lower() != ".pdf":
        return [source]
    qa.mkdir(parents=True, exist_ok=True)
    if shutil.which("pdftoppm"):
        subprocess.run(["pdftoppm", "-r", "150", "-png", str(source), str(qa / "page")], check=True)
        return sorted(qa.glob("page-*.png"))
    import pymupdf  # only where poppler is missing, as on a developer's Mac

    paths = []
    for number, page in enumerate(pymupdf.open(source), 1):
        path = qa / f"page-{number:02d}.png"
        page.get_pixmap(dpi=150).save(path)
        paths.append(path)
    return paths


def page_of(element):
    return int((element.get("metadata") or {}).get("page_number") or 1)


def units(elements, size):
    """Every piece of text and every picture the reader returned, each with an id and its page."""
    found = []
    for index, element in enumerate(elements):
        kind = element.get("type")
        box = box_of(element, *size)
        page = page_of(element)
        text = element.get("text") or ""
        html = (element.get("metadata") or {}).get("text_as_html")
        if kind in PICTURE_TYPES:
            found.append({"id": f"e{index}", "kind": "picture", "page": page, "box": box, "caption": text.strip()})
        elif kind == "Table" and html:
            rows = table_rows(html)
            columns = max((sum(cell.get("colspan", 1) for cell in row if not cell.get("covered")) for row in rows), default=0)
            found.append({"id": f"e{index}", "kind": "table", "page": page, "box": box, "rows": len(rows), "cols": columns})
            for r, row in enumerate(rows):
                for c, cell in enumerate(row):
                    if cell.get("covered"):
                        continue
                    found.append({
                        "id": f"e{index}.r{r}c{c}", "kind": "cell", "text": cell["text"].strip(),
                        "page": page, "box": box, "row": r, "col": c,
                        "rowspan": cell.get("rowspan", 1), "colspan": cell.get("colspan", 1),
                    })
        else:
            lines = [line.strip() for line in text.split("\n") if line.strip()]
            for number, line in enumerate(lines):
                found.append({"id": f"e{index}.l{number}", "kind": "line", "text": line, "page": page, "box": box})
    return found


def ink_pixels(image):
    return sum(ImageOps.grayscale(image).histogram()[:INK])


def cited_refs(blocks):
    """Every unit id the plan places as text, a split ref counted as its unit."""
    found = set()
    for block in blocks if isinstance(blocks, list) else []:
        block = normal_block(block)
        if block is None:
            continue
        refs = list(block.get("refs") or []) if isinstance(block.get("refs"), list) else []
        for item in block.get("items") or [] if isinstance(block.get("items"), list) else []:
            refs += item.get("refs") or [] if isinstance(item, dict) else [item]
        for row in block.get("rows") or [] if isinstance(block.get("rows"), list) else []:
            for cell in as_row(row):
                refs += as_cell(cell).get("refs") or []
        found.update(SPLIT_REF.sub(r"\1", ref) for ref in refs if isinstance(ref, str))
        for column in block.get("columns") or [] if isinstance(block.get("columns"), list) else []:
            if isinstance(column, dict):
                found |= cited_refs(column.get("blocks"))
    return found


def printed_lines(elements, pages):
    """Unit id -> (page, box on the 0-1000 grid) for each read line found where it printed. A block
    of several lines is split with the rules path's line finder; one that cannot be matched to the
    scan gives no boxes, and its pictures are cut as drawn."""
    try:
        from scan_to_docx import place_lines
    except ImportError:
        return {}
    found = {}
    for index, element in enumerate(elements):
        metadata = element.get("metadata") or {}
        coordinates = metadata.get("coordinates")
        lines = [line.strip() for line in (element.get("text") or "").split("\n") if line.strip()]
        page = int(metadata.get("page_number") or 1)
        if not lines or not isinstance(coordinates, dict) or element.get("type") in PICTURE_TYPES or page > len(pages):
            continue
        with Image.open(pages[page - 1]) as image:
            size = image.size
            placed = [element] if len(lines) == 1 else place_lines(element, image.convert("RGB")) if element.get("type") != "Table" else None
        boxes = [box_of(line, *size) for line in (placed or [])][: len(lines)]
        for number, box in enumerate(boxes):
            below = boxes[number + 1] if number + 1 < len(boxes) else None
            if box is None and below:
                # The finder gave this line's pieces to handwriting beside it (a signer's name under
                # the handwritten date): it sits one line above the line under it.
                height = below[3] - below[1]
                box = [below[0], below[1] - height - 1, below[2], below[1] - 1]
            if box:
                found[f"e{index}.l{number}"] = (page, box)
    return found


def colour(value, ink=True):
    """The hex colour the plan read off the scan, or None. Text ("ink") keeps a colour only when it
    is clearly coloured: a faded or grey-tinted scan of black print stays black."""
    match = HEX_COLOR.match(value.strip()) if isinstance(value, str) else None
    if not match:
        return None
    hex_value = match.group(1).upper()
    channels = [int(hex_value[i : i + 2], 16) for i in (0, 2, 4)]
    if ink and max(channels) - min(channels) < INK_CHROMA:
        return None
    return hex_value


def set_run(run, size, bold=False, color=None):
    run.font.size = Pt(size)
    run.font.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    r_pr = run._element.get_or_add_rPr()
    fonts = r_pr.find(qn("w:rFonts"))
    if fonts is None:
        fonts = OxmlElement("w:rFonts")
        r_pr.insert(0, fonts)
    for slot in ("w:ascii", "w:hAnsi", "w:eastAsia"):
        fonts.set(qn(slot), LATIN_FONT)
    fonts.set(qn("w:cs"), BANGLA_FONT)
    size_cs = OxmlElement("w:szCs")
    size_cs.set(qn("w:val"), str(int(round(size * 2))))
    r_pr.append(size_cs)
    if bold:
        r_pr.append(OxmlElement("w:bCs"))
    if BANGLA.search(run.text or ""):
        lang = OxmlElement("w:lang")
        lang.set(qn("w:bidi"), "bn-BD")
        r_pr.append(lang)


def plain(paragraph, space_after=2):
    fmt = paragraph.paragraph_format
    fmt.space_before, fmt.space_after = Pt(0), Pt(space_after)
    fmt.line_spacing = 1.1
    return paragraph


def no_borders(table):
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{edge}")
        element.set(qn("w:val"), "nil")
        borders.append(element)
    insert_ordered(table._tbl.tblPr, borders, TBL_PR_ORDER)


def fixed_table(container, widths_cm, rows, ruled):
    table = container.add_table(rows=rows, cols=len(widths_cm))
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = False
    if ruled:
        table.style = "Table Grid"
    else:
        no_borders(table)
    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    insert_ordered(table._tbl.tblPr, layout, TBL_PR_ORDER)
    for column, width in zip(table.columns, widths_cm):
        column.width = Cm(width)
    for row in table.rows:
        for cell, width in zip(row.cells, widths_cm):
            cell.width = Cm(width)
    return table


def normal_block(block):
    """A block as {"type": ..., ...}. Models sometimes answer {"text": {...}} or give a list's items,
    a table's rows or a row's columns as the bare value; anything else that is not a block is None."""
    if not isinstance(block, dict):
        return None
    if "type" in block or len(block) != 1:
        return block
    kind, body = next(iter(block.items()))
    if kind not in BLOCK_TYPES:
        return block
    if isinstance(body, dict):
        return {"type": kind, **body}
    key = {"list": "items", "table": "rows", "row": "columns", "spacer": "lines"}.get(kind)
    return {"type": kind, key: body} if key else {"type": kind}


def as_cell(cell):
    """A table cell as {"refs": [...]}: a bare id or a list of ids is accepted."""
    if isinstance(cell, dict):
        return cell
    return {"refs": cell if isinstance(cell, list) else [cell]}


def as_row(row):
    return row.get("cells") or [] if isinstance(row, dict) else row if isinstance(row, list) else []


def number(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def shares(values, count):
    """Column shares that add up to one, from the model's widths or evenly."""
    values = [number(v) for v in (values if isinstance(values, list) else []) if number(v) > 0]
    if len(values) != count:
        values = [1.0] * count
    total = sum(values)
    return [v / total for v in values]


def drawn_box(block):
    """A picture block's own page and [x0, y0, x1, y1] box from "box_2d" [ymin, xmin, ymax, xmax] or
    "box"; None for the box when it has neither."""
    page = int(number(block.get("page"), 1)) or 1
    if isinstance(block.get("box_2d"), list) and len(block["box_2d"]) == 4:
        y0, x0, y1, x1 = (number(v, -1) for v in block["box_2d"])
        return page, [x0, y0, x1, y1]
    if isinstance(block.get("box"), list) and len(block["box"]) == 4:
        return page, [number(v, -1) for v in block["box"]]
    return page, None


# Two blocks sit side by side when their heights overlap by this share of the shorter one.
BESIDE = 0.5
# A block that starts this far (0-1000 grid) above the block placed before it is out of order.
OUT_OF_ORDER = 30
SIDE_BY_SIDE_TYPES = {"text", "picture"}


def unit_places(unit_list, lines):
    """Unit id -> (page, box) where the scan shows it: each line found on the page, each picture,
    and each table (which only widens the printed area; table blocks are not moved)."""
    places = dict(lines or {})
    for unit in unit_list:
        if unit["kind"] in ("picture", "table") and unit.get("box"):
            places[unit["id"]] = (unit.get("page", 1), unit["box"])
    return places


def union(boxes):
    return [min(b[0] for b in boxes), min(b[1] for b in boxes), max(b[2] for b in boxes), max(b[3] for b in boxes)]


def block_place(block, places):
    """(page, box) a block covers on the scan, from the units it cites on its first page; None when
    none of them was found."""
    block = normal_block(block)
    if block is None:
        return None
    if block.get("type") == "picture":
        if block.get("ref"):
            return places.get(str(block["ref"]))
        page, box = drawn_box(block)
        return (page, box) if box and all(0 <= v <= 1000 for v in box) else None
    found = [places[ref] for ref in sorted(cited_refs([block])) if ref in places]
    if block.get("type") == "row":
        for column in block.get("columns") or []:
            for leaf in column.get("blocks") or [] if isinstance(column, dict) else []:
                where = block_place(leaf, places)
                if where:
                    found.append(where)
    if not found:
        return None
    page = min(where[0] for where in found)
    return page, union([box for where_page, box in found if where_page == page])


def beside(a, b):
    """Whether two placed blocks are printed side by side: same page, heights overlapping, apart across."""
    (page_a, box_a), (page_b, box_b) = a, b
    if page_a != page_b:
        return False
    overlap = min(box_a[3], box_b[3]) - max(box_a[1], box_b[1])
    shorter = min(box_a[3] - box_a[1], box_b[3] - box_b[1])
    return shorter > 0 and overlap >= BESIDE * shorter and (box_a[2] <= box_b[0] or box_b[2] <= box_a[0])


def describe(block):
    block = normal_block(block) or {}
    ids = sorted(cited_refs([block]))
    if block.get("type") == "picture":
        return f"{block.get('kind', 'picture')} {block.get('ref') or ''}".strip()
    return f"{block.get('type')} {', '.join(ids[:2])}{'…' if len(ids) > 2 else ''}"


def printed_area(places):
    """(left, right) of everything found on the document's pages: the margins a line is aligned
    within. A page with one short line has no margins of its own."""
    boxes = [box for _page, box in places.values()]
    if not boxes:
        return 0, 1000
    return min(b[0] for b in boxes), max(b[2] for b in boxes)


def scan_align(where, area):
    """How a one-line block sits across the printed area: "center", "right", "left", or None."""
    _page, box = where
    left, right = area
    width = right - left
    if width <= 0:
        return None
    before, after = box[0] - left, right - box[2]
    if before < 0.03 * width:
        return "left"
    if after < 0.03 * width and before > 0.3 * width:
        return "right"
    if before > 0.1 * width and abs(before - after) < 0.06 * width:
        return "center"
    return None


def arrange(spec, places):
    """The plan with what the scan clearly shows put right, and a note for each change:
    a picture and the text beside it that the plan stacked are put side by side in a row, and a
    one-line text block without an alignment gets the alignment it has on the scan."""
    blocks = [normal_block(b) for b in spec.get("blocks") or []]
    blocks = [b for b in blocks if b is not None]
    notes = []
    area = printed_area(places)
    arranged = []
    index = 0
    while index < len(blocks):
        block = blocks[index]
        following = blocks[index + 1] if index + 1 < len(blocks) else None
        here = block_place(block, places)
        there = block_place(following, places) if following else None
        types = {block.get("type"), (following or {}).get("type")}
        if here and there and types <= SIDE_BY_SIDE_TYPES and "picture" in types and beside(here, there):
            pair = sorted([(here, block), (there, following)], key=lambda item: item[0][1][0])
            (left_place, left), (right_place, right) = pair
            middle = (left_place[1][2] + right_place[1][0]) / 2
            widths = [max(middle - left_place[1][0], 1), max(right_place[1][2] - middle, 1)]
            arranged.append({"type": "row", "columns": [
                {"width": widths[0], "blocks": [left]}, {"width": widths[1], "blocks": [right]},
            ]})
            notes.append(f"put {describe(left)} and {describe(right)} side by side, as on page {here[0]} of the scan")
            index += 2
            continue
        if block.get("type") == "text" and "align" not in block and len(cited_refs([block])) == 1 and here:
            align = scan_align(here, area)
            if align in ("center", "right"):
                block = {**block, "align": align}
                notes.append(f"aligned {describe(block)} {align}, as on the scan")
        arranged.append(block)
        index += 1
    return {**spec, "blocks": arranged}, notes


def placement_problems(spec, places):
    """Where the plan places blocks differently from the scan, as plain lines. They do not fail the
    check: the file still holds every word, and the rules rebuild would not place them better."""
    problems = []
    area = printed_area(places)
    previous = None
    for block in (normal_block(b) for b in spec.get("blocks") or []):
        if block is None or block.get("type") in ("page_break", "spacer"):
            previous = None if (block or {}).get("type") == "page_break" else previous
            continue
        here = block_place(block, places)
        if here and previous:
            before_block, before = previous
            if beside(before, here):
                problems.append(f"page {here[0]}: {describe(before_block)} and {describe(block)} sit side by side on the scan but are placed one above the other")
            elif here[0] == before[0] and here[1][1] < before[1][1] - OUT_OF_ORDER and here[1][3] <= before[1][1]:
                problems.append(f"page {here[0]}: {describe(block)} is printed above {describe(before_block)} but placed after it")
        if here and block.get("type") == "text" and len(cited_refs([block])) == 1:
            shown = scan_align(here, area)
            placed = block.get("align", "left")
            if shown and isinstance(placed, str) and placed in ALIGN and shown != placed and {shown, placed} != {"left", "justify"}:
                problems.append(f"page {here[0]}: {describe(block)} is {shown}-aligned on the scan but placed {placed}")
        if here:
            previous = (block, here)
    return problems


class Builder:
    def __init__(self, spec, unit_list, pages, qa, lines=None):
        self.spec = spec
        cited = cited_refs(spec.get("blocks"))
        self.masks = [(page, box) for unit_id, (page, box) in (lines or {}).items() if unit_id in cited]
        self.units = {u["id"]: u for u in unit_list}
        self.used = []
        self.unknown = []
        self.bad = []
        self.notes = []
        self.dropped = set()
        self.cells = {}
        for unit in unit_list:
            if unit["kind"] == "cell":
                self.cells.setdefault(unit["id"].split(".")[0], []).append(unit)
        self.pages = pages
        first = self.page_image(1)
        self.pictures = 0
        self.landscape = first.width > first.height
        self.page = (A4[1], A4[0]) if self.landscape else A4
        self.margins = self.page_margins(unit_list)
        self.text_width = self.page[0] - self.margins[1] - self.margins[3]
        self.qa = qa
        self.qa.mkdir(parents=True, exist_ok=True)

    def page_image(self, number):
        with Image.open(self.pages[min(max(number, 1), len(self.pages)) - 1]) as image:
            return image.convert("RGB")

    def page_margins(self, unit_list):
        """The scan's own left and right margins, clamped; fixed top and bottom."""
        boxes = [u["box"] for u in unit_list if u.get("box")]
        if not boxes:
            return [1.5, 2.0, 1.5, 2.0]
        clamp = lambda v: round(min(max(v, MIN_MARGIN_CM), MAX_MARGIN_CM), 2)  # noqa: E731
        left = min(b[0] for b in boxes) / 1000 * self.page[0]
        right = (1000 - max(b[2] for b in boxes)) / 1000 * self.page[0]
        return [1.5, clamp(right), 1.5, clamp(left)]

    def text_of(self, refs):
        """The cited units' text. `id<word` is the unit's text before the anchor word and `id>word`
        the text from it on, so one read line can be split, never retyped."""
        pieces = []
        for ref in refs if isinstance(refs, list) else [refs] if refs else []:
            if not isinstance(ref, str):
                self.unknown.append(repr(ref))
                continue
            match = SPLIT_REF.match(ref)
            unit_id, side, anchor = (match.group(1), match.group(2), match.group(3)) if match else (ref, None, None)
            unit = self.units.get(unit_id)
            if unit is None or unit["kind"] in ("picture", "table"):
                self.unknown.append(ref)
                continue
            text = with_colons(unit["text"])
            if side:
                at = text.find(anchor)
                if at <= 0:
                    self.unknown.append(ref)
                    continue
                text = text[:at].strip() if side == "<" else text[at:].strip()
            self.used.append(unit_id if not side else f"{unit_id}{side}")
            pieces.append(text)
        return pieces

    def text(self, container, block, width_cm):
        size = SIZES.get(block.get("size", "normal"), SIZES["normal"])
        bold = bool(block.get("bold"))
        pieces = self.text_of(block.get("refs"))
        groups = [[piece] for piece in pieces] if block.get("role") == "lines" else [pieces]
        for group in groups:
            paragraph = plain(container.add_paragraph())
            paragraph.alignment = ALIGN.get(str(block.get("align", "left")), WD_ALIGN_PARAGRAPH.LEFT)
            indent = number(block.get("indent"), 0)
            if indent > 0:
                paragraph.paragraph_format.left_indent = Cm(min(indent, 0.6) * width_cm)
            set_run(paragraph.add_run(" ".join(group)), size, bold, colour(block.get("color")))

    def list_block(self, container, block, width_cm):
        size = SIZES.get(block.get("size", "normal"), SIZES["normal"])
        hanging = Cm(1.2)
        items = block.get("items")
        for item in items if isinstance(items, list) else []:
            text = " ".join(self.text_of(item.get("refs") if isinstance(item, dict) else item))
            match = LIST_MARKER.match(text)
            paragraph = plain(container.add_paragraph(), 1)
            fmt = paragraph.paragraph_format
            fmt.left_indent, fmt.first_line_indent = hanging, -hanging
            fmt.tab_stops.add_tab_stop(hanging)
            if match:
                text = f"{match.group(1)}\t{text[match.end():]}"
            set_run(paragraph.add_run(text), size)

    def reader_rows(self, block):
        """A whole-table citation: the reader's own grid for the cited tables, joined in order,
        without the rows named in drop_rows (a header the scan repeats on the next page)."""
        cited = block["table"] if isinstance(block["table"], list) else [block["table"]]
        drop = set()
        drop_rows = block.get("drop_rows")
        for ref in drop_rows if isinstance(drop_rows, list) else []:
            match = ROW_REF.match(str(ref))
            if match:
                drop.add((match.group(1), int(match.group(2))))
            else:
                self.unknown.append(str(ref))
        header_rows = int(number(block.get("header_rows"), 0))
        rows = []
        for table_id in cited:
            cells = self.cells.get(str(table_id))
            if not cells:
                self.unknown.append(str(table_id))
                continue
            by_row = {}
            for cell in cells:
                by_row.setdefault(cell["row"], []).append(cell)
            for r in sorted(by_row):
                if (table_id, r) in drop:
                    self.dropped.update(cell["id"] for cell in by_row[r])
                    continue
                header = len(rows) < header_rows
                rows.append([
                    {"refs": [cell["id"]], "rowspan": cell["rowspan"], "colspan": cell["colspan"], "header": header}
                    for cell in sorted(by_row[r], key=lambda cell: cell["col"])
                ])
        return rows

    def table(self, container, block, width_cm):
        if block.get("table"):
            rows = self.reader_rows(block)
        else:
            rows = [[as_cell(cell) for cell in as_row(row)] for row in block.get("rows") or []]
        columns = max((sum(int(number(cell.get("colspan"), 1) or 1) for cell in row) for row in rows), default=0)
        if not columns:
            return
        widths = [share * width_cm for share in shares(block.get("widths"), columns)]
        table = fixed_table(container, widths, len(rows), ruled=True)
        aligns = block.get("align") if isinstance(block.get("align"), list) else []
        named = block.get("bold_rows") if isinstance(block.get("bold_rows"), list) else []
        bold_rows = {len(rows) + int(n) if int(n) < 0 else int(n) for n in named if isinstance(n, (int, float))}
        lead_bold = bool(block.get("lead_bold"))
        named_colors = block.get("row_colors") if isinstance(block.get("row_colors"), dict) else {}
        row_colors = {}
        for key, value in named_colors.items():
            if str(key).lstrip("-").isdigit() and colour(value):
                row_colors[len(rows) + int(key) if int(key) < 0 else int(key)] = colour(value)
        taken = set()
        for r, row in enumerate(rows):
            c = 0
            for cell in row:
                while (r, c) in taken:
                    c += 1
                if c >= columns:
                    break
                down = max(1, int(number(cell.get("rowspan"), 1)))
                across = max(1, int(number(cell.get("colspan"), 1)))
                target = table.cell(r, c)
                end = table.cell(min(r + down, len(rows)) - 1, min(c + across, columns) - 1)
                if end is not target:
                    target = target.merge(end)
                taken.update((r + i, c + j) for i in range(down) for j in range(across))
                self.cell_text(target, cell, r in bold_rows, aligns[c] if c < len(aligns) else None, lead_bold, row_colors.get(r))
                c += across

    def cell_text(self, target, cell, bold_row, align, lead_bold, color=None):
        """A cell's text, one paragraph per bulleted line the reader joined into one string. A table
        whose items print their name in bold over their details sets "lead_bold"."""
        header = bool(cell.get("header"))
        text = " ".join(self.text_of(cell.get("refs")))
        pieces = [text] if header else [piece for piece in CELL_BULLET.split(text) if piece] or [""]
        for index, piece in enumerate(pieces):
            paragraph = plain(target.paragraphs[0] if index == 0 else target.add_paragraph(), 0)
            if header and align:
                paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            elif align in ALIGN:
                paragraph.alignment = ALIGN[align]
            lead = lead_bold and index == 0 and len(pieces) > 1
            set_run(paragraph.add_run(piece), SIZES["small"], header or bold_row or lead, color)

    def picture_place(self, block):
        """Page and [x0, y0, x1, y1] box for a picture block: a reader picture cited by "ref", a
        Gemini-style "box_2d" [ymin, xmin, ymax, xmax], or a plain "box"."""
        if block.get("ref"):
            unit = self.units.get(str(block["ref"]))
            if unit is None or unit["kind"] != "picture" or not unit.get("box"):
                self.unknown.append(str(block["ref"]))
                return None, None
            return unit.get("page", 1), unit["box"]
        page, box = drawn_box(block)
        if box is None:
            self.bad.append(f"picture ({block.get('kind', 'no kind')}) has no ref, box_2d or box")
            return None, None
        x0, y0, x1, y1 = box
        if not all(0 <= v <= 1000 for v in box) or x1 <= x0 or y1 <= y0 or page > len(self.pages):
            self.bad.append(f"picture ({block.get('kind', 'no kind')}) box {block.get('box_2d') or block.get('box')} on page {page} is not on the page")
            return None, None
        return page, box

    def cut(self, image, page, box, kind):
        """The box cut from the page with cited print painted out, and its ink before and after."""
        w, h = image.size
        x0, y0, x1, y1 = (int(v) for v in box)
        left, top = x0 * w // 1000, y0 * h // 1000
        crop = image.crop((left, top, x1 * w // 1000, y1 * h // 1000))
        before = ink_pixels(crop)
        if kind in MASKED_KINDS:
            crop = self.without_print(crop, page, (left, top), (w, h))
        return crop, before, ink_pixels(crop)

    def picture(self, container, block, width_cm):
        page, box = self.picture_place(block)
        if box is None:
            return
        image = self.page_image(int(page))
        w = image.width
        kind = block.get("kind")
        crop, before, after = self.cut(image, page, box, kind)
        if kind in HAND_KINDS and block.get("box_2d") and after < KEPT_INK * before:
            # Drawn over print: models sometimes give box_2d as [x0, y0, x1, y1]; try that reading.
            swapped = [box[1], box[0], box[3], box[2]]
            crop, before, after = self.cut(image, page, swapped, kind)
            if after < KEPT_INK * before or not before:
                self.notes.append(f"{kind} picture on page {page} left out: its box {block['box_2d']} covers printed lines, not handwriting")
                return
        gray = ImageOps.grayscale(crop)
        ink = gray.point(lambda v: 255 if v < INK else 0).getbbox()
        if ink:
            crop = crop.crop(ink)
        self.pictures += 1
        path = self.qa / f"picture{self.pictures}.png"
        crop.save(path)
        size_cm = min(crop.width / w * self.page[0], width_cm)
        paragraph = plain(container.add_paragraph(), 0)
        paragraph.alignment = ALIGN.get(str(block.get("align", "center")), WD_ALIGN_PARAGRAPH.CENTER)
        paragraph.add_run().add_picture(str(path), width=Cm(size_cm))

    def without_print(self, crop, page, origin, size):
        """The crop with every line the plan places as text painted white."""
        draw = None
        for line_page, (lx0, ly0, lx1, ly1) in self.masks:
            if line_page != page:
                continue
            box = (
                lx0 * size[0] // 1000 - origin[0] - MASK_PAD, ly0 * size[1] // 1000 - origin[1] - MASK_PAD,
                lx1 * size[0] // 1000 - origin[0] + MASK_PAD, ly1 * size[1] // 1000 - origin[1] + MASK_PAD,
            )
            if box[2] <= 0 or box[3] <= 0 or box[0] >= crop.width or box[1] >= crop.height:
                continue
            draw = draw or ImageDraw.Draw(crop)
            draw.rectangle(box, fill="white")
        return crop

    def leaf(self, container, block, width_cm):
        block = normal_block(block)
        if block is None:
            return
        kind = block.get("type")
        if kind == "text":
            self.text(container, block, width_cm)
        elif kind == "list":
            self.list_block(container, block, width_cm)
        elif kind == "table":
            self.table(container, block, width_cm)
        elif kind == "picture":
            self.picture(container, block, width_cm)
        elif kind == "rule":
            self.rule(container, block)
        elif kind == "spacer":
            lines = min(max(number(block.get("lines"), 1), 0), 10)
            plain(container.add_paragraph(), 0).paragraph_format.space_after = Pt(6 * lines)

    def rule(self, container, block):
        """A printed horizontal line: a paragraph border, so it stays a line in Word."""
        style, size = DOUBLE_RULE if block.get("double") else RULE_STYLES.get(str(block.get("weight")), RULE_STYLES["thin"])
        paragraph = plain(container.add_paragraph(), 0)
        paragraph.paragraph_format.line_spacing = Pt(4)
        p_pr = paragraph._p.get_or_add_pPr()
        borders = OxmlElement("w:pBdr")
        bottom = OxmlElement("w:bottom")
        color = colour(block.get("color"), ink=False) or "000000"
        for key, value in (("w:val", style), ("w:sz", str(size)), ("w:space", "1"), ("w:color", color)):
            bottom.set(qn(key), value)
        borders.append(bottom)
        insert_ordered(p_pr, borders, P_PR_ORDER)

    def row(self, document, block):
        columns = [c for c in block.get("columns") or [] if isinstance(c, dict)]
        if not columns:
            return
        widths = [share * self.text_width for share in shares([c.get("width") for c in columns], len(columns))]
        table = fixed_table(document, widths, 1, ruled=False)
        for cell, column, width in zip(table.rows[0].cells, columns, widths):
            blocks = column.get("blocks")
            for leaf in blocks if isinstance(blocks, list) else []:
                self.leaf(cell, leaf, width)
            first = cell.paragraphs[0]
            if not first.text and not first._p.xpath(".//w:drawing") and len(cell.paragraphs) > 1:
                first._p.getparent().remove(first._p)

    def build(self, out):
        document = Document()
        section = document.sections[0]
        section.page_width, section.page_height = Cm(self.page[0]), Cm(self.page[1])
        if self.landscape:
            section.orientation = WD_ORIENT.LANDSCAPE
        top, right, bottom, left = self.margins
        section.top_margin, section.right_margin = Cm(top), Cm(right)
        section.bottom_margin, section.left_margin = Cm(bottom), Cm(left)
        zoom = document.settings.element.find(qn("w:zoom"))
        if zoom is not None:
            zoom.set(qn("w:percent"), "100")
        for block in self.spec.get("blocks") or []:
            block = normal_block(block)
            if block is None:
                continue
            if block.get("type") == "row":
                self.row(document, block)
            elif block.get("type") == "page_break":
                document.add_page_break()
            else:
                self.leaf(document, block, self.text_width)
        document.save(out)
        embed_font(out, BANGLA_FONT)


def check(spec, unit_list, builder, out):
    """Problems a reader of the Word file would see, as plain lines; empty when there are none."""
    problems = []
    text_ids = {u["id"] for u in unit_list if u["kind"] in ("line", "cell")}
    omitted = {o.get("ref") for o in spec.get("omit") or [] if isinstance(o, dict)} | builder.dropped
    counts = {}
    for ref in builder.used:
        counts[ref] = counts.get(ref, 0) + 1
    halves = {ref[:-1] for ref in counts if ref[-1] in "<>"}
    whole = {ref for ref in halves if f"{ref}<" in counts and f"{ref}>" in counts}
    missing = sorted(text_ids - set(counts) - whole - omitted)
    missing += sorted(f"{ref} (one side of a split)" for ref in halves - whole if ref not in omitted)
    doubled = sorted(ref for ref, n in counts.items() if n > 1)
    if missing:
        problems.append("missing (not placed and not omitted): " + ", ".join(missing))
    if doubled:
        problems.append("placed more than once: " + ", ".join(doubled))
    if builder.unknown:
        problems.append("unknown or picture ids cited as text: " + ", ".join(sorted(set(builder.unknown))))
    problems.extend(builder.bad)
    document = Document(out)
    for number, table in enumerate(document.tables, 1):
        grid = [int(col.get(qn("w:w"))) / 567 for col in table._tbl.tblGrid.findall(qn("w:gridCol"))]
        narrow = [round(width, 2) for width in grid if width < MIN_COLUMN_CM]
        if narrow:
            problems.append(f"table {number}: column narrower than {MIN_COLUMN_CM} cm: {narrow}")
    wrong_font = 0
    for run in document.element.body.iter(qn("w:r")):
        text = "".join(t.text or "" for t in run.iter(qn("w:t")))
        fonts = run.find(qn("w:rPr") + "/" + qn("w:rFonts"))
        if BANGLA.search(text) and (fonts is None or fonts.get(qn("w:cs")) != BANGLA_FONT):
            wrong_font += 1
    if wrong_font:
        problems.append(f"{wrong_font} Bangla runs without Nikosh in the complex-script slot")
    validator = Path(__file__).resolve().parent / "office" / "validate.py"
    result = subprocess.run([sys.executable, str(validator), str(out)], capture_output=True, text=True)
    if result.returncode != 0:
        errors = [line.strip() for line in (result.stdout + result.stderr).splitlines() if line.strip().startswith("- ")]
        problems.append("validation: " + ("; ".join(errors[:3]) or "failed"))
    return problems


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 1
    command = argv[0]
    if command == "units" and len(argv) == 3:
        elements = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
        pages = page_images(argv[2], Path(argv[2]).resolve().parent / "qa")
        with Image.open(pages[0]) as image:
            print(json.dumps(units(elements, image.size), ensure_ascii=False, indent=1))
        return 0
    report_path = None
    if command == "build" and len(argv) == 7 and argv[5] == "--report":
        report_path, argv = argv[6], argv[:5]
    if command == "build" and len(argv) == 5:
        layout = json.loads(Path(argv[1]).read_text(encoding="utf-8"))
        elements = json.loads(Path(argv[2]).read_text(encoding="utf-8"))
        qa = Path(argv[4]).resolve().parent / "qa"
        pages = page_images(argv[3], qa)
        if isinstance(layout, dict) and isinstance(layout.get("plan"), dict) and isinstance(layout.get("units"), list):
            spec, unit_list = layout["plan"], layout["units"]
        else:
            spec = layout
            with Image.open(pages[0]) as image:
                unit_list = units(elements, image.size)
        lines = printed_lines(elements, pages)
        places = unit_places(unit_list, lines)
        spec, fixes = arrange(spec if isinstance(spec, dict) else {}, places)
        builder = Builder(spec, unit_list, pages, qa, lines)
        builder.notes.extend(fixes)
        builder.build(argv[4])
        problems = check(spec, unit_list, builder, argv[4])
        placement = placement_problems(spec, places)
        print(f"file: {argv[4]}")
        print(f"pictures placed: {builder.pictures}")
        for note in builder.notes:
            print(f"note: {note}")
        for line in placement:
            print(f"layout: {line}")
        print("check: passed" if not problems else "check: FAILED\n" + "\n".join(f"- {p}" for p in problems))
        if report_path:
            report = {
                "passed": not problems, "problems": problems, "notes": builder.notes,
                "layout": placement, "pictures": builder.pictures,
            }
            Path(report_path).write_text(json.dumps(report, ensure_ascii=False), encoding="utf-8")
        return 0 if not problems else 2
    print(__doc__)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
