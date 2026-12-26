"""Measure words for compose.js, with the same font metrics check_layout.py judges the deck by.

    python3 measure.py < request.json

The request is {"faces": [{"name": "Calibri", "bold": false, "words": ["Plan", ...]}, ...]}. The
answer, in the same order, is {"faces": [{"line": 1.22, "space": 22.6, "widths": [193.4, ...]}]}:
widths in points at 100 pt, and the font's line height as a multiple of its size.
"""

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_layout import EMU_PER_POINT, LINE_SPACING, resolve_font, text_width_emu  # noqa: E402


def measure(face):
    font = resolve_font(face["name"], face["bold"], False)
    try:
        line = sum(font.getmetrics()) / 100
    except AttributeError:
        line = LINE_SPACING
    width = lambda text: text_width_emu(text, font, 100) / EMU_PER_POINT  # noqa: E731
    return {
        "line": max(LINE_SPACING, line),
        "space": width("a a") - width("aa"),
        "widths": [round(width(word), 2) for word in face["words"]],
    }


def main():
    request = json.load(sys.stdin)
    json.dump({"faces": [measure(face) for face in request["faces"]]}, sys.stdout)


if __name__ == "__main__":
    main()
