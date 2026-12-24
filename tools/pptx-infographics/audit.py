"""Check, on rendered slides, that text stays inside the shapes it belongs to.

    python3 audit.py deck.pptx [--json out.json]      audit any deck
    python3 audit.py --library [--json out.json]      fill every infographic design and audit it

A layout check compares box sizes; it cannot see a circle's curve or an icon under a label. This
renders the deck twice, once with its text invisible, and looks at what lies under every word:

  crosses   an edge runs under the word, so it leaves its shape or sits on artwork
  overlaps  two words are drawn over each other
  contrast  the word is hard to read on what is behind it
  outside   the word leaves the slide

Needs soffice, pdftotext and pdftoppm, which the code sandbox and the test image have.
"""

import argparse
import json
import re
import subprocess
import sys
import tempfile
import zipfile
from collections import defaultdict
from html import unescape
from pathlib import Path

import numpy as np
from lxml import etree
from PIL import Image
from pptx import Presentation
from pptx.oxml.ns import qn
from pptx.util import Inches

SCRIPTS = Path(__file__).resolve().parents[2] / "skill/pptx/scripts"
sys.path.insert(0, str(SCRIPTS))
DPI = 96
SCALE = DPI / 72
"""Colour distance from the word's background that counts as an edge, and how much of the word it must cover."""
EDGE_DISTANCE = 45
EDGE_SHARE = 0.05
OVERLAP_SHARE = 0.18
MIN_CONTRAST = 3.0
"""The packs set big numerals half over a circle on purpose, so lettering may cross an edge."""
LETTERING = re.compile(r"[0-9\u09E6-\u09EF]{1,2}|[A-Z]")
WORD = re.compile(r'<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">(.*?)</word>')

ENGLISH = {
    "heads": ["Plan together", "Collect samples", "Review findings", "Publish results", "Train the team", "Share lessons"],
    "body": "Agree the main questions with every partner before the field work starts next month".split(),
}
BANGLA = {
    "heads": ["যৌথ পরিকল্পনা", "নমুনা সংগ্রহ", "ফলাফল পর্যালোচনা", "ফল প্রকাশ", "দলের প্রশিক্ষণ", "অভিজ্ঞতা বিনিময়"],
    "body": "মাঠের কাজ শুরুর আগে সব অংশীদারের সঙ্গে মূল প্রশ্নগুলো ঠিক করা হবে আগামী মাসে".split(),
}


def render(deck, folder):
    subprocess.run(["soffice", f"-env:UserInstallation=file://{folder}/profile", "--headless", "--convert-to", "pdf",
                    "--outdir", str(folder), str(deck)], check=True, capture_output=True, timeout=280)
    return folder / f"{deck.stem}.pdf"


def pixels(pdf, folder):
    subprocess.run(["pdftoppm", "-r", str(DPI), "-png", str(pdf), str(folder / pdf.stem)], check=True, timeout=280)
    return sorted(folder.glob(f"{pdf.stem}-*.png"))


def hide_text(source, target):
    """The same deck with fully transparent text, so every shape keeps its size and place."""
    deck = Presentation(source)
    for slide in deck.slides:
        for tag in ("a:r", "a:fld"):
            for run in slide.shapes._spTree.iter(qn(tag)):
                rpr = run.find(qn("a:rPr"))
                if rpr is None:
                    rpr = etree.Element(qn("a:rPr"))
                    run.insert(0, rpr)
                for old in [child for child in rpr if etree.QName(child).localname in ("solidFill", "gradFill", "noFill", "ln", "effectLst")]:
                    rpr.remove(old)
                fill = etree.Element(qn("a:solidFill"))
                etree.SubElement(etree.SubElement(fill, qn("a:srgbClr"), val="FFFFFF"), qn("a:alpha"), val="0")
                rpr.insert(0, fill)
    deck.save(target)


def luminance(rgb):
    channel = np.asarray(rgb, float) / 255
    channel = np.where(channel <= 0.04045, channel / 12.92, ((channel + 0.055) / 1.055) ** 2.4)
    return float(channel @ (0.2126, 0.7152, 0.0722))


