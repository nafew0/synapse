"""Fill a copy of an institution's own Word file from a format bundle and content.json.

    python3 fill_docx.py <slug>.format.json /mnt/data/qa/content.json "/mnt/data/<File name>.docx"

The file keeps everything the institution made: letterhead, fonts, spacing, tables, numbering.
The bundle's Word file is its template: each `{{field}}` tag (`{{date|bangla_calendar}}` for a
date written another way) is replaced in its own run, so the value keeps that run's style. A tag
alone in its paragraph (after a list number, if any) holds a body or a list: the paragraph is
copied once per part or item and list numbers are renumbered. Values left empty become yellow
placeholders. Tags are filled in the body, every header and every footer. A file without tags
is filled from the spec's body edits instead (older formats).
Prints a JSON report: placeholders, missing required fields, unknown tags and any spot that
could not be found.
"""

import copy
import json
import re
import sys
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

import compute
from common import Bundle, Values, is_blank, load_content

W_P, W_T, W_R = qn("w:p"), qn("w:t"), qn("w:r")
NUMBER = re.compile(r"^(\s*)([০-৯0-9]+(?:\s*-\s*[০-৯0-9]+)?|[a-zA-Z]|[ivxIVX]+)(\s*[.)।:]\s*)")
BANGLA_DIGIT = re.compile(r"[০-৯]")
TAG = re.compile(r"\{\{\s*([a-z][a-z0-9_]*)\s*(?:\|\s*([a-z_]+)\s*)?\}\}")


def nearest_paragraph(element):
    parent = element.getparent()
    while parent is not None and parent.tag != W_P:
        parent = parent.getparent()
    return parent


def texts_of(paragraph):
    """The paragraph's own w:t elements, in order (not those of a text box inside it)."""
    return [t for t in paragraph.iter(W_T) if nearest_paragraph(t) is paragraph]


def text_of(paragraph):
    return "".join(t.text or "" for t in texts_of(paragraph))


def split_at(t, offset):
    """Moves t's text from `offset` on, and everything after t in its run, into a new run of the
    same style right after it. Returns the w:t that now starts at the split point."""
    run = t.getparent()
    content = [child for child in run if child.tag != qn("w:rPr")]
    if offset == 0 and content and content[0] is t:
        return t
    new_run = OxmlElement("w:r")
    rpr = run.find(qn("w:rPr"))
    if rpr is not None:
        new_run.append(copy.deepcopy(rpr))
    new_t = OxmlElement("w:t")
    new_t.set(qn("xml:space"), "preserve")
    new_t.text = (t.text or "")[offset:]
    t.text = (t.text or "")[:offset]
    t.set(qn("xml:space"), "preserve")
    new_run.append(new_t)
    following = list(t.itersiblings())
    for sibling in following:
        new_run.append(sibling)
    run.addnext(new_run)
    return new_t


def locate(ts, position):
    """The w:t holding character `position` of the joined text, and the offset inside it."""
    start = 0
    for t in ts:
        length = len(t.text or "")
        if position < start + length:
            return t, position - start
        start += length
    return None, 0


def highlight(run):
    rpr = run.find(qn("w:rPr"))
    if rpr is None:
        rpr = OxmlElement("w:rPr")
        run.insert(0, rpr)
    mark = OxmlElement("w:highlight")
    mark.set(qn("w:val"), "yellow")
    rpr.append(mark)


def new_run_after(paragraph, replacement):
    """A run with `replacement`, styled like the paragraph's last run, at the paragraph's end."""
    ts = texts_of(paragraph)
    run = OxmlElement("w:r")
    if ts:
        rpr = ts[-1].getparent().find(qn("w:rPr"))
        if rpr is not None:
            run.append(copy.deepcopy(rpr))
    t = OxmlElement("w:t")
    t.set(qn("xml:space"), "preserve")
    t.text = replacement
    run.append(t)
    if ts:
        ts[-1].getparent().addnext(run)
    else:
        paragraph.append(run)
    return t


def replace_span(paragraph, begin, end, replacement, hole=False):
    """Writes `replacement` over characters begin:end of the paragraph's text, in the run that
    held the first of them; the runs keep their style."""
    if end <= begin:
        t = new_run_after(paragraph, replacement)
        if hole:
            highlight(t.getparent())
        return
    t, offset = locate(texts_of(paragraph), begin)
    split_at(t, offset)
    last, last_offset = locate(texts_of(paragraph), end - 1)
    if last_offset + 1 < len(last.text or ""):
        split_at(last, last_offset + 1)
    covered, start = [], 0
    for x in texts_of(paragraph):
        if begin <= start < end:
            covered.append(x)
        start += len(x.text or "")
    covered = [x for x in covered if x.text] or covered
    covered[0].text = replacement
    covered[0].set(qn("xml:space"), "preserve")
    for x in covered[1:]:
        x.text = ""
    if hole:
        highlight(covered[0].getparent())


