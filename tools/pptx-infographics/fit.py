"""Work out where text may safely go in each infographic design, from its rendered artwork.

    python3 fit.py [--library DIR]

The packs' own text boxes are looser than the shapes behind them: a label box can hang over an
icon, or run past a card. This renders every design without text and writes into manifest.json,
per text shape:

  box   the largest box around the original one that stays on one plain background, clear of every
        edge and of the other text, in inches on the design's slide
  back  what is behind it as [theme slot, keep, add], so infographic.py can pick readable text for
        any palette: colour = keep * slot + add

Per design it also checks that items follow the numbers or letters drawn beside them, or else read
in order. "order" says which item goes in each slot when the pack had them mixed up.

A design with a slot too small to use, or an order nobody could follow, gets "unsafe" with the
reason, and infographic.py skips it.
Run it after build.py or curate.py changes the library, then check with audit.py --library.
"""

import argparse
import itertools
import json
import math
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

from audit import DPI, audit_deck_of, hide_text, pixels, recolour, render, theme_of

from infographic import LIBRARY, Library, slot_key, text_shapes  # noqa: E402  (audit puts it on the path)
from pptx.oxml.ns import qn

PALETTES = ("harbour", "campus", "signal", "solar", "copper")
EMU = 914400
"""Clearance from any edge, and gap between two texts, in pixels at the audit's resolution."""
CLEAR = 5
GAP = 9
PLAIN = 30
GROW = {"w": 1.4, "h": 1.6}
"""Smallest usable box per role, in inches."""
SMALLEST = {"body": (0.95, 0.4), "text": (0.95, 0.45), "head": (0.75, 0.2), "date": (0.5, 0.18), "value": (0.4, 0.22), "centre": (0.7, 0.25)}
FITTED = set(SMALLEST)
"""Designs dropped after a look at them, for what the rules below cannot see."""
REVIEWED = {
    "a-pyramid-pyramid-infographics-008": "its labels sit beside other levels' numbers",
    "a-roadmap-roadmap-infographics-012": "its six text columns touch",
}


def alignment(shape):
    ppr, body = shape.find(".//" + qn("a:pPr")), shape.find(qn("p:txBody") + "/" + qn("a:bodyPr"))
    return (ppr.get("algn") if ppr is not None else None) or "l", (body.get("anchor") if body is not None else None) or "t"


def pixel_box(shape):
    xfrm = shape.find(qn("p:spPr") + "/" + qn("a:xfrm"))
    off, ext = xfrm.find(qn("a:off")), xfrm.find(qn("a:ext"))
    x, y, w, h = (int(v) / EMU * DPI for v in (off.get("x"), off.get("y"), ext.get("cx"), ext.get("cy")))
    if xfrm.get("rot") in ("5400000", "16200000"):
        x, y, w, h = x + (w - h) / 2, y + (h - w) / 2, h, w
    return [round(x), round(y), round(x + w), round(y + h)]


def background(image, box, align, anchor):
    """The colour where the text's first line falls."""
    x0, y0, x1, y1 = box
    w, h = min(x1 - x0, max(30, (x1 - x0) * 0.6)), min(y1 - y0, 24)
    left = {"l": x0 + 6, "ctr": (x0 + x1 - w) / 2, "r": x1 - w - 6}.get(align, x0)
    top = {"t": y0 + 4, "ctr": (y0 + y1 - h) / 2, "b": y1 - h - 4}.get(anchor, y0)
    patch = image[max(0, int(top)):int(top + h), max(0, int(left)):int(left + w)]
    return np.median(patch.reshape(-1, 3), axis=0) if patch.size else np.array([255, 255, 255])


