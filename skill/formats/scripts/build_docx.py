"""Build an editable Word file in an institution's own layout from a format bundle and content.json.

    python3 build_docx.py <name>.format.json content.json <output>.docx

The letterhead (logo, name lines, rule) goes in the page header; everything else is ordinary
paragraphs and borderless tables, so the user can edit every word. Missing values become
highlighted placeholders. Prints a JSON report: placeholders and missing required fields.
"""

import json
import sys
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_COLOR_INDEX
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt

import compute
from common import Bundle, Values, load_content

ALIGN = {
    "left": WD_ALIGN_PARAGRAPH.LEFT,
    "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT,
    "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
}
PAGES = {"A4": (210, 297), "Letter": (215.9, 279.4), "Legal": (215.9, 355.6)}
FONTS = {"bn": "Nikosh", "en": "Times New Roman"}
BN_NUMBER_END = "।"


def set_fonts(run, name):
    run.font.name = name
    fonts = run._element.get_or_add_rPr().get_or_add_rFonts()
    for attr in ("w:ascii", "w:hAnsi", "w:cs", "w:eastAsia"):
        fonts.set(qn(attr), name)


def no_borders(table):
    borders = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        element = OxmlElement(f"w:{side}")
        element.set(qn("w:val"), "nil")
        borders.append(element)
    table._tbl.tblPr.append(borders)


def bottom_rule(paragraph, size=8):
    pPr = paragraph._p.get_or_add_pPr()
    border = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for key, value in (("w:val", "single"), ("w:sz", str(size)), ("w:space", "1"), ("w:color", "000000")):
        bottom.set(qn(key), value)
    border.append(bottom)
    pPr.append(border)


def set_widths(table, widths_mm):
    table.autofit = False
    for column, width in zip(table.columns, widths_mm):
        column.width = Mm(width)
    for row in table.rows:
        for cell, width in zip(row.cells, widths_mm):
            cell.width = Mm(width)


