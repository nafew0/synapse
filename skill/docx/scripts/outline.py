"""Show a Word document's structure in one call, numbered so you can refer to it.

    python3 outline.py <file.docx> [--limit 400]
    python3 outline.py <file.docx> --paragraph N [--context K]

Prints body paragraphs with their style, tables with row and column counts and cell text,
headers, footers and the number of pictures. Use it instead of writing inspection code.

--paragraph N prints body paragraph N alone, with K paragraphs on each side. N is the number a
marked edit gives and replace.py --paragraph takes: it counts every paragraph of the body, those
in tables and the empty ones included. The P numbers of the full outline leave tables out, so
they are not the same numbers.
"""

import argparse
import sys
from pathlib import Path

from docx import Document
from docx.table import Table
from docx.text.paragraph import Paragraph

sys.path.insert(0, str(Path(__file__).resolve().parent))
from paragraphs import body_paragraphs, paragraph_text  # noqa: E402


def show_paragraphs(document, number, context):
    body = body_paragraphs(document.element)
    if not 1 <= number <= len(body):
        print(f"no paragraph {number}: the body has {len(body)} paragraphs")
        return 2
    for index in range(max(1, number - context), min(len(body), number + context) + 1):
        element = body[index - 1]
        place = " in a table" if element.getparent().tag.endswith("}tc") else ""
        style = Paragraph(element, document._body).style.name
        print(f"{'>' if index == number else ' '} {index} [{style}]{place} {paragraph_text(element) or '(empty)'}")
    return 0


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("path", type=Path)
    parser.add_argument("--limit", type=int, default=400, help="most lines to print")
    parser.add_argument("--paragraph", type=int, metavar="N",
                        help="print body paragraph N only: a marked edit's number, not a P number")
    parser.add_argument("--context", type=int, default=0, metavar="K", help="with --paragraph: K paragraphs each side")
    args = parser.parse_args(argv)
    document = Document(str(args.path))
    if args.paragraph is not None:
        return show_paragraphs(document, args.paragraph, max(0, args.context))
    lines = []
    para = table = 0
    for block in document.iter_inner_content():
        if isinstance(block, Paragraph):
            para += 1
            if block.text.strip():
                lines.append(f"P{para} [{block.style.name}] {block.text}")
        elif isinstance(block, Table):
            table += 1
            lines.append(f"T{table} table, {len(block.rows)} rows x {len(block.columns)} columns")
            for r, row in enumerate(block.rows, 1):
                cells = [cell.text.strip().replace("\n", " / ") for cell in row.cells]
                lines.append(f"  R{r}: " + " | ".join(cells))
    for number, section in enumerate(document.sections, 1):
        for label, part in (("header", section.header), ("footer", section.footer)):
            text = " / ".join(p.text for p in part.paragraphs if p.text.strip())
            if text:
                lines.append(f"section {number} {label}: {text}")
    section = document.sections[0]
    print(f"{args.path.name}: {para} paragraphs, {table} tables, {len(document.inline_shapes)} inline pictures, "
          f"{len(document.sections)} section(s), page {section.page_width.cm:.1f} x {section.page_height.cm:.1f} cm")
    print("\n".join(lines[: args.limit]))
    if len(lines) > args.limit:
        print(f"... {len(lines) - args.limit} more lines; raise --limit to see them")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