def edges_near(box, images, colours):
    """Where the artwork differs from the text's own background, as far out as the box could grow."""
    height, width, _ = images[0].shape
    reach_x, reach_y = round((box[2] - box[0]) * 0.5) + 20, round((box[3] - box[1]) * 0.7) + 20
    x0, y0, x1, y1 = max(0, box[0] - reach_x), max(0, box[1] - reach_y), min(width, box[2] + reach_x), min(height, box[3] + reach_y)
    edges = np.ones((height, width), bool)
    edges[y0:y1, x0:x1] = np.any([np.linalg.norm(image[y0:y1, x0:x1].astype(float) - colour, axis=2) > PLAIN
                                  for image, colour in zip(images, colours)], axis=0)
    return edges


def dirty(edges, box):
    x0, y0, x1, y1 = box
    height, width = edges.shape
    if x0 < CLEAR or y0 < CLEAR or x1 > width - CLEAR or y1 > height - CLEAR:
        return True
    return bool(edges[y0 - CLEAR:y1 + CLEAR, x0 - CLEAR:x1 + CLEAR].any())


def shrink(edges, box, align, anchor):
    """Trim the box, keeping it anchored as its text is, until nothing but plain background is in it."""
    height, width = edges.shape
    x0, y0, x1, y1 = max(CLEAR, box[0]), max(CLEAR, box[1]), min(width - CLEAR, box[2]), min(height - CLEAR, box[3])
    while x1 - x0 > 8 and y1 - y0 > 8:
        area = edges[y0 - CLEAR:y1 + CLEAR, x0 - CLEAR:x1 + CLEAR]
        if not area.any():
            break
        rows, cols = np.nonzero(area)
        # How far each side would have to come in to clear the nearest offending pixels.
        reach = {"left": np.mean(cols < area.shape[1] * 0.25), "right": np.mean(cols > area.shape[1] * 0.75),
                 "top": np.mean(rows < area.shape[0] * 0.25), "bottom": np.mean(rows > area.shape[0] * 0.75)}
        side = max(reach, key=reach.get)
        if reach[side] == 0:
            side = "bottom" if anchor == "t" else "top" if anchor == "b" else "right" if align == "l" else "left"
        if side in ("left", "right") and align == "ctr":
            x0, x1 = x0 + 1, x1 - 1
        elif side in ("top", "bottom") and anchor == "ctr":
            y0, y1 = y0 + 1, y1 - 1
        else:
            x0, y0, x1, y1 = x0 + (side == "left"), y0 + (side == "top"), x1 - (side == "right"), y1 - (side == "bottom")
    return [x0, y0, x1, y1]


def separate(boxes, aligned):
    """Trim boxes that overlap along their shorter overlap, half each; centred text stays centred."""
    names = list(boxes)
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            p, q = boxes[a], boxes[b]
            across, down = min(p[2], q[2]) - max(p[0], q[0]), min(p[3], q[3]) - max(p[1], q[1])
            if across <= -GAP or down <= -GAP:
                continue
            axis = 0 if across < down else 1
            first, second = (a, b) if p[axis] + p[axis + 2] < q[axis] + q[axis + 2] else (b, a)
            cut = (min(across, down) + GAP + 1) // 2
            boxes[first][axis + 2] -= cut
            boxes[second][axis] += cut
            for name, other in ((first, axis), (second, axis + 2)):
                if aligned[name][axis] == "ctr":
                    boxes[name][other] += cut if other == axis else -cut


def grow(name, boxes, edges, align, anchor, limits):
    box = boxes[name]
    widest, tallest = (box[2] - box[0]) * GROW["w"], (box[3] - box[1]) * GROW["h"]
    others = [other for key, other in boxes.items() if key != name]

    def free(candidate):
        if candidate[0] < limits[0] or candidate[1] < limits[1] or candidate[2] > limits[2] or candidate[3] > limits[3]:
            return False
        if any(min(candidate[2], o[2]) - max(candidate[0], o[0]) > -GAP and min(candidate[3], o[3]) - max(candidate[1], o[1]) > -GAP for o in others):
            return False
        return not dirty(edges, candidate)

    steps = {"l": (0, 0, 2, 0), "r": (-2, 0, 0, 0), "ctr": (-1, 0, 1, 0)}.get(align, (0, 0, 2, 0)), {"t": (0, 0, 0, 2), "b": (0, -2, 0, 0), "ctr": (0, -1, 0, 1)}[anchor]
    for step, axis, most in ((steps[0], 0, widest), (steps[1], 1, tallest)):
        while box[axis + 2] - box[axis] < most:
            bigger = [v + s for v, s in zip(box, step)]
            if not free(bigger):
                break
            box[:] = bigger


