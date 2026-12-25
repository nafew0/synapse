"""Place a prepared infographic from the library into a slide and fill its text slots.

The library (skill/pptx/infographics/) holds one .pptx per kind, one design per slide, and
manifest.json describing each design: kind, item count, slot roles and bounding box. Slot
shapes are named "slot:item<N>.<role>" (head, body, text, number, value, date) or
"slot:centre". Colours are theme slots, so a design takes the deck's theme.

compose.js writes the deck, then runs this file with the infographics its pages asked for:

    python3 infographic.py deck.pptx placements.json

A placement with a "figure" gets that drawing from figures/. Every other one names the slide, the box in inches, the kind, the items and the fonts. The first
design of that kind and item count that fits the box and the text is copied in, preferring
designs this deck has not used yet; when none fits, the deck is left unchanged, one line per
problem is printed, and the exit code is 2.
"""

import copy
import hashlib
import json
import re
import sys
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.oxml.ns import qn
from pptx.util import Inches, Pt

LIBRARY = Path(__file__).resolve().parent.parent / "infographics"
FIGURES = Path(__file__).resolve().parent.parent / "figures"
SCALED = {
    "off": ("x", "y"), "chOff": ("x", "y"), "ext": ("cx", "cy"), "chExt": ("cx", "cy"),
    "ln": ("w",), "bodyPr": ("lIns", "tIns", "rIns", "bIns"), "spcPts": ("val",),
    "rPr": ("sz",), "defRPr": ("sz",), "endParaRPr": ("sz",),
}
LEVELS = {f"lvl{n}pPr" for n in range(1, 10)} | {"pPr"}
SLOT = re.compile(r"^slot:(?:item(\d+)\.(\w+)|(centre))$")
MAX_GROWTH = 1.25
SHAPE_TOLERANCE = 0.5
FLOOR = 0.55
# Smallest text a design may set. A page that has a native drawing to fall back on asks for more.
DEFAULT_MIN_SIZE = 11
"""Room for what a renderer draws slightly wider than the metrics say."""
SAFETY = 1.03
"""The role a theme slot plays in a palette, for working out the colour behind a text."""
THEME_ROLES = {"lt1": "paper", "dk1": "ink", "dk2": "dark", "lt2": "surface"}


class Library:
    def __init__(self, folder=LIBRARY, every=False):
        """The designs text fits safely; every=True adds those fit.py marked unsafe."""
        self.folder = Path(folder)
        manifest = self.folder / "manifest.json"
        designs = json.loads(manifest.read_text(encoding="utf8")) if manifest.exists() else []
        self.designs = [design for design in designs if every or "unsafe" not in design]
        self.decks = {}

    def kinds(self):
        counts = {}
        for design in self.designs:
            counts.setdefault(design["kind"], set()).add(design["items"])
        return {kind: sorted(numbers) for kind, numbers in sorted(counts.items())}

    def choose(self, kind, items, centre, area, seed, used, pinned=None, empty_heads=False, tolerance=SHAPE_TOLERANCE, also=(), on_topic=()):
        """Designs that fit the content, best first: right count and fields, then shape, then a design drawn for
        this subject, then a seeded order. A design drawn for one subject is left out of every other."""
        fields = {field for item in items for field in item if item.get(field)}
        if pinned:
            return [d for d in self.designs if d["id"] == pinned]
        matches = []
        for design in self.designs:
            roles = set(design["roles"])
            if design.get("about") and design["id"] not in on_topic:
                continue
            if design["kind"] not in (kind, *also) or design["items"] != len(items) or design["id"] in used:
                continue
            if "body" in fields and not roles & {"body", "text"}:
                continue
            if "body" in roles and "body" not in fields:
                continue
            if "value" in roles and "value" not in fields:
                continue
            if "head" in roles and "head" not in fields and not empty_heads:
                continue
            if "date" in roles and "date" not in fields:
                continue
            if "centre" in roles and not centre:
                continue
            x, y, w, h = design["bbox"]
            shape = abs((w / h) - (area.w / area.h))
            order = hashlib.sha256(f"{seed}:{design['id']}".encode()).hexdigest()
            # Shapes within the tolerance fit about as well once scaled, so the seed decides among them.
            matches.append((0 if shape <= tolerance else round(shape, 1), design["id"] not in on_topic, order, design))
        return [design for *_, design in sorted(matches, key=lambda m: m[:3])]

    def elements(self, design):
        path = self.folder / design["file"]
        if path not in self.decks:
            self.decks[path] = Presentation(path)
        tree = self.decks[path].slides[design["slide"] - 1].shapes._spTree
        return [copy.deepcopy(child) for child in tree if etree.QName(child).localname not in ("nvGrpSpPr", "grpSpPr")]


