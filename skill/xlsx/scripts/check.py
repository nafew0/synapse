"""Check a workbook in one call: Python first, then LibreOffice once.

    python3 check.py <out.xlsx> [--original src.xlsx --allow 'Sheet!B2:D9' ... --new-sheet NAME[:TEMPLATE] ...]
                     [--formula 'Sheet!F12' ... --expect 'Sheet!F12=150000' ...] [--render]

1. Python reads the formulas (formulas.py) and, with --original, compares the structure
   (verify_structure.py). A mistake found here stops the check, so LibreOffice is not started on a
   workbook that has to be fixed anyway.
2. LibreOffice starts once: it computes every formula, the results are written into the file, and
   the first pages are drawn into one image.
   A workbook with no formulas, charts or pictures has nothing to compute or look at, so
   LibreOffice is not started: Python checks that every value fits its cell instead.
3. When only wording changed since the last passing check, the saved results are put back and
   LibreOffice is not started. --render starts it anyway, to draw the page.

The last lines are a short report. Exit 0 when every gate passed, 2 when something needs fixing.
Never deliver on 2.
"""

import argparse
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from openpyxl import load_workbook
from PIL import Image

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
from fit import base_font_size, fit_problems  # noqa: E402
from formulas import formula_text, inspect, shorten  # noqa: E402
from recalc import recalc  # noqa: E402
from reuse import Results, snapshot  # noqa: E402

MAX_PAGES = 4
RECALC_TIMEOUT = 60
DRAWN_PARTS = ("xl/charts/", "xl/media/", "xl/drawings/drawing")
READ_IMAGE = "All checks passed. Read the image once; if it looks right, write your reply without another command."
REPLY_NOW = "All checks passed and the file is ready. Write your reply now, without another command."


def run(*args):
    result = subprocess.run([str(a) for a in args], capture_output=True, text=True)
    return result.returncode, result.stdout.strip(), result.stderr.strip()


def parse_json(text):
    try:
        return json.loads(text[text.index("{"):])
    except (ValueError, json.JSONDecodeError):
        return None


def draw_pages(pdf, out_path):
    """The first pages side by side in one image, so one read shows the printed sheet."""
    if not pdf.exists():
        return None, 0
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["pdftoppm", "-png", "-r", "70", "-l", str(MAX_PAGES), str(pdf), str(Path(work) / "p")], check=True)
        images = [Image.open(page).convert("RGB") for page in sorted(Path(work).glob("p-*.png"))]
        if not images:
            return None, 0
        height = max(image.height for image in images)
        sheet = Image.new("RGB", (sum(image.width for image in images) + 12 * (len(images) - 1), height), "white")
        x = 0
        for image in images:
            sheet.paste(image, (x, 0))
            x += image.width + 12
        sheet.save(out_path, quality=75)
    info = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True).stdout
    total = next((int(line.split()[-1]) for line in info.splitlines() if line.startswith("Pages:")), len(images))
    return out_path, total


def computed_lines(workbook, refs):
    """Each --formula cell's result, so nobody has to work it out by hand."""
    values = load_workbook(workbook, data_only=True)
    lines = []
    for ref in refs:
        sheet, _, cell = ref.rpartition("!")
        lines.append(f"  {ref} = {values[sheet.strip(chr(39))][cell].value!r}")
    return lines


def check_formulas(args, workbook):
    """(passed, lines) from Python alone."""
    original = load_workbook(args.original) if args.original else None
    problems, notes = inspect(workbook, args.formula, args.expect, original)
    lines = ["formulas: FAILED\n  " + "\n  ".join(shorten(problems))] if problems else []
    if notes:
        lines.append("look at (fine if you meant it):\n  " + "\n  ".join(shorten(notes)))
    return not problems, lines


def check_calculations(args):
    if not (args.formula or args.expect):
        return True, []
    flags = [x for f in args.formula for x in ("--formula", f)] + [x for e in args.expect for x in ("--expect", e)]
    _, out, err = run(sys.executable, SCRIPTS / "verify_calculations.py", args.workbook, *flags)
    calc = parse_json(out) or {}
    if calc.get("status") == "success":
        return True, [f"calculations: success, {len(calc.get('checked', []))} checked", *computed_lines(args.workbook, args.formula)]
    return False, [f"calculations: FAILED {'; '.join(calc.get('failures', [])) or (out or err)[-400:]}"]


def check_structure(args):
    if not args.original:
        return True, []
    flags = [x for a in args.allow for x in ("--allow", a)] + [x for n in args.new_sheet for x in ("--new-sheet", n)]
    _, out, err = run(sys.executable, SCRIPTS / "verify_structure.py", args.original, args.workbook, *flags)
    structure = parse_json(out) or {}
    if structure.get("status") == "success":
        return True, [
            f"structure: success, {structure.get('cells_checked_outside_allowed', 0)} untouched cell(s) and "
            f"{structure.get('merged_ranges_checked', 0)} merged range(s) verified"
        ]
    issues = structure.get("issues") or []
    details = [f"{issue.get('kind')}: {issue.get('detail')}" for issue in issues[:12]]
    return False, ["structure: FAILED\n  " + ("\n  ".join(details) or structure.get("error") or (out or err)[-600:])]