def behind(colours, themes):
    """[slot, keep, add] that best predicts the background seen in each palette."""
    seen = np.concatenate(colours)
    best = None
    for slot in themes[0]:
        base = np.concatenate([theme[slot] for theme in themes])
        spread = np.stack([base, np.ones_like(base)], axis=1)
        (keep, add), *_ = np.linalg.lstsq(spread, seen, rcond=None)
        error = float(np.abs(spread @ (keep, add) - seen).mean())
        if best is None or error < best[0] - 0.5:
            best = (error, [slot, round(float(keep), 3), round(float(add), 1)])
    return best


def rgb(colour):
    return np.array([int(colour[i:i + 2], 16) for i in (0, 2, 4)], float)


LETTERS = {**{str(n): n for n in range(1, 10)}, **{f"0{n}": n for n in range(1, 10)}, **{c: n for n, c in enumerate("ABCDEFG", 1)}}
SWOT = {"S": 1, "W": 2, "O": 3, "T": 4}


def reads_in_order(kind, points, middle, width):
    """Whether items placed at these points read 1, 2, 3… by rows, by columns, or clockwise around the artwork."""
    pairs = list(zip(points, points[1:]))
    if all(b[1] - a[1] > 0.4 or (abs(b[1] - a[1]) <= 0.7 and b[0] > a[0]) for a, b in pairs):
        return True
    if all(b[0] - a[0] > 0.4 or (abs(b[0] - a[0]) <= 0.7 and b[1] > a[1]) for a, b in pairs):
        return True
    x, y = (sum(p[axis] for p in points) / len(points) for axis in (0, 1))
    if kind not in ("cycle", "process") or abs(x - middle) > width * 0.15:
        return False
    angles = [math.atan2(p[0] - x, y - p[1]) % (2 * math.pi) for p in points]
    turned = sum((b - a) % (2 * math.pi) for a, b in zip(angles, angles[1:] + angles[:1]))
    return abs(turned - 2 * math.pi) < 0.01


def item_order(design, shapes):
    """(order, problem): the item each slot number should take, or None when they are right already."""
    places, marks, count = {}, [], design["items"]
    for key, shape in shapes.items():
        x0, y0, x1, y1 = pixel_box(shape)
        centre = ((x0 + x1) / 2 / DPI, (y0 + y1) / 2 / DPI)
        role = key.split(".")[-1]
        if key.startswith("slot:item") and role != "number":
            places.setdefault(int(key[9:].split(".")[0]), []).append(centre)
        elif key != "slot:centre":
            marks.append(("".join(t.text or "" for t in shape.iter(qn("a:t"))).strip(), centre))
    numbers = [((SWOT if design["kind"] == "swot" else LETTERS).get(text), centre) for text, centre in marks]
    if numbers:
        if {number for number, _ in numbers} != set(range(1, count + 1)) or len(numbers) != count:
            return None, f"its lettering is incomplete: {' '.join(text for text, _ in marks)}"
        at = dict(numbers)
        cost = {(slot, n): min(math.dist(at[n], p) for p in places[slot]) for slot in places for n in at}
        total = lambda order: sum(cost[slot, n] for slot, n in enumerate(order, 1))  # noqa: E731
        plain = tuple(range(1, count + 1))
        best = min(itertools.permutations(plain), key=total)
        return (list(best), None) if total(best) < total(plain) * 0.9 else (None, None)
    points = [tuple(sum(p[axis] for p in places[n]) / len(places[n]) for axis in (0, 1)) for n in sorted(places)]
    x, _, w, _ = design["bbox"]
    if reads_in_order(design["kind"], points, x + w / 2, w):
        return None, None
    if design["kind"] == "matrix":
        ranked = sorted(range(count), key=lambda i: (round(points[i][1]), points[i][0]))
        order = [ranked.index(i) + 1 for i in range(count)]
        if reads_in_order("matrix", [points[i] for i in ranked], x + w / 2, w):
            return order, None
    return None, "its items do not read in order"


