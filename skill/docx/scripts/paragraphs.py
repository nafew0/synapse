"""Body paragraphs of a Word document, numbered the way a user's marks number them.

Every `w:p` under `w:body` counts, from 1, in document order: paragraphs in tables and nested
tables too, and empty ones. Text boxes, headers, footers, footnotes and comments do not count.
The server counts with the same rule (packages/api/src/files/marks/word/walk.ts); both are
tested against tests/skill/docx/paragraphs/paragraphs.json.
"""

import re
import unicodedata

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
M = "http://schemas.openxmlformats.org/officeDocument/2006/math"
MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
BODY = "word/document.xml"

REMOVED = re.compile("[\u200b-\u200d\u2060\ufeff\u00ad]")
SPACES = re.compile("[\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+")

# Drawings hold text boxes, and a fallback repeats what its choice already says.
DRAWN = {f"{{{W}}}drawing", f"{{{W}}}pict", f"{{{W}}}object", f"{{{W}}}txbxContent", f"{{{MC}}}Fallback"}
DELETED = {f"{{{W}}}del", f"{{{W}}}moveFrom"}
TEXT = {f"{{{W}}}t", f"{{{M}}}t"}
CHARACTERS = {f"{{{W}}}tab": "\t", f"{{{W}}}br": "\n", f"{{{W}}}cr": "\n", f"{{{W}}}noBreakHyphen": "-"}


def normalize(text):
    """Text as marks compare it: NFC, no zero-width characters, single spaces, trimmed."""
    text = REMOVED.sub("", unicodedata.normalize("NFC", text))
    return SPACES.sub(" ", text).strip(" ")


def is_properties(tag):
    return tag.endswith(("Pr", "PrEx"))


def body_paragraphs(root):
    """The paragraphs of `word/document.xml` in order; number N is at index N - 1."""
    found = []

    def visit(node):
        for child in node:
            if not isinstance(child.tag, str) or child.tag in DRAWN or is_properties(child.tag):
                continue
            if child.tag == f"{{{W}}}p":
                found.append(child)
            else:
                visit(child)

    body = root.find(f"{{{W}}}body")
    if body is not None:
        visit(body)
    return found


def raw_text(paragraph):
    """What the paragraph says, with tracked deletions and field codes left out."""
    pieces = []

    def visit(node):
        for child in node:
            tag = child.tag
            if not isinstance(tag, str) or tag in DRAWN or tag in DELETED or is_properties(tag):
                continue
            if tag in TEXT:
                pieces.append(child.text or "")
            elif tag in CHARACTERS:
                pieces.append(CHARACTERS[tag])
            elif tag == f"{{{W}}}sym":
                pieces.append(symbol(child.get(f"{{{W}}}char")))
            else:
                visit(child)

    visit(paragraph)
    return "".join(pieces)


def symbol(code):
    try:
        return chr(int(code or "", 16))
    except (ValueError, OverflowError):
        return ""


def paragraph_text(paragraph):
    return normalize(raw_text(paragraph))