def needs_libreoffice(path, workbook):
    """Whether there is a formula to compute, or a chart or picture only a drawn page can show."""
    with zipfile.ZipFile(path) as archive:
        if any(name.startswith(DRAWN_PARTS) for name in archive.namelist()):
            return True
    return any(cell.data_type == "f" or formula_text(cell.value)
               for ws in workbook.worksheets for row in ws.iter_rows() for cell in row)


def fit_notes(workbook):
    """Values that would print as #### or be cut off, measured without drawing the page."""
    size = base_font_size(workbook)
    found = [f"{ws.title}!{cell} {problem}" for ws in workbook.worksheets for cell, problem in fit_problems(ws, ws, size).items()]
    return ["does not fit its cell:\n  " + "\n  ".join(shorten(found))] if found else []


def compute(args, image_path):
    """LibreOffice's one start: (passed, recalc line, render line)."""
    with tempfile.TemporaryDirectory() as work:
        pdf = Path(work) / "pages.pdf"
        result = recalc(str(args.workbook), timeout=RECALC_TIMEOUT, pdf=pdf)
        if result.get("status") != "success":
            return False, f"recalc: FAILED {json.dumps(result, ensure_ascii=False)[:600]}", None
        image, pages = draw_pages(pdf, image_path)
    done = f"recalc: success, {result.get('total_formulas', 0)} formula(s), no errors"
    if not image:
        return True, done, "render: could not render the workbook"
    shown = min(pages, MAX_PAGES)
    return True, done, f"render: {image}  ({pages} printed page(s), first {shown} shown; read this image once)"


def check(args):
    """(passed, report lines)"""
    workbook = load_workbook(args.workbook)
    formulas_ok, report = check_formulas(args, workbook)
    structure_ok, structure = check_structure(args)
    if not (formulas_ok and structure_ok):
        return False, [*report, *([] if structure_ok else structure), "Nothing was recalculated. Fix these, then run this check again."]

    qa = Path("/mnt/data/qa") if Path("/mnt/data").exists() else args.workbook.resolve().parent / "qa"
    qa.mkdir(parents=True, exist_ok=True)
    results = Results(qa, args.workbook.stem)
    if not args.render and not needs_libreoffice(args.workbook, workbook):
        results.forget()
        calculations_ok, lines = check_calculations(args)
        # With --original, the structure gate has already measured what fits.
        notes = [] if args.original else fit_notes(workbook)
        report.extend(["recalc: not needed, the workbook has no formulas", *lines, *structure, *notes])
        report.append("render: not drawn, nothing to compute (add --render to see the page)")
        return calculations_ok, [*report, *([REPLY_NOW] if calculations_ok and not notes else [])]

    now = snapshot(args.workbook, workbook)
    match = None if args.render else results.match(now)

    if match == "same":
        results.restore(args.workbook)
        rendered = "render: not drawn again, only wording changed (add --render to see the page)"
        report.append("recalc: not needed, no number, formula or style changed; saved results put back")
    else:
        computed, line, rendered = compute(args, qa / f"{args.workbook.stem}-pages.jpg")
        report.append(line)
        if not computed:
            results.forget()
            return False, report

    calculations_ok, lines = check_calculations(args)
    report.extend(lines)
    # Again with the results in place: a computed number can be too wide for its column.
    structure_ok, structure = check_structure(args)
    report.extend([*structure, rendered])
    passed = calculations_ok and structure_ok
    if match != "same":
        results.save(now, args.workbook)
    if passed:
        report.append(REPLY_NOW if match == "same" else READ_IMAGE)
    return passed, report


def main(argv):
    parser = argparse.ArgumentParser(description="Check a workbook: Python first, then LibreOffice once.")
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--original", type=Path, help="the user's workbook before the edit")
    parser.add_argument("--allow", action="append", default=[], help="a range you meant to change")
    parser.add_argument("--new-sheet", action="append", default=[], help="a tab you added, NAME or NAME:TEMPLATE")
    parser.add_argument("--formula", action="append", default=[], help="a cell that must hold a formula")
    parser.add_argument("--expect", action="append", default=[], help="Sheet!A1=value the cell must show")
    parser.add_argument("--render", action="store_true", help="draw the page even when nothing has to be computed")
    args = parser.parse_args(argv)
    for path in filter(None, (args.workbook, args.original)):
        if not path.is_file():
            print(f"check: FAILED, there is no file {path}")
            return 2
    passed, report = check(args)
    print("\n".join(report))
    return 0 if passed else 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