def scale(element, factor):
    for node in element.iter():
        if not isinstance(node.tag, str):
            continue
        tag = etree.QName(node).localname
        names = SCALED.get(tag, ()) + (("marL", "indent") if tag in LEVELS else ())
        for name in names:
            value = node.get(name)
            if value is not None and value.lstrip("-").isdigit():
                node.set(name, str(round(int(value) * factor)))


def own_xfrm(element):
    holder = element.find(qn("p:grpSpPr")) if etree.QName(element).localname == "grpSp" else element.find(qn("p:spPr"))
    if holder is None:
        holder = element.find(qn("p:xfrm"))
        return holder
    return holder.find(qn("a:xfrm"))


def text_shapes(elements):
    """The shapes that hold text or a slot, in document order."""
    return [shape for element in elements for shape in element.iter(qn("p:sp"))
            if SLOT.match(shape_name(shape)) or any((t.text or "").strip() for t in shape.iter(qn("a:t")))]


def shape_name(shape):
    return shape.find(qn("p:nvSpPr") + "/" + qn("p:cNvPr")).get("name", "")


def slot_key(shape, position):
    """How manifest.json names a text shape: its slot, or its position for the design's own lettering."""
    name = shape_name(shape)
    return name if SLOT.match(name) else f"#{position}"


def use_safe_boxes(design, elements):
    """Move every slot to the box fit.py found clear of the artwork, with no hidden padding."""
    for position, shape in enumerate(text_shapes(elements)):
        box = design.get("texts", {}).get(slot_key(shape, position), {}).get("box")
        if box is None:
            continue
        xfrm = shape.find(qn("p:spPr") + "/" + qn("a:xfrm"))
        x, y, w, h = (round(Inches(v)) for v in box)
        if xfrm.get("rot") in ("5400000", "16200000"):
            x, y, w, h = round(x + (w - h) / 2), round(y + (h - w) / 2), h, w
        for tag, values in (("a:off", {"x": x, "y": y}), ("a:ext", {"cx": w, "cy": h})):
            for name, value in values.items():
                xfrm.find(qn(tag)).set(name, str(value))
        body = shape.find(qn("p:txBody") + "/" + qn("a:bodyPr"))
        for inset in ("lIns", "tIns", "rIns", "bIns"):
            body.set(inset, "0")
        body.set("wrap", "square")
        for fitting in ("a:spAutoFit", "a:normAutofit"):
            for old in body.findall(qn(fitting)):
                body.remove(old)


def place(slide, library, design, area):
    """Copy the design into area, scaled to fit and centred; returns the added elements."""
    x, y, w, h = (Inches(v) for v in design["bbox"])
    factor = min(area.w / w, area.h / h, MAX_GROWTH)
    left = area.x + (area.w - w * factor) / 2
    top = area.y + (area.h - h * factor) / 2
    added = []
    tree = slide.shapes._spTree
    elements = library.elements(design)
    use_safe_boxes(design, elements)
    for element in elements:
        scale(element, factor)
        xfrm = own_xfrm(element)
        off = xfrm.find(qn("a:off")) if xfrm is not None else None
        if off is not None:
            off.set("x", str(round(int(off.get("x")) - x * factor + left)))
            off.set("y", str(round(int(off.get("y")) - y * factor + top)))
        tree.append(element)
        added.append(element)
    return added, factor


class Figures:
    """The drawings compose.js picks by subject: one group of shapes per slide of figures/<set>.pptx."""

    def __init__(self, folder=FIGURES):
        self.folder, self.decks = Path(folder), {}
        self.entries = {entry["id"]: entry for entry in json.loads((self.folder / "manifest.json").read_text(encoding="utf8"))}

    def place(self, slide, name, alt, area):
        """Copy the figure into area as large as it fits, centred, as one group with a description."""
        entry = self.entries[name]
        if entry["file"] not in self.decks:
            self.decks[entry["file"]] = Presentation(self.folder / entry["file"])
        source = self.decks[entry["file"]].slides[entry["slide"] - 1].shapes._spTree
        group = copy.deepcopy(source.find(qn("p:grpSp")))
        w, h = (Inches(v) for v in entry["size"])
        factor = min(area.w / w, area.h / h)
        xfrm = own_xfrm(group)
        off, ext = xfrm.find(qn("a:off")), xfrm.find(qn("a:ext"))
        ext.set("cx", str(round(w * factor)))
        ext.set("cy", str(round(h * factor)))
        off.set("x", str(round(area.x + (area.w - w * factor) / 2)))
        off.set("y", str(round(area.y + (area.h - h * factor) / 2)))
        for line in group.iter(qn("a:ln")):
            if line.get("w"):
                line.set("w", str(max(1, round(int(line.get("w")) * factor))))
        tree = slide.shapes._spTree
        first = 1 + max(int(shape.get("id")) for shape in tree.iter(qn("p:cNvPr")))
        for number, shape in enumerate(group.iter(qn("p:cNvPr")), first):
            shape.set("id", str(number))
        named = group.find(qn("p:nvGrpSpPr") + "/" + qn("p:cNvPr"))
        named.set("name", "Figure")
        named.set("descr", alt)
        tree.append(group)


