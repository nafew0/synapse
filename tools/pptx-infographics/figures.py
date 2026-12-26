"""Turn the packs' scene drawings into the figure library compose.js picks from by subject.

    python3 figures.py CATALOGUE.jsonl FIGURES_DIR [--sets "Science,Meeting"] [--picks figures-v1.json]

A scene is one large group of vector shapes on a slide. For each, this:
- lifts the group off its slide, at our 13.333 x 7.5 in size (the packs are twice that)
- turns the drawing's black, white and grey into the deck's ink and paper, and keeps its accent
  colours as theme slots, so it takes any palette
- drops hidden data and rounds the outlines to 1/400 inch, which makes the file about 10 times smaller

It writes FIGURES_DIR/<set>.pptx, one figure per slide, and FIGURES_DIR/manifest.json. With --picks
it keeps only the figures named there, with the title and the words that describe each. Without,
it writes every scene found in the sets, to choose from.
"""

import argparse
import colorsys
import json
import re
import sys
import zipfile
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.util import Inches

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from build import q, rels_name, resolve, slide_parts, source_path, strip_links, text_of, walk  # noqa: E402
from clean import scale  # noqa: E402  (build puts pptx-themes on the path)

EMU = 914400
"""Outline precision, in points per inch."""
PRECISION = 400
LEAST_SHAPES = 25
"""A scene covers at least this share of the slide's height, both ways."""
LEAST_SIZE = 0.27

# Sets that keep the colours they were drawn in: crops and soil look wrong in a deck's blue or purple.
NATURAL = ("Agriculture",)
COLOURS = ("dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6")


def scheme_of(package, part):
    """The hex colour behind each scheme name a slide may use, through its master's colour map."""
    def linked(source, kind):
        rels = etree.fromstring(package.read(rels_name(source)))
        return resolve(source, next(r.get("Target") for r in rels if r.get("Type").endswith(kind)))

    master = linked(linked(part, "/slideLayout"), "/slideMaster")
    scheme = etree.fromstring(package.read(linked(master, "/theme"))).find(".//" + q("a:clrScheme"))
    colours = {}
    for name in COLOURS:
        value = scheme.find(q(f"a:{name}"))[0]
        colours[name] = (value.get("lastClr") or value.get("val")).upper()
    mapping = etree.fromstring(package.read(master)).find(q("p:clrMap"))
    return {**colours, **{alias: colours[name] for alias, name in mapping.attrib.items() if name in colours}}


def tone(hex_value):
    """ink, paper or a grey share of paper for a colour without hue; None for a real colour."""
    r, g, b = (int(hex_value[i:i + 2], 16) / 255 for i in (0, 2, 4))
    _, light, _ = colorsys.rgb_to_hls(r, g, b)
    if max(r, g, b) - min(r, g, b) > 0.08:
        return None
    return "ink" if light < 0.3 else "paper" if light > 0.97 else light


def recolour(tree, scheme, natural=False):
    """Neutral colours follow the deck's ink and paper; accents stay slots; the rest stay as drawn."""
    by_hex = {scheme[f"accent{n}"]: f"accent{n}" for n in range(6, 0, -1)}
    for colour in list(tree.iter(q("a:srgbClr"), q("a:schemeClr"))):
        value = colour.get("val")
        hex_value = value.upper() if colour.tag == q("a:srgbClr") else scheme.get(value)
        if hex_value is None:
            continue
        if natural and hex_value in by_hex:
            fixed = etree.Element(q("a:srgbClr"), val=hex_value)
            fixed.extend(list(colour))
            colour.getparent().replace(colour, fixed)
            continue
        kind = tone(hex_value)
        slot = "tx1" if kind == "ink" else "bg1" if kind is not None else by_hex.get(hex_value)
        if slot is None:
            continue
        new = etree.Element(q("a:schemeClr"), val=slot)
        if isinstance(kind, float):
            etree.SubElement(new, q("a:lumMod"), val=str(round(kind * 100) * 1000))
        for child in colour:
            new.append(child)
        colour.getparent().replace(colour, new)