def fit_design(design, elements, images, themes):
    shapes = {slot_key(shape, i): shape for i, shape in enumerate(text_shapes(elements))}
    x, y, w, h = design["bbox"]
    limits = [round(v * DPI) for v in (max(0.2, x - 0.1), max(0.2, y - 0.1), min(13.13, x + w + 0.1), min(7.3, y + h + 0.1))]
    boxes, edges, texts, lost = {}, {}, {}, 0
    for key, shape in shapes.items():
        box, (align, anchor) = pixel_box(shape), alignment(shape)
        colours = [background(image, box, align, anchor) for image in images]
        error, back = behind(colours, themes)
        lost = max(lost, error)
        texts[key] = {"back": back}
        role = key.split(".")[-1].split(":")[-1]
        if role not in FITTED:
            continue
        edges[key] = edges_near(box, images, colours)
        boxes[key] = shrink(edges[key], box, align, anchor)
    separate(boxes, {key: alignment(shapes[key]) for key in boxes})
    for key in boxes:
        grow(key, boxes, edges[key], *alignment(shapes[key]), limits)
    order, problem = item_order(design, shapes)
    for key, box in boxes.items():
        inches = [round(v / DPI, 3) for v in (box[0], box[1], box[2] - box[0], box[3] - box[1])]
        texts[key]["box"] = inches
        role = key.split(".")[-1].split(":")[-1]
        if inches[2] < SMALLEST[role][0] or inches[3] < SMALLEST[role][1]:
            problem = problem or f"{key} has only {inches[2]:.2f} x {inches[3]:.2f} in clear"
    return texts, order, problem, lost


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--library", type=Path, default=LIBRARY)
    args = parser.parse_args(argv)
    library = Library(args.library, every=True)
    themes = [theme_of(name) for name in PALETTES]
    slots = {"lt1": "paper", "dk1": "ink", "dk2": "dark", "lt2": "surface"}
    tables = [{**{f"accent{i}": rgb(c) for i, c in enumerate(theme["accents"], 1)}, **{s: rgb(theme[r]) for s, r in slots.items()}} for theme in themes]
    with tempfile.TemporaryDirectory() as temp:
        shown = Path(temp) / "designs.pptx"
        audit_deck_of(library, shown)
        views = []
        for name, theme in zip(PALETTES, themes):
            folder = Path(temp) / name
            folder.mkdir()
            bare = folder / "bare.pptx"
            hide_text(shown, bare)
            recolour(bare, theme)
            views.append(pixels(render(bare, folder), folder))
        unsafe, worst = 0, 0
        for n, design in enumerate(library.designs):
            images = [np.asarray(Image.open(view[n]).convert("RGB")) for view in views]
            for old in ("unsafe", "order"):
                design.pop(old, None)
            design["texts"], order, problem, lost = fit_design(design, library.elements(design), images, tables)
            problem = problem or REVIEWED.get(design["id"])
            worst = max(worst, lost)
            if order:
                design["order"] = order
                print(f"  reordered {design['id']}: {order}")
            if problem:
                unsafe += 1
                design["unsafe"] = problem
                print(f"  unsafe {design['id']}: {problem}")
    lines = ",\n".join(json.dumps(design, ensure_ascii=False) for design in library.designs)
    (args.library / "manifest.json").write_text(f"[\n{lines}\n]\n", encoding="utf8")
    print(f"{len(library.designs)} designs fitted, {unsafe} unsafe, background colours predicted within {worst:.0f}/255")


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