def slot_width(shape, elements):
    """Text width of a slot in EMU, following any group scale above it."""
    ext = shape.find(qn("p:spPr") + "/" + qn("a:xfrm") + "/" + qn("a:ext"))
    width, height = int(ext.get("cx")), int(ext.get("cy"))
    parent = shape.getparent()
    while parent is not None and etree.QName(parent).localname == "grpSp":
        xfrm = parent.find(qn("p:grpSpPr") + "/" + qn("a:xfrm"))
        if xfrm is not None and xfrm.find(qn("a:chExt")) is not None:
            width = width * int(xfrm.find(qn("a:ext")).get("cx")) / max(1, int(xfrm.find(qn("a:chExt")).get("cx")))
            height = height * int(xfrm.find(qn("a:ext")).get("cy")) / max(1, int(xfrm.find(qn("a:chExt")).get("cy")))
        parent = parent.getparent()
    body = shape.find(qn("p:txBody") + "/" + qn("a:bodyPr"))
    inset = Inches(0.1)
    left = int(body.get("lIns", inset)) if body is not None else inset
    right = int(body.get("rIns", inset)) if body is not None else inset
    top = int(body.get("tIns", Inches(0.05))) if body is not None else Inches(0.05)
    bottom = int(body.get("bIns", Inches(0.05))) if body is not None else Inches(0.05)
    return width - left - right, height - top - bottom


def original_size(shape):
    sizes = [int(r.get("sz")) for r in shape.iter(qn("a:rPr"), qn("a:endParaRPr")) if r.get("sz")]
    return max(sizes) / 100 if sizes else 14


def fill(shape, parts, size, tools, back=None):
    """Replace the slot's text with parts [(text, bold)], keeping the first run's look."""
    body = shape.find(qn("p:txBody"))
    paragraphs = body.findall(qn("a:p"))
    first = paragraphs[0]
    for extra in paragraphs[1:]:
        body.remove(extra)
    runs = first.findall(qn("a:r"))
    template = copy.deepcopy(runs[0].find(qn("a:rPr"))) if runs and runs[0].find(qn("a:rPr")) is not None else etree.Element(qn("a:rPr"))
    for run in runs:
        first.remove(run)
    for field in first.findall(qn("a:fld")):
        first.remove(field)
    spacing = first.find(qn("a:pPr"))
    for tag in ("a:lnSpc", "a:spcBef", "a:spcAft") if spacing is not None else ():
        for old in spacing.findall(qn(tag)):
            spacing.remove(old)
    end = first.find(qn("a:endParaRPr"))
    for text, bold in parts:
        run = etree.Element(qn("a:r"))
        rpr = copy.deepcopy(template)
        rpr.set("sz", str(round(tools.scaled(size, text) * 100)))
        if bold is not None:
            rpr.set("b", "1" if bold else "0")
        tools.fonts(rpr, text)
        tools.on_background(rpr, back, size, bool(bold) if bold is not None else rpr.get("b") in ("1", "true"))
        run.append(rpr)
        etree.SubElement(run, qn("a:t")).text = text
        if end is not None:
            end.addprevious(run)
        else:
            first.append(run)
    autofit = body.find(qn("a:bodyPr") + "/" + qn("a:normAutofit"))
    if autofit is not None:
        autofit.getparent().remove(autofit)


def content(item, role):
    if role == "text":
        head, detail = item.get("head", ""), item.get("body", "")
        return [(f"{head}: " if detail else head, True), *([(detail, False)] if detail else [])] if head else [(detail, None)]
    value = item.get(role)
    return [(str(value), None)] if value else None