def set_text(paragraph, replacement, hole=False):
    replace_span(paragraph, 0, len(text_of(paragraph)), replacement, hole)


def as_text(value):
    if isinstance(value, dict):
        return ", ".join(str(v) for v in value.values() if not is_blank(v))
    if isinstance(value, list):
        return "\n".join(as_text(item) for item in value)
    return str(value)


def renumber(number, index):
    if number.isdigit() or BANGLA_DIGIT.search(number):
        text = str(index)
        return compute.bn_digits(text) if BANGLA_DIGIT.search(number) else text
    if number.isalpha() and len(number) == 1:
        base = "a" if number.islower() else "A"
        return chr(ord(base) + (index - 1) % 26)
    return str(index)


class Filler:
    def __init__(self, bundle, content):
        if not bundle.original or not bundle.original.exists():
            sys.exit("The bundle has no original Word file next to it")
        self.spec = bundle.spec
        self.doc = Document(str(bundle.original))
        body = self.doc.element.body
        self.paragraphs = list(body.iter(W_P))
        self.images = list(body.iter(qn("w:drawing")))
        self.values = Values(self.spec.get("fields", {}), content, bundle.lang)
        self.lang = bundle.lang
        self.not_found = []
        self.unknown = []
        self.removed = set()

    def paragraph(self, index, find=None):
        """The paragraph the spec names; when the previous value is not in it, the first that has it."""
        if 0 <= index < len(self.paragraphs):
            candidate = self.paragraphs[index]
            if find is None or find in text_of(candidate):
                return candidate
        if find:
            return next((p for p in self.paragraphs if find in text_of(p)), None)
        return None

    def value(self, field, date_style="field"):
        raw = self.values.raw(field)
        if raw is not None and date_style == "bangla_calendar":
            return compute.bangla_date_text(raw), True
        if raw is not None and date_style == "gregorian_long":
            return compute.gregorian_text(raw, self.lang), True
        text, filled = self.values.text(field)
        return as_text(text), filled

    def edit_text(self, edit):
        find = edit.get("find") or None
        paragraph = self.paragraph(edit["paragraph"], find)
        if paragraph is None:
            self.not_found.append({"field": edit["field"], "find": find, "paragraph": edit["paragraph"]})
            return
        text, filled = self.value(edit["field"], edit.get("dateStyle", "field"))
        if find:
            begin = text_of(paragraph).find(find)
            replace_span(paragraph, begin, begin + len(find), text, hole=not filled)
        else:
            set_text(paragraph, text, hole=not filled)

    def copies(self, template, count):
        """`count` copies of the template paragraph right after it, in order."""
        made, anchor = [], template
        for _ in range(count):
            clone = copy.deepcopy(template)
            anchor.addnext(clone)
            made.append(clone)
            anchor = clone
        return made

    def edit_paragraphs(self, edit):
        template = self.paragraph(edit["paragraph"])
        if template is None:
            self.not_found.append({"field": edit["field"], "paragraph": edit["paragraph"]})
            return
        self.drop(edit.get("also", []))
        self.fill_paragraphs(template, edit["field"])

    def fill_paragraphs(self, template, field):
        text, filled = self.value(field)
        parts = [part.strip() for part in re.split(r"\n\s*\n|\n", text) if part.strip()] or [text]
        for paragraph, part in zip([template, *self.copies(template, len(parts) - 1)], parts):
            set_text(paragraph, part, hole=not filled)

    def edit_list(self, edit):
        template = self.paragraph(edit["paragraph"])
        if template is None:
            self.not_found.append({"field": edit["field"], "paragraph": edit["paragraph"]})
            return
        self.drop(edit.get("also", []))
        self.fill_list(template, edit["field"])

    def fill_list(self, template, field):
        raw = self.values.raw(field)
        if raw is None:
            text, _ = self.values.text(field)
            items, filled = [text], False
        else:
            items = raw if isinstance(raw, list) else [line for line in str(raw).split("\n") if line.strip()]
            filled = True
        numbers = [item.get("no") if isinstance(item, dict) else None for item in items]
        items = [item.get("text", as_text(item)) if isinstance(item, dict) else as_text(item) for item in items]
        paragraphs = [template, *self.copies(template, len(items) - 1)]
        position = 0
        for paragraph, item, given in zip(paragraphs, items, numbers):
            current = text_of(paragraph)
            number = NUMBER.match(current)
            if number:
                replace_span(paragraph, number.end(), len(current), item, hole=not filled)
                label, position = self.number_label(number.group(2), given, position)
                replace_span(paragraph, number.start(2), number.end(2), label)
            else:
                set_text(paragraph, item, hole=not filled)

    @staticmethod
    def number_label(sample, given, position):
        """The item's number in the sample's digits: the given one ("2-12"), else the next after the
        last; returns it and the position it reaches."""
        if given is None:
            return renumber(sample, position + 1), position + 1
        text = str(given)
        last = re.findall(r"[০-৯0-9]+", text)
        if last:
            reached = int(last[-1].translate(str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")))
        else:
            reached = position + 1
        if BANGLA_DIGIT.search(sample):
            text = compute.bn_digits(text)
        return text, reached

    def drop(self, indexes):
        for index in indexes:
            if 0 <= index < len(self.paragraphs):
                self.removed.add(index)

    def all_paragraphs(self):
        """The body's paragraphs, then those of every header and footer, each once."""
        seen, found = set(), list(self.paragraphs)
        for section in self.doc.sections:
            for part in (section.header, section.first_page_header, section.even_page_header,
                         section.footer, section.first_page_footer, section.even_page_footer):
                element = part._element
                if id(element) not in seen:
                    seen.add(id(element))
                    found.extend(element.iter(W_P))
        return found

    def has_tags(self):
        return any(TAG.search(text_of(paragraph)) for paragraph in self.all_paragraphs())

    def fill_block(self, paragraph, match, text):
        """A tag alone in its paragraph, after a list number if any: a body or a list."""
        rest = (text[:match.start()] + text[match.end():]).strip()
        name = match.group(1)
        field = self.spec.get("fields", {}).get(name, {})
        is_list = field.get("type") == "list" or isinstance(self.values.raw(name), list)
        numbered = bool(NUMBER.fullmatch(text[:match.start()])) and not text[match.end():].strip()
        if match.group(2) or (rest and not numbered):
            return False
        if is_list or numbered:
            self.fill_list(paragraph, name)
        else:
            self.fill_paragraphs(paragraph, name)
        return True

    def fill_tags(self):
        fields = self.spec.get("fields", {})
        for paragraph in self.all_paragraphs():
            text = text_of(paragraph)
            tags = list(TAG.finditer(text))
            if not tags:
                continue
            for match in tags:
                if match.group(1) not in fields and match.group(1) not in self.unknown:
                    self.unknown.append(match.group(1))
            if len(tags) == 1 and self.fill_block(paragraph, tags[0], text):
                continue
            for match in reversed(tags):
                value, filled = self.value(match.group(1), match.group(2) or "field")
                replace_span(paragraph, match.start(), match.end(), str(value), hole=not filled)

    def fill(self, out):
        if self.has_tags():
            self.fill_tags()
        else:
            handlers = {"text": self.edit_text, "paragraphs": self.edit_paragraphs, "list": self.edit_list}
            for edit in self.spec["edits"]:
                if edit.get("part", "body") != "body":
                    self.not_found.append({"field": edit.get("field"), "part": edit["part"],
                                           "paragraph": edit["paragraph"]})
                elif edit["mode"] == "remove":
                    self.drop([edit["paragraph"]])
                else:
                    handlers[edit["mode"]](edit)
        for index in sorted(self.removed, reverse=True):
            paragraph = self.paragraphs[index]
            if paragraph.getparent() is not None and not self.only_paragraph_of_cell(paragraph):
                paragraph.getparent().remove(paragraph)
        for index in self.spec.get("dropImages", []):
            if 0 <= index < len(self.images):
                drawing = self.images[index]
                run = drawing.getparent()
                if run is not None and run.tag == W_R:
                    run.getparent().remove(run)
                elif run is not None:
                    run.remove(drawing)
        self.doc.save(out)
        report = self.values.report()
        report["file"] = str(out)
        if self.not_found:
            report["not_found"] = self.not_found
        if self.unknown:
            report["unknown_tags"] = self.unknown
        return report

    @staticmethod
    def only_paragraph_of_cell(paragraph):
        parent = paragraph.getparent()
        return parent.tag == qn("w:tc") and len(parent.findall(W_P)) == 1


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    bundle = Bundle(sys.argv[1])
    if bundle.spec.get("kind") != "docx-fill":
        sys.exit("This format is not a Word file to fill: use fill_xlsx.py or build_docx.py")
    report = Filler(bundle, load_content(sys.argv[2])).fill(Path(sys.argv[3]))
    print(json.dumps(report, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