def contrast(a, b):
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


def words_of(pdf):
    text = subprocess.run(["pdftotext", "-bbox", str(pdf), "-"], check=True, capture_output=True, text=True, timeout=120).stdout
    return [[(*(float(v) for v in m.groups()[:4]), unescape(m.group(5))) for m in WORD.finditer(page)] for page in text.split("<page ")[1:]]


def audit_page(words, shown, bare):
    height, width, _ = bare.shape
    found, kept = [], []
    for x0, y0, x1, y1, word in words:
        # The PDF box is the font's full line; the ink sits in the middle of it.
        trim = (y1 - y0) * 0.2
        left, top, right, bottom = (round(v * SCALE) for v in (x0, y0 + trim, x1, y1 - trim))
        if left < 0 or top < 0 or right > width or bottom > height:
            found.append(("outside", word))
            continue
        under, over = bare[top:bottom, left:right].astype(int), shown[top:bottom, left:right].astype(int)
        if not under.size:
            continue
        if not any(character.isalnum() for character in word) or (np.array_equal(under, over) and under.std() > 8):
            continue  # punctuation, and chart labels, which cannot be hidden
        base = np.median(under.reshape(-1, 3), axis=0)
        if not LETTERING.fullmatch(word) and (np.linalg.norm(under - base, axis=2) > EDGE_DISTANCE).mean() > EDGE_SHARE:
            found.append(("crosses", word))
        ink = np.linalg.norm(over - under, axis=2)
        if ink.max() < 25:
            found.append(("contrast", word))
        else:
            # One thin letter is mostly soft edge, so take its strongest pixel.
            colour = np.median(over[ink > ink.max() * (0.8 if len(word) > 2 else 0.98)], axis=0)
            if contrast(colour, base) < MIN_CONTRAST:
                found.append(("contrast", word))
        for a, b, c, d, other in kept:
            shared = max(0, min(right, c) - max(left, a)) * max(0, min(bottom, d) - max(top, b))
            if shared > OVERLAP_SHARE * min((right - left) * (bottom - top), (c - a) * (d - b)):
                found.append(("overlaps", f"{word} / {other}"))
                break
        kept.append((left, top, right, bottom, word))
    return found


def audit(deck):
    """{slide number: [(problem, word)]} for the slides that have any."""
    with tempfile.TemporaryDirectory() as temp:
        folder = Path(temp)
        shown, bare = folder / "shown.pptx", folder / "bare.pptx"
        shown.write_bytes(Path(deck).read_bytes())
        hide_text(shown, bare)
        shown_pdf, bare_pdf = render(shown, folder), render(bare, folder)
        pairs = zip(words_of(shown_pdf), pixels(shown_pdf, folder), pixels(bare_pdf, folder))
        load = lambda file: np.asarray(Image.open(file).convert("RGB"))  # noqa: E731
        results = {n: audit_page(words, load(a), load(b)) for n, (words, a, b) in enumerate(pairs, 1)}
    return {n: found for n, found in results.items() if found}


def theme_of(palette):
    """The theme colours compose.js writes for this palette."""
    script = ("const {accentRamp}=require('./colors');const c=require('./palettes.json')[process.argv[1]].colors;"
              "console.log(JSON.stringify({accents:accentRamp(c),...c}))")
    done = subprocess.run(["node", "-e", script, palette], cwd=SCRIPTS, capture_output=True, text=True, check=True)
    return json.loads(done.stdout)