def fill_all(elements, design, items, centre, factor, tools):
    """Fill every slot; returns None when done, else why the text does not fit."""
    texts, planned, sizes = design.get("texts", {}), [], {}
    if "order" in design:
        items = [items[number - 1] for number in design["order"]]
    for position, shape in enumerate(text_shapes(elements)):
        match = SLOT.match(shape_name(shape))
        back = texts.get(slot_key(shape, position), {}).get("back")
        number, role = (int(match.group(1)), match.group(2)) if match and not match.group(3) else (0, "centre" if match else "number")
        if number > len(items):
            return f"design has more items than {len(items)}"
        parts = [(centre, None)] if role == "centre" else content(items[number - 1], role) if number else None
        if parts is None and role == "number":
            for rpr in shape.iter(qn("a:rPr")):
                tools.on_background(rpr, back, int(rpr.get("sz", 1800)) / 100, True)
            continue
        parts = parts or [("", None)]
        text = "".join(part for part, _ in parts)
        size = fitted_size(shape, text, parts, elements, tools)
        if size is None:
            return f"{text[:30]!r} does not fit its box"
        planned.append((shape, parts, role, back))
        sizes[role] = min(size, sizes.get(role, size))
    # One size per role, so sibling items look alike whatever their length.
    for shape, parts, role, back in planned:
        fill(shape, parts, sizes[role], tools, back)
    return None


def fitted_size(shape, text, parts, elements, tools):
    width, height = slot_width(shape, elements)
    start = original_size(shape)
    floor = max(tools.min_size, start * FLOOR)
    size = max(start, tools.min_size)
    bold = any(b for _, b in parts) or (all(b is None for _, b in parts) and slot_bold(shape))
    while size >= floor and tools.height([text], width, size, bold) > height:
        size -= 0.5
    return size if size >= floor else None


def slot_bold(shape):
    """Whether the slot's own text is bold, so it is measured the way it will render."""
    rpr = shape.find(".//" + qn("a:rPr"))
    return rpr is not None and rpr.get("b") in ("1", "true")


def remove(elements):
    for element in elements:
        element.getparent().remove(element)


def seed_for(title, number):
    return f"{title}:{number}"


BANGLA = re.compile(r"[\u0980-\u09F1\u09F4-\u09FF]")
BANGLA_FONT = "Nikosh"
BANGLA_SCALE = 1.1
MIN_SCALE = 0.8


def luminance(color):
    def channel(value):
        value /= 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
    r, g, b = (int(color[i:i + 2], 16) for i in (0, 2, 4))
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)


def contrast(a, b):
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


class Measure:
    """Measures text with check_layout's fonts and applies the deck's fonts to filled slots."""

    def __init__(self, latin, accents, ink, paper, min_size=DEFAULT_MIN_SIZE, colors=None, ground=None):
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from check_layout import resolve_font, text_width_emu

        self.resolve_font, self.text_width_emu = resolve_font, text_width_emu
        self.latin, self.accents, self.ink, self.paper = latin, accents, ink, paper
        self.min_size, self.ground = min_size, ground
        self.theme = colors and {**{slot: colors[role] for slot, role in THEME_ROLES.items()}, **{f"accent{i}": c for i, c in enumerate(accents, 1)}}

    def on_background(self, rpr, back, size, bold):
        """Keep the design's text colour where it reads on what is behind it, else use paper or ink."""
        if not back or not self.theme:
            return
        slot, keep, add = back
        base = self.theme[slot]
        behind = "".join(f"{round(min(255, max(0, keep * int(base[i:i + 2], 16) + add))):02X}" for i in (0, 2, 4))
        if behind == "FFFFFF" and self.ground:
            behind = self.ground
        fill = rpr.find(qn("a:solidFill"))
        named = fill[0] if fill is not None and len(fill) else None
        alias = {"bg1": "lt1", "tx1": "dk1", "bg2": "lt2", "tx2": "dk2"}
        current = self.ink if named is None else named.get("val") if named.tag == qn("a:srgbClr") else self.theme.get(alias.get(named.get("val"), named.get("val")))
        plain = named is None or not len(named)
        need = 3 if size >= 18 or (bold and size >= 14) else 4.5
        if plain and current and contrast(current, behind) >= need:
            return
        best = max((self.paper, self.ink), key=lambda color: contrast(color, behind))
        if fill is None:
            fill = etree.Element(qn("a:solidFill"))
            rpr.insert(1 if rpr.find(qn("a:ln")) is not None else 0, fill)
        for child in list(fill):
            fill.remove(child)
        etree.SubElement(fill, qn("a:srgbClr"), val=best)

    @staticmethod
    def scaled(size, text):
        return size * BANGLA_SCALE if BANGLA.search(text) else size

    def lines(self, text, width, size, bold):
        count, current = 1, 0
        for word in text.split():
            bangla = bool(BANGLA.search(word))
            font = self.resolve_font(BANGLA_FONT if bangla else self.latin, bold, False)
            real = size * BANGLA_SCALE if bangla else size
            bare, word_width = (self.text_width_emu(text, font, real) for text in (word, word + " "))
            if bare * SAFETY > width:
                return 10_000
            if current and max((current + bare) * SAFETY, current + word_width) > width:
                count, current = count + 1, word_width
            else:
                current += word_width
        return count

    def height(self, paragraphs, width, size, bold):
        points = sum(self.lines(p, width, size, bold) * self.scaled(size, p) * self.leading(p, bold) for p in paragraphs)
        return Pt(points + (len(paragraphs) - 1) * size * 0.4)

    def leading(self, text, bold):
        """The font's own line height, as a multiple of its size."""
        font = self.resolve_font(BANGLA_FONT if BANGLA.search(text) else self.latin, bold, False)
        return max(1.2, sum(font.getmetrics()) / 100) if hasattr(font, "getmetrics") else 1.3

    def fonts(self, rpr, text):
        for tag in ("a:latin", "a:ea", "a:cs"):
            for old in rpr.findall(qn(tag)):
                rpr.remove(old)
        bangla = bool(BANGLA.search(text))
        face = BANGLA_FONT if bangla else self.latin
        anchor = None
        for tag in ("a:ln", "a:solidFill", "a:gradFill", "a:noFill", "a:effectLst", "a:highlight", "a:uLnTx", "a:uLn", "a:uFillTx", "a:uFill"):
            found = rpr.find(qn(tag))
            if found is not None:
                anchor = found
        faces = [etree.Element(qn(tag), typeface=face) for tag in ("a:latin", "a:ea", "a:cs")]
        for i, element in enumerate(faces):
            if anchor is None:
                rpr.insert(i, element)
            else:
                anchor.addnext(element)
                anchor = element
        if bangla:
            rpr.set("lang", "bn-BD")
        if not self.theme:
            self.readable(rpr)

    def readable(self, rpr):
        """Text set in a pale theme accent is hard to read on the page: use ink instead."""
        fill = rpr.find(qn("a:solidFill"))
        slot = fill.find(qn("a:schemeClr")) if fill is not None else None
        if slot is None or not slot.get("val", "").startswith("accent"):
            return
        color = self.accents[int(slot.get("val")[-1]) - 1]
        if contrast(color, self.paper) < 3:
            fill.remove(slot)
            etree.SubElement(fill, qn("a:srgbClr"), val=self.ink)