class Builder:
    def __init__(self, bundle, content):
        self.bundle = bundle
        self.spec = bundle.spec
        self.lang = bundle.lang
        self.font = FONTS.get(self.lang, FONTS["en"])
        self.size = self.spec.get("page", {}).get("sizePt", 12)
        self.values = Values(self.spec.get("fields", {}), content, self.lang)
        self.doc = Document()
        self.setup_page()

    @property
    def text_width(self):
        page = self.spec.get("page", {})
        width = PAGES[page.get("size", "A4")][0]
        margins = page.get("marginsMm", [20, 20, 20, 25])
        return width - margins[1] - margins[3]

    def setup_page(self):
        page = self.spec.get("page", {})
        width, height = PAGES[page.get("size", "A4")]
        top, right, bottom, left = page.get("marginsMm", [20, 20, 20, 25])
        section = self.doc.sections[0]
        section.page_width, section.page_height = Mm(width), Mm(height)
        section.top_margin, section.right_margin = Mm(top), Mm(right)
        section.bottom_margin, section.left_margin = Mm(bottom), Mm(left)
        section.header_distance = Mm(8)
        normal = self.doc.styles["Normal"]
        normal.font.name = self.font
        normal.font.size = Pt(self.size)
        normal_rpr = normal.element.get_or_add_rPr()
        normal_rpr.get_or_add_rFonts().set(qn("w:cs"), self.font)
        size_cs = OxmlElement("w:szCs")
        size_cs.set(qn("w:val"), str(int(self.size * 2)))
        normal_rpr.append(size_cs)
        normal.paragraph_format.space_after = Pt(0)
        settings = self.doc.settings.element
        zoom = settings.find(qn("w:zoom"))
        if zoom is not None and zoom.get(qn("w:percent")) is None:
            zoom.set(qn("w:percent"), "100")

    def run(self, paragraph, text, bold=None, underline=None, size=None, hole=False):
        run = paragraph.add_run(str(text))
        set_fonts(run, self.font)
        rPr = run._element.get_or_add_rPr()
        if bold is not None:
            run.bold = bold
            if bold:
                rPr.append(OxmlElement("w:bCs"))
        if underline:
            run.underline = True
        if size:
            run.font.size = Pt(size)
            size_cs = OxmlElement("w:szCs")
            size_cs.set(qn("w:val"), str(int(size * 2)))
            rPr.append(size_cs)
        if hole:
            run.font.highlight_color = WD_COLOR_INDEX.YELLOW
        return run

    def para(self, container, align="left", space_after=0):
        paragraph = container.add_paragraph()
        paragraph.alignment = ALIGN[align]
        paragraph.paragraph_format.space_after = Pt(space_after)
        return paragraph

    def field_run(self, paragraph, name, **style):
        text, filled = self.values.text(name)
        return self.run(paragraph, text, hole=not filled, **style)

    # Letterhead -------------------------------------------------------------------------------

    def letterhead(self):
        head = self.spec.get("letterhead", {})
        header = self.doc.sections[0].header
        header.is_linked_to_previous = False
        first = header.paragraphs[0]
        logo = self.bundle.assets.get(head.get("logo") or "")
        width = self.text_width
        if logo and logo.exists():
            logo_mm = head.get("logoWidthMm", 18)
            side = max(logo_mm + 14, 30)
            table = header.add_table(rows=1, cols=3, width=Mm(width))
            table.alignment = WD_TABLE_ALIGNMENT.CENTER
            no_borders(table)
            set_widths(table, [side, width - 2 * side, side])
            logo_cell_index = {"left": 0, "center": 1, "right": 2}[head.get("logoAlign", "left")]
            logo_cell = table.rows[0].cells[logo_cell_index]
            picture = logo_cell.paragraphs[0]
            picture.alignment = WD_ALIGN_PARAGRAPH.CENTER
            picture.add_run().add_picture(str(logo), width=Mm(logo_mm))
            for caption in head.get("logoCaption", []):
                self.run(self.para(logo_cell, "center"), caption, size=7)
            lines_cell = table.rows[0].cells[1 if logo_cell_index != 1 else 0]
            target = lines_cell.paragraphs[0]
            first._p.getparent().remove(first._p)
            header._element.append(header.add_paragraph()._p)
        else:
            lines_cell, target = header, first
        for index, line in enumerate(head.get("lines", [])):
            paragraph = target if index == 0 else self.para(lines_cell, "center")
            paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
            self.run(paragraph, line["text"], bold=line.get("bold"), size=line.get("sizePt"))
        if head.get("ruleBelow", True):
            rule = header.paragraphs[-1]
            bottom_rule(rule, 12)

    # Blocks ------------------------------------------------------------------------------------

    def block_ref_date(self, block):
        table = self.doc.add_table(rows=1, cols=2)
        no_borders(table)
        width = self.text_width
        set_widths(table, [width * 0.62, width * 0.38])
        left, right = table.rows[0].cells
        ref = left.paragraphs[0]
        if block.get("refPrefix"):
            self.run(ref, block["refPrefix"])
        self.field_run(ref, block["refField"])
        date_name = block["dateField"]
        raw = self.values.raw(date_name)
        label = block.get("dateLabel", "Date:")
        if block.get("dateStyle") == "bangla_over_gregorian" and raw is not None:
            top = right.paragraphs[0]
            top.alignment = WD_ALIGN_PARAGRAPH.LEFT
            self.run(top, f"{label} ")
            self.run(top, compute.bangla_date_text(raw), underline=True)
            bottom = self.para(right, "left")
            bottom.paragraph_format.left_indent = Mm(len(label) * 2.2)
            self.run(bottom, compute.gregorian_text(raw, "bn" if self.lang == "bn" else "en"))
        else:
            paragraph = right.paragraphs[0]
            self.run(paragraph, f"{label} ")
            self.field_run(paragraph, date_name)
        self.para(self.doc, space_after=4)

    def block_title(self, block):
        paragraph = self.para(self.doc, "center", space_after=10)
        paragraph.paragraph_format.space_before = Pt(6)
        style = {"bold": block.get("bold", True), "underline": block.get("underline"), "size": block.get("sizePt")}
        if block.get("field"):
            self.field_run(paragraph, block["field"], **style)
        else:
            self.run(paragraph, block.get("text", ""), **style)

    def block_paragraphs(self, block):
        text, filled = self.values.text(block["field"])
        parts = text if isinstance(text, list) else [part for part in str(text).split("\n\n") if part.strip()]
        for part in parts or [text]:
            paragraph = self.para(self.doc, block.get("align", "justify"), space_after=8)
            paragraph.paragraph_format.line_spacing = 1.15
            self.run(paragraph, part, hole=not filled)

    def block_text(self, block):
        paragraph = self.para(self.doc, block.get("align", "left"), space_after=4)
        self.run(paragraph, block["text"], bold=block.get("bold"), underline=block.get("underline"))

    def person_lines(self, name, lines):
        value, filled = self.values.text(name)
        if not filled:
            return [(value, True)]
        if isinstance(value, str):
            value = {"name": value}
        label = self.values.fields.get(name, {}).get("label", name)
        out = []
        for key in lines:
            if value.get(key):
                out.append((value[key], False))
            elif key in ("name", "designation"):
                out.append((f"[{label}: {key}]", True))
                self.values.placeholders.append((f"{name}.{key}", f"{label}: {key}"))
        return out

    def block_signature(self, block):
        table = self.doc.add_table(rows=1, cols=2)
        no_borders(table)
        width = self.text_width
        set_widths(table, [width * 0.55, width * 0.45])
        cell = table.rows[0].cells[1 if block.get("align", "right") == "right" else 0]
        space = cell.paragraphs[0]
        space.paragraph_format.space_before = Mm(block.get("signSpaceMm", 12))
        for text, hole in self.person_lines(block["field"], block.get("lines", ["name", "designation"])):
            self.run(self.para(cell, "center"), text, hole=hole)
        self.para(self.doc, space_after=6)

    def block_address(self, block):
        for text, hole in self.person_lines(block["field"], block.get("lines", ["name", "designation"])):
            self.run(self.para(self.doc, "left"), text, hole=hole)
        self.para(self.doc, space_after=6)

    def block_list(self, block):
        if block.get("heading"):
            heading = self.para(self.doc, "left", space_after=4)
            self.run(heading, block["heading"], bold=block.get("headingBold", True), underline=block.get("headingUnderline"))
        value, filled = self.values.text(block["field"])
        items = value if isinstance(value, list) else [value]
        for index, item in enumerate(items, 1):
            number = item.get("no") if isinstance(item, dict) else None
            text = item.get("text", "") if isinstance(item, dict) else item
            if number is None:
                number = compute.bn_digits(index) if block.get("numbering") == "bangla" else str(index)
            elif block.get("numbering") == "bangla":
                number = compute.bn_digits(number)
            end = BN_NUMBER_END if block.get("numbering") == "bangla" else "."
            paragraph = self.para(self.doc, "left", space_after=2)
            paragraph.paragraph_format.left_indent = Mm(12)
            paragraph.paragraph_format.first_line_indent = Mm(-12)
            paragraph.paragraph_format.tab_stops.add_tab_stop(Mm(12))
            if block.get("numbering") != "none":
                self.run(paragraph, f"{number}{end}\t")
            self.run(paragraph, text, hole=not filled)
        self.para(self.doc, space_after=4)

    def block_spacer(self, block):
        paragraph = self.para(self.doc)
        paragraph.paragraph_format.space_after = Mm(block.get("mm", 6))

    def build(self, out):
        self.letterhead()
        for block in self.spec["blocks"]:
            getattr(self, f"block_{block['kind']}")(block)
        self.doc.save(out)
        report = self.values.report()
        report["file"] = str(out)
        return report


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    bundle = Bundle(sys.argv[1])
    if bundle.spec.get("kind") != "docx-layout":
        sys.exit("This format is an Excel form: use fill_xlsx.py")
    report = Builder(bundle, load_content(sys.argv[2])).build(Path(sys.argv[3]))
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
