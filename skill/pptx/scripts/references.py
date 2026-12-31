"""Link the citation numbers on a deck's slides to its References slides.

compose.js writes the deck, places its drawings, then runs this file:

    python3 references.py deck.pptx references.json

references.json is {"1": {"slide": 9, "title": "Annual report"}, ...}: the slide each reference is
listed on. Every "[1]" or "[1,2]" in a slide's text, tables and drawings becomes a small raised link to that
slide, and the "[1]" on the References slide links back to the first slide that cites it. One line
is printed for each reference no slide shows; the exit code stays 0, since the deck is still sound.
"""

import copy
import json
import re
import sys
from pathlib import Path

from lxml import etree
from pptx import Presentation
from pptx.opc.constants import RELATIONSHIP_TYPE as RT
from pptx.oxml.ns import qn

MARK = re.compile(r"(\[[0-9\u09E6-\u09EF]{1,3}(?:,[0-9\u09E6-\u09EF]{1,3})*\])")
"""Text at or below this size, in hundredths of a point, keeps its number on the line: raised it would be too small."""
SMALL = 1200
JUMP = "ppaction://hlinksldjump"
AFTER_LINK = {qn("a:hlinkMouseOver"), qn("a:rtl"), qn("a:extLst")}
KEEP_COLOUR = (
    '<a:extLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
    '<a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}">'
    '<ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/>'
    "</a:ext></a:extLst>"
)


def properties_of(run):
    properties = run.find(qn("a:rPr"))
    if properties is None:
        properties = etree.Element(qn("a:rPr"))
        run.insert(0, properties)
    return properties


def lift(run):
    """Set the run as a superscript, unless it is small already."""
    properties = properties_of(run)
    if int(properties.get("sz", SMALL + 1)) > SMALL:
        properties.set("baseline", "30000")


def link(run, slide, target, tooltip):
    """Make the run jump to the target slide, in the colour of the text around it."""
    properties = properties_of(run)
    click = etree.Element(qn("a:hlinkClick"))
    click.set(qn("r:id"), slide.part.relate_to(target.part, RT.SLIDE))
    click.set("action", JUMP)
    click.set("tooltip", tooltip)
    click.append(etree.fromstring(KEEP_COLOUR))
    place = next((i for i, child in enumerate(properties) if child.tag in AFTER_LINK), len(properties))
    properties.insert(place, click)


def numbers_in(mark):
    return [str(int(number)) for number in mark[1:-1].split(",")]


def split(run, references):
    """The run as one run per piece, each citation on its own. Returns [(run, its numbers)]."""
    pieces = []
    for piece in MARK.split(run.findtext(qn("a:t")) or ""):
        numbers = numbers_in(piece) if MARK.fullmatch(piece) else []
        if not all(number in references for number in numbers):
            numbers = []
        if len({references[number]["slide"] for number in numbers}) > 1:
            shown = piece[1:-1].split(",")
            for i, number in enumerate(numbers):
                pieces += [(", ", None)] * bool(i) + [(f"[{shown[i]}]", [number])]
        elif piece and not numbers and pieces and not pieces[-1][1]:
            pieces[-1] = (pieces[-1][0] + piece, [])
        elif piece:
            pieces.append((piece, numbers))
    parent, at = run.getparent(), run.getparent().index(run)
    parts = []
    for i, (piece, numbers) in enumerate(pieces):
        part = copy.deepcopy(run)
        part.find(qn("a:t")).text = piece
        parent.insert(at + i, part)
        parts.append((part, numbers))
    parent.remove(run)
    return parts


def link_all(path, references):
    """Link every citation; returns the numbers no slide shows."""
    deck = Presentation(path)
    slides = list(deck.slides)
    listed = {entry["slide"] for entry in references.values()}
    first = {}
    for index, slide in enumerate(slides, 1):
        for run in list(slide.element.iter(qn("a:r"))):
            linked = run.find(f"{qn('a:rPr')}/{qn('a:hlinkClick')}") is not None
            if linked or not MARK.search(run.findtext(qn("a:t")) or ""):
                continue
            if index in listed:
                mark = MARK.fullmatch(run.findtext(qn("a:t")))
                number = mark and numbers_in(mark.group())[0]
                if number in first:
                    link(run, slide, slides[first[number] - 1], f"Slide {first[number]}")
                continue
            for part, numbers in split(run, references):
                if numbers is None:
                    lift(part)
                if not numbers:
                    continue
                for number in numbers:
                    first.setdefault(number, index)
                lift(part)
                link(part, slide, slides[references[numbers[0]]["slide"] - 1], "\n".join(references[number]["title"] for number in numbers))
    deck.save(path)
    return [number for number in references if number not in first]


def main(argv):
    if len(argv) != 2:
        print("usage: python3 references.py deck.pptx references.json")
        return 1
    for number in link_all(argv[0], json.loads(Path(argv[1]).read_text(encoding="utf8"))):
        print(f"reference [{number}] is listed but its number shows on no slide.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