def recolour(path, theme):
    slots = {"dk1": "ink", "lt1": "paper", "dk2": "dark", "lt2": "surface", "hlink": "primary", "folHlink": "muted"}
    colours = {slot: theme[role] for slot, role in slots.items()} | {f"accent{i}": c for i, c in enumerate(theme["accents"], 1)}
    order = ["dk1", "lt1", "dk2", "lt2", *(f"accent{i}" for i in range(1, 7)), "hlink", "folHlink"]
    scheme = '<a:clrScheme name="Synapse">' + "".join(f'<a:{n}><a:srgbClr val="{colours[n]}"/></a:{n}>' for n in order) + "</a:clrScheme>"
    with zipfile.ZipFile(path) as source:
        parts = [(info, source.read(info)) for info in source.infolist()]
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as target:
        for info, data in parts:
            if re.fullmatch(r"ppt/theme/theme\d+\.xml", info.filename):
                data = re.sub(r"<a:clrScheme .*?</a:clrScheme>", scheme, data.decode("utf8"), flags=re.S).encode("utf8")
            target.writestr(info, data)


def audit_deck_of(library, target):
    """Every design at its own size and place, one per slide."""
    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(40 / 3), Inches(7.5)
    for design in library.designs:
        tree = deck.slides.add_slide(deck.slide_layouts[6]).shapes._spTree
        for element in library.elements(design):
            tree.append(element)
    deck.save(target)


def filled_library(target, words, min_size, palette, latin="Calibri"):
    """A deck with every design holding the longest text it accepts; returns the design on each slide."""
    from infographic import Area, Library, Measure, fill_all, place, remove

    deck = Presentation()
    deck.slide_width, deck.slide_height = Inches(40 / 3), Inches(7.5)
    library, area = Library(), Area([0.65, 1.7, 12.03, 5.1])
    theme = theme_of(palette)
    tools = Measure(latin, theme["accents"], theme["ink"], theme["paper"], min_size, theme)
    placed, refused, slide = [], [], None
    for design in library.designs:
        roles = set(design["roles"])
        slide = slide or deck.slides.add_slide(deck.slide_layouts[6])
        for count in (14, 11, 9, 7, 5, 3, 1):
            items = [{
                **({"head": words["heads"][i]} if "head" in roles or "text" in roles else {}),
                **({"body": " ".join(words["body"][:count])} if roles & {"body", "text"} else {}),
                **({"value": f"{62 + i}%"} if "value" in roles else {}),
                **({"date": f"Jan {2021 + i}"} if "date" in roles else {}),
            } for i in range(design["items"])]
            elements, factor = place(slide, library, design, area)
            if fill_all(elements, design, items, words["heads"][0], factor, tools) is None:
                placed.append((design["id"], count))
                slide = None
                break
            remove(elements)
        else:
            refused.append(design["id"])
    deck.save(target)
    recolour(target, theme)
    return placed, refused


def audit_library(target, words, min_size, palette):
    placed, refused = filled_library(target, words, min_size, palette)
    found = audit(target)
    return {"placed": {name: count for name, count in placed}, "refused": refused,
            "problems": {placed[n - 1][0]: problems for n, problems in found.items()}}


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("deck", nargs="?")
    parser.add_argument("--library", action="store_true")
    parser.add_argument("--bangla", action="store_true")
    parser.add_argument("--palette", default="harbour")
    parser.add_argument("--min-size", type=float, default=12)
    parser.add_argument("--keep", help="save the filled library deck here")
    parser.add_argument("--json")
    args = parser.parse_args(argv)
    if not args.library and not args.deck:
        parser.error("give a deck, or --library")
    if args.library:
        with tempfile.TemporaryDirectory() as temp:
            result = audit_library(Path(args.keep or f"{temp}/library.pptx"), BANGLA if args.bangla else ENGLISH, args.min_size, args.palette)
        problems = result["problems"]
        print(f"{len(result['placed'])} designs filled, {len(result['refused'])} refused the shortest text, {len(problems)} with problems")
    else:
        problems = result = audit(args.deck)
        print(f"{len(problems)} slide(s) with problems")
    for name, found in problems.items():
        kinds = defaultdict(list)
        for kind, word in found:
            kinds[kind].append(word)
        print(f"  {name}: " + "; ".join(f"{kind} {len(words)} ({', '.join(words[:4])})" for kind, words in kinds.items()))
    if args.json:
        Path(args.json).write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf8")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