class Area:
    def __init__(self, box):
        self.x, self.y, self.w, self.h = (Inches(v) for v in box)


def item_fields(item):
    if isinstance(item, dict):
        return {key: str(value) for key, value in item.items() if value not in (None, "")}
    head, *rest = item
    return {"head": head, **({"body": rest[0]} if rest and rest[0] else {})}


def place_all(deck_path, placements):
    """Place every infographic; returns the problems, empty when all were placed."""
    deck = Presentation(deck_path)
    library = Library()
    used, problems, figures = set(), [], None
    for spec in placements:
        slide = deck.slides[spec["slide"] - 1]
        if "figure" in spec:
            figures = figures or Figures()
            figures.place(slide, spec["figure"], spec["alt"], Area(spec["box"]))
            continue
        items = [item_fields(item) for item in spec["items"]]
        area = Area(spec["box"])
        tools = Measure(spec["font"], spec["accents"], spec["ink"], spec["paper"], spec.get("minSize", DEFAULT_MIN_SIZE), spec.get("colors"), spec.get("ground"))
        candidates = library.choose(spec["kind"], items, spec.get("centre"), area, spec["seed"], used, tolerance=spec.get("tolerance", SHAPE_TOLERANCE), also=spec.get("also", ()), on_topic=spec.get("onTopic", ()))
        reason = "no design with these fields: give every item a detail, or none"
        for design in candidates:
            elements, factor = place(slide, library, design, area)
            if factor < MIN_SCALE:
                remove(elements)
                reason = "the box is too small: give it at least 8 x 4 inches"
                continue
            reason = fill_all(elements, design, items, spec.get("centre"), factor, tools)
            if reason is None:
                used.add(design["id"])
                break
            remove(elements)
        if reason is not None:
            problems.append(f"Page {spec.get('page', spec['slide'])}: no {spec['kind']} design fits ({reason}); shorten the headings and details")
    if not problems:
        deck.save(deck_path)
    return problems


def main(argv):
    if len(argv) != 2:
        print("usage: python3 infographic.py deck.pptx placements.json")
        return 1
    problems = place_all(argv[0], json.loads(Path(argv[1]).read_text(encoding="utf8")))
    for problem in problems:
        print(problem)
    return 2 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