def lighten(tree):
    """Remove what does not draw, and round outlines."""
    for tag in ("p:extLst", "a:extLst", "a:cxnLst", "a:ahLst", "a:spLocks", "p:custDataLst"):
        for node in list(tree.iter(q(tag))):
            node.getparent().remove(node)
    for shape in tree.iter(q("a:custGeom")):
        named = {guide.get("name") for guide in shape.iter(q("a:gd"))}
        used = {value for node in shape.iter(q("a:pt"), q("a:arcTo")) for value in node.attrib.values()}
        if named and not named & used:  # guides left from another program, which nothing draws with
            for guides in shape.findall(q("a:gdLst")):
                shape.remove(guides)
            frame = shape.find(q("a:rect"))
            if frame is not None:
                frame.attrib.update({"l": "0", "t": "0", "r": "r", "b": "b"})
    for shape in tree.iter(q("p:sp")):
        body = shape.find(q("p:txBody"))
        if body is not None:
            shape.remove(body)
        props, style = shape.find(q("p:spPr")), shape.find(q("p:style"))
        filled = any(props.find(q(t)) is not None for t in ("a:solidFill", "a:gradFill", "a:noFill", "a:grpFill"))
        if style is not None and filled and props.find(q("a:ln")) is not None:
            shape.remove(style)
    for number, named in enumerate(tree.iter(q("p:cNvPr")), 1):
        named.attrib.clear()
        named.set("id", str(number))
        named.set("name", f"Shape {number}")
    for shape, (_, _, w, h), _ in walk([tree]):
        for path in shape.iter(q("a:path")):
            across, down = int(path.get("w", 0)), int(path.get("h", 0))
            longest = max(across, down)
            if not longest:
                continue
            factor = max(40, max(w, h) / EMU * PRECISION) / longest
            if factor >= 1:
                continue
            path.set("w", str(max(1, round(across * factor)) if across else 0))
            path.set("h", str(max(1, round(down * factor)) if down else 0))
            for node in path.iter(q("a:pt"), q("a:arcTo")):
                for name in ("x", "y", "wR", "hR"):
                    if re.fullmatch(r"-?\d+", node.get(name, "")):
                        node.set(name, str(round(int(node.get(name)) * factor)))


def scenes(tree, width, height):
    """The groups on a slide large and detailed enough to be a drawing, without text or pictures."""
    for group in tree.findall(q("p:grpSp")):
        xfrm = group.find(q("p:grpSpPr") + "/" + q("a:xfrm"))
        if xfrm is None or group.find(".//" + q("p:pic")) is not None or text_of(group):
            continue
        ext = xfrm.find(q("a:ext"))
        size = min(int(ext.get("cx")), int(ext.get("cy")))
        if size >= LEAST_SIZE * height and sum(1 for _ in walk([group])) >= LEAST_SHAPES:
            yield group


def move_to_origin(group):
    xfrm = group.find(q("p:grpSpPr") + "/" + q("a:xfrm"))
    off, ext = xfrm.find(q("a:off")), xfrm.find(q("a:ext"))
    off.set("x", "0")
    off.set("y", "0")
    return [round(int(ext.get(name)) / EMU, 2) for name in ("cx", "cy")]


def find_scenes(catalogue, sets, picks):
    rows = [json.loads(line) for line in Path(catalogue).read_text(encoding="utf8").splitlines()]
    packages = {}
    for row in rows:
        if row["pack"] != "A" or row["topic"] not in sets:
            continue
        path = source_path(catalogue, row["deck"])
        if path not in packages:
            package = zipfile.ZipFile(path)
            packages[path] = (package, *slide_parts(package))
        package, parts, width, height = packages[path]
        part = parts[row["slide"] - 1]
        slide = etree.fromstring(package.read(part))
        base = f"{re.sub(r'[^a-z0-9]+', '-', row['topic'].lower())}-{row['slide']:02d}"
        for number, group in enumerate(scenes(slide.find(q("p:cSld") + "/" + q("p:spTree")), width, height)):
            name = base + ("" if number == 0 else "abcdefgh"[number])
            if picks is not None and name not in picks:
                continue
            strip_links(group)
            recolour(group, scheme_of(package, part), row["topic"] in NATURAL)
            scale(group, Inches(13.333) / width)
            lighten(group)
            yield {"id": name, "set": row["topic"], "size": move_to_origin(group), "source": f"{Path(path).name}#{row['slide']}"}, group


def write(library, found, picks):
    library.mkdir(parents=True, exist_ok=True)
    by_set = {}
    for entry, group in found:
        by_set.setdefault(entry["set"], []).append((entry, group))
    index = []
    for name, entries in by_set.items():
        deck = Presentation()
        deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
        file = re.sub(r"[^a-z0-9]+", "-", name.lower()) + ".pptx"
        for number, (entry, group) in enumerate(entries, 1):
            deck.slides.add_slide(deck.slide_layouts[6]).shapes._spTree.append(group)
            index.append({**entry, "file": file, "slide": number, **(picks or {}).get(entry["id"], {})})
        deck.save(library / file)
    lines = ",\n".join(json.dumps(entry, ensure_ascii=False) for entry in index)
    (library / "manifest.json").write_text(f"[\n{lines}\n]\n", encoding="utf8")
    return index


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("catalogue")
    parser.add_argument("library", type=Path)
    parser.add_argument("--sets", default="")
    parser.add_argument("--picks", type=Path)
    args = parser.parse_args(argv)
    picks = json.loads(args.picks.read_text(encoding="utf8")) if args.picks else None
    sets = set(filter(None, args.sets.split(","))) or {pick["set"] for pick in picks.values()}
    index = write(args.library, find_scenes(args.catalogue, sets, picks), picks)
    missing = {name for name, pick in (picks or {}).items() if pick["set"] in sets} - {entry["id"] for entry in index}
    print(f"{len(index)} figures in {len({e['set'] for e in index})} sets, {sum(f.stat().st_size for f in args.library.iterdir()) / 1e6:.1f} MB")
    if missing:
        print("not found: " + ", ".join(sorted(missing)))
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
