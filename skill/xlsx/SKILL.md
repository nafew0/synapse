---
name: xlsx
description: "Use this skill any time a spreadsheet file is the primary input or output. This means any task where the user wants to: open, read, edit, or fix an existing .xlsx, .xlsm, .xltx, .csv, or .tsv file (e.g., adding columns, computing formulas, formatting, charting, cleaning messy data); create a new spreadsheet from scratch or from other data sources; or convert between tabular file formats. Trigger especially when the user references a spreadsheet file by name or path — even casually (like \"the xlsx in my downloads\") — and wants something done to it or produced from it. Also trigger for cleaning or restructuring messy tabular data files (malformed rows, misplaced headers, junk data) into proper spreadsheets. The deliverable must be a spreadsheet file. Do NOT trigger when the primary deliverable is a Word document, HTML report, standalone Python script, database pipeline, or Google Sheets API integration, even if tabular data is involved."
user-invocable: false
license: Proprietary. LICENSE.txt has complete terms
---

# XLSX creation, editing, and analysis

| Task | Approach |
|---|---|
| **Create** or **edit** with formulas/formatting | `openpyxl` — see gotchas below |
| **Bulk data** in or out | `pandas` (`read_excel`, `to_excel`) — never `to_excel` to write back a workbook the user gave you: it discards every font, fill, width, merge and chart. Load it with openpyxl and write only the cells that change |
| **Quick look** at a sheet | `markitdown file.xlsx` — `## SheetName` per sheet; reads `.xlsm` too. No cell coordinates, so don't plan edits from it |
| **Read** a model (formulas *and* values) | two `load_workbook` passes — see gotchas |

> `openpyxl`, `pandas`, and `markitdown` are preinstalled — do not run `pip install` first; write the script and import directly. Only if an import fails (or the `markitdown` command is missing): `pip install` the missing package.

> Script paths below are relative to this skill's directory.

## Requirements for every output

- **Professional font** (Arial, Times New Roman) throughout, unless the user says otherwise.
- **Zero formula errors.** Never ship while `check.py` reports a failure. If you think an error predates you, prove it: load the *original* with `data_only=True` and look at that cell. An error you introduced looks exactly like one you inherited.
- **Use formulas, never hardcoded results.** Write `sheet['B10'] = '=SUM(B2:B9)'`, not the Python-computed total. The sheet must recalculate when its inputs change.
- **Follow the user's spec literally.** Exact tab names, exact column headers, and the formula they spelled out. A redesign that computes something else fails, however elegant.
- **Document every assumption and hardcoded number** where the reader will see it — a cell comment, or an adjacent cell at a table's end. Cite a real source when one exists (`Source: Company 10-K, FY2024, Page 45, Revenue Note, [SEC EDGAR URL]`); when the number came from the user, say so plainly.
- **A workbook *you create* for someone to fill in** needs a short legend naming which cells to edit, and one example row of realistic values showing the expected format. Never add such a row to a file you were asked to edit.
- **Editing an existing file: match its conventions exactly.** They override every guideline here. Find its designated input cells first — a distinct font color, fill, or shading marks them — write only there, and leave every existing formula untouched. Follow **Editing a user's workbook** below, and never deliver an edit that has not passed the structure preservation gate.
- **Spend few tool calls.** Every call uses part of a fixed step budget for the whole request; a run that keeps iterating stops with an error and the user receives no file. Write the whole workbook in one script, then run `scripts/check.py` (below), fix every reported problem in one edit, and re-check once. Do not load this skill again after the conversation is summarized.
- **A tab modeled on the user's sheet is an edit, not a new workbook.** "Make a similar one", "same format as", or "fill a new tab like this one" means copying their sheet, and its fonts, colors and layout override the font, color and number rules here. Follow **Adding a tab modeled on an existing sheet** below. When the user says "new file or edit, whichever is easier", adding the tab is always the answer.

## Check in one call

Edit and check in one call, chained with `&&`:

```bash
cd /mnt/data && python3 /mnt/data/skills/xlsx/scripts/cells.py original.xlsx original-edited.xlsx \
  --set 'Sheet!D11==C11/B11-1' --style 'Sheet!D11=Sheet!D10' && \
python3 /mnt/data/skills/xlsx/scripts/check.py original-edited.xlsx --original original.xlsx \
  --allow 'Sheet!D11' --formula 'Sheet!D11'
```

**Never work out an expected result in your head for `--expect`.** Use `--expect` only for a figure the user gave you, or one you computed with Python in the same call. `--formula` proves the cell holds a formula, and the report prints its value: read that, then quote it to the user. When you write a new formula beside others, copy the neighbour's formatting with `--style`; `outline.py` shows each cell's number format.

One call does everything, in this order:

1. **Python checks, in a fraction of a second.** They read the formulas (a `--formula` cell that holds no formula, a missing sheet, text used as a number, a formula that includes itself, a function that cannot be calculated here, a simple total that differs from `--expect`) and, with `--original`, run the structure preservation gate with your `--allow` and `--new-sheet` flags. If something is wrong the check stops here and LibreOffice is not started.
2. **LibreOffice, started once.** It computes every formula, only the computed values are written into your file, and the first printed pages are drawn into one image.
3. **When only wording changed since the last run,** the saved results are put back and LibreOffice is not started. Add `--render` if you need to see the page again.
4. **When the workbook has no formulas, charts or pictures,** LibreOffice is not started either. Python measures instead whether every value fits its cell, and lists any that print as `####` or are cut off: widen the column or wrap the text in a sheet you made, then check again.

Exit 0 means every gate passed; 2 lists what failed. Read the report, then read the render image once if one was drawn. Lines under `look at` are not failures: check that each is what you meant. Fix every failure in one round, rerun the same line, and never deliver on exit 2. The sections below explain each gate; **do not run `recalc.py`, `verify_calculations.py` or `verify_structure.py` as well**, because each extra run starts LibreOffice again or repeats a check already done.

For a workbook you create, chain the build script and the check the same way, and let the script say where the total is instead of counting rows yourself:

```bash
cd /mnt/data && python3 qa/build.py && \
python3 /mnt/data/skills/xlsx/scripts/check.py output.xlsx --formula "$(cat qa/total.txt)"
```

Here `build.py` ends with `Path("qa/total.txt").write_text(f"{ws.title}!E{total_row}")`. In notes and labels, name things by their heading ("the Total row"), never by a typed row number or column letter: it goes wrong as soon as a row is added.

**When the check has passed, write the final reply and call no more tools.** The file is delivered by itself. A command that only confirms or announces something, such as `echo done` or `ls`, makes the user wait and changes nothing. Never write the reply and a tool call together: you would have to write the reply twice.

Special cases live in reference files, read only when the task needs them: `references/charts.md` before adding or changing a chart, `references/finance.md` for a financial model or a statement built from a source document.

## A table copied from a picture, scan or PDF

A printed table often gives one record several lines: one serial and one university over two
rows, one for each person. Keep that shape. Splitting it into independent rows, each repeating
or missing the shared value, is not what the paper shows.

- **A cell that spans rows on the paper becomes one merged range.** Write its value once, in the
  record's first row, then merge it down over the record's rows: `ws.merge_cells(start_row=r,
  start_column=c, end_row=r + n - 1, end_column=c)`. Do the same for a header that spans
  columns. Never repeat the value in each row, and never leave the rows below it empty and
  unmerged.
- **Give a merged cell `Alignment(vertical="center", wrap_text=True)`** and put a thin border on
  every cell of the range, so the record reads as one block.
- **Read spans from the reader's HTML when there is one.** In `text_as_html`, `rowspan="2"` and
  `colspan="2"` are the spans; in a photo, a cell with no line under it runs on into the next
  row.
- **Count the records before you deliver.** The number of merged serial ranges must match the
  serials on the paper, and every record must cover as many rows as it does there.
- **Split a record into plain rows only when the user asks** for one row per person, for
  example to sort or filter. Then repeat the shared value in every row, never leave it blank.

## Marked edits

When the request begins "The user marked these parts of", the user pointed at cells in the
preview and wrote a request for each mark. The sheet and the cell addresses are already given.

1. **Change only the marked cells.** When a request cannot be met inside its mark (a total that
   lives in another cell, say), do what the mark allows, leave the rest alone, and say in your
   reply what else would need to change.
2. **Do not outline the workbook first.** Read cells only when a request depends on what they
   hold, and then only that sheet: `outline.py file.xlsx --sheet NAME`.
3. **Edit a working copy, check it against the file as it was, then put it in place under the
   same name**, in one call:
   ```bash
   cd /mnt/data && mkdir -p qa && \
   python3 /mnt/data/skills/xlsx/scripts/cells.py budget.xlsx qa/budget.xlsx \
     --set 'Sheet1!D11==SUM(D2:D10)' --set 'Sheet1!B4=1200' && \
   python3 /mnt/data/skills/xlsx/scripts/check.py qa/budget.xlsx --original budget.xlsx \
     --allow 'Sheet1!D11' --allow 'Sheet1!B2:B9' --formula 'Sheet1!D11' && \
   mv qa/budget.xlsx budget.xlsx
   ```
4. **`--allow` lists the marked ranges exactly as given, no wider.** If the check reports a
   change outside them, redo the edit from the untouched file. Never widen `--allow` to make the
   check pass.
5. **Several marks: work from the last one back to the first.** Every address is for the file as
   it was when marked, so a change that inserts or removes rows or columns moves what comes
   after it.
6. **Reply with one line per numbered request**: what you changed, or why you could not.

## Editing a user's workbook

A file the user gave you is usually a form they depend on. Change only what they asked for, and
prove nothing else moved.

1. **Never overwrite the original.** Keep the uploaded file untouched as the reference, and save
   your edit under a new name, such as `/mnt/data/<name>_updated.xlsx`.
2. **Write with `scripts/cells.py` by default; it edits the XML and leaves every other part of the
   workbook as Excel saved it.** An openpyxl save rewrites the whole file: even on a plain Excel
   workbook it fixes auto-fitted row heights, stamps a style on every column and drops Excel's
   row-height hints, which shifts the printed page; on richer ones it deletes sparklines, text
   boxes, Excel 2010 data bars and validation, slicers and form controls.
   ```bash
   python3 /mnt/data/skills/xlsx/scripts/cells.py /mnt/data/original.xlsx /mnt/data/<name>_updated.xlsx \
     --set "Budget!A11=Total" --set "Budget!B11==SUM(B5:B10)" --style "Budget!A11:F11=Budget!A10"
   ```
   `--set` takes a number, text, or a formula (value starting with `=`); `--style` copies one
   cell's formatting to a range; `--width "Sheet!E=14"` sets a column width. Read the workbook
   with openpyxl (`load_workbook(path, rich_text=True)`) as much as you like.
   - **Only when the user asked to insert or delete rows or columns, or to add a sheet,** save with
     openpyxl, and first run `python3 /mnt/data/skills/xlsx/scripts/preflight.py <file>`, in the
     same call as the inspection below. If it says `openpyxl: UNSAFE`, tell the user which items
     (sparklines, shapes, and so on) would be lost and ask before going ahead. Always load with
     `rich_text=True`, or a cell with a bold or coloured word loses that formatting.
3. **Inspect it with cell addresses before planning any write:**
   `python3 /mnt/data/skills/xlsx/scripts/outline.py /mnt/data/original.xlsx`. It prints what an
   openpyxl save would damage, then each sheet's merged ranges and every filled cell with its
   address, formula and value. Do not write your own inspection code. `markitdown` shows no
   addresses, so it cannot tell you where to write.
4. **Find every target by its label, never by guessing an address.** Locate the table header
   ("Sl. #", "Description"), the total ("Total Estimated cost") and fields such as "Amount in
   words" or "Remarks" in that output, and write relative to them.
5. **Write only to a merged range's top-left cell, and never unmerge.** A `MergedCell` read-only
   error means the address is wrong — you are writing into a title or a label. Stop and inspect
   again. Unmerging to make the write succeed destroys the form's layout.
6. **Do not insert or delete rows or columns, and do not rebuild the workbook,** unless the user
   asked for exactly that. If the items do not fit the existing rows, ask with
   `ask_user_question` instead of restructuring the form.
7. **Fill the inputs and let the existing formulas compute.** Write quantities and unit costs,
   leave the estimated-cost and total formulas in place, and extend a `SUM` range only when you
   were asked to add rows.
8. **Fit your content to the form; never fit the form to your content.** Column widths, row
   heights, margins, the page header and footer, print titles and fit-to-page are part of the
   form. They decide how it prints on the one page the office signs. Never change them unless
   the user asked. When text or a number is too big for its cell, change the content instead:
   use the template's own wording style, abbreviate ("2nd mtg, 24 Nov 2025"), move detail into
   Remarks, or group rows. If it still cannot fit, ask with `ask_user_question`. The gate reports
   anything that no longer fits as a `fit` issue and any changed print layout as a `layout` issue.
9. **Pass the structure preservation gate before you deliver.**

## Adding a tab modeled on an existing sheet

Never rebuild a form by hand. Retyping its cells, merges, widths and borders cannot reproduce it
and is what leaves the new tab broken. Copy the sheet itself, then fill it like any other edit:

1. **Copy it with `copy_sheet.py`,** never with a fresh `Workbook()` or by hand:
   ```bash
   python /mnt/data/skills/xlsx/scripts/copy_sheet.py /mnt/data/original.xlsx /mnt/data/original_updated.xlsx \
     --template 'Sheet1' --name 'Investigation Committee'
   ```
   Then load `original_updated.xlsx` with openpyxl, fill the new tab, and save it under the same
   name. Plain `copy_worksheet` keeps widths, heights, margins and merges but silently drops the
   page header and footer, print titles, print area, page breaks, freeze panes, zoom, data
   validation and conditional formatting. The script copies all of these and places the tab
   right after its template. Neither can copy images or charts, so when `not_copied` lists any,
   tell the user their logo will be missing from the new tab.
2. **Inspect the copy with addresses and map the source data onto the template's columns.**
   Decide which source figure goes into each column before writing (for example: gross amount,
   VAT, tax deducted at source). Keep each row's formulas (such as `=D8-E8-F8`) and the totals.
3. **Clear every leftover value from the template in the item rows,** including the numbers and
   remarks in rows you do not fill. Clear values only and keep the cells' styles and formulas, so
   empty rows stay part of the printed form.
4. **Rewrite every hardcoded field for the new subject,** in the template's exact style: header
   fields (`: 80,000/=`, `: 20/06/2025`), purpose, the advance or deduction lines, and the
   amount in words, which must match the new total. A field you skip still shows the old
   sheet's figures.
5. **Make the items fit the rows the template has.** If there are more items than rows, group
   them naturally (one row per meeting with the head count as quantity, instead of one row per
   person) and say so, or ask with `ask_user_question`. Never `insert_rows`: it moves values but
   leaves every merged range, formula reference and row height where it was, so the signature
   block and totals end up misaligned.
6. **Run the gate with the new tab declared against its template:**
   `--new-sheet 'Investigation Committee:Sheet1'`, with `--allow` ranges on the new tab only. The
   original sheet gets no `--allow` at all, because it must come back unchanged.

## Mandatory structure preservation gate

For any edit to a file the user provided, a clean recalculation is not completion. After saving
under the new name, give `check.py` the original and the ranges you meant to change:

```bash
python3 /mnt/data/skills/xlsx/scripts/check.py /mnt/data/original_updated.xlsx --original /mnt/data/original.xlsx \
  --allow 'Sheet 2!B12:D14' --allow 'Sheet 2!A19' --allow 'Sheet 2!B20'
```

- `--allow` names exactly the ranges you meant to change: a cell (`A19`), a block (`B12:D14`),
  whole rows (`12:14`) or whole columns (`B:D`). Decide them from the task before you run the
  check, and never widen them to make a failing check pass.
- **Every tab you add must be declared with `--new-sheet`,** or the check fails on the sheet list.
  `--new-sheet 'NEW:TEMPLATE'` declares a tab copied from `TEMPLATE`. It is then compared with
  that template like an edit, so everything outside its `--allow` ranges must still match.
  `--new-sheet 'NEW'` declares a tab with no template (a summary, say), which only has to exist.
  Original sheets must keep their order. New tabs may go anywhere around them.
- It compares sheets, merged ranges, column widths, row heights, hidden rows and columns, the
  print layout (orientation, paper, fit to page, margins, page header and footer, print area and
  titles, page breaks, centering, freeze panes), data validation, conditional formatting, images
  and charts, and the value and formatting of every cell outside the allowed ranges.
- **It also checks that every cell's content fits the sheet's existing widths and heights**
  (`fit` issues): a number that would print as `####`, text cut off by a merged cell or a filled
  neighbour, wrapped text taller than a fixed-height row. A cell that already overflowed in the
  original is not reported. Fix a `fit` issue by changing the content, as in step 8 of
  **Editing a user's workbook**, never by resizing the column or row. It already
  tolerates what LibreOffice rewrites on save: rounded row heights, explicit default alignment,
  color alpha bytes, the automatic color (`indexed 64`) saved as `auto`, and page options the
  original left unset.
- The report says `structure: success`, or `structure: FAILED` with the differences.
- **Do not return or attach the workbook unless it reports `success`.** On failure, start again
  from the untouched original — do not patch the broken output.
- **A `media` issue means part of the design was lost:** images, charts, text boxes, sparklines,
  Excel 2010 conditional formats or validation, rich text or pivot tables. openpyxl drops most of
  these on save. Redo the edit from the untouched original with `scripts/cells.py` (or with
  `rich_text=True` for rich text). If a part is still lost, never deliver silently: tell the user
  what would be lost and ask how to proceed.
- In the final response, say what you changed in the user's terms. Keep the verification counts
  to yourself.

## Mandatory calculation completion gate

For any request involving totals, costs, quantities, subtotals, balances, percentages, or other derived values, saving the workbook is not completion:

1. Put formulas in every requested calculated cell; do not only calculate values in Python.
2. Save the workbook to the final output path.
3. Run `check.py` on it once, with `--formula` for every requested result: `python3 /mnt/data/skills/xlsx/scripts/check.py /mnt/data/output.xlsx --formula 'Sheet!F12'`.
4. After any later change, run the same line again. It decides by itself whether LibreOffice is needed.
5. Do not return or attach the workbook unless it exits 0. A saved file with a blank, stale, or hardcoded total is a failed deliverable.
6. Keep the check results to yourself: the final response gives the values the user asked for, not how many were checked.
7. When the workbook is an edit of a file the user provided, it must also pass the structure
   preservation gate above: add `--original` and `--allow` to the same line.

## Recalculate (mandatory whenever the file contains formulas)

openpyxl writes formulas as strings with **no cached values**. Until you recalculate, every
formula cell reads back as `None` to anything reading cached values — `pandas`,
`load_workbook(data_only=True)`, and most previewers.

`check.py` does this for you. Run `recalc.py` by itself only for a file you will not deliver, or with
`--force` as described below:

```bash
python3 /mnt/data/skills/xlsx/scripts/recalc.py /mnt/data/output.xlsx [timeout_seconds]   # default 30
```

LibreOffice computes every formula on a copy; only the results are written into your file (its design, sparklines and shapes are untouched), and it is marked to recalculate when Excel opens it. You get JSON:
`status` (`success` | `errors_found`), `total_formulas`, `total_errors`, and an
`error_summary` naming up to 100 cells per error type (`locations_truncated` says how many it
withheld — trust `total_errors`, not the length of the list). Fix what it names and run it
again. **JSON with an `error` key instead of a `status` means nothing was recalculated**, and
`errors_found` exits with code 2, so the execution step fails and must be fixed before delivery.

**A green recalc proves your formulas *evaluate*, not that they are *right*.** An off-by-one
range or a reference to the wrong row yields a clean, error-free file with wrong numbers.
Write 2–3 formulas first and check they pull the values you expect, before building out a grid.

**A workbook that links to another file loses those links** if you re-save it with openpyxl and
then recalculate. Such a formula reads `='[1]Returns Analysis'!$B$2` — the `[1]` is an index
into the workbook's external-reference list, naming a *separate file on disk*, not a sheet.
That file is rarely present here, so the cell's cached value is the only thing holding its
data. openpyxl strips that value on save; LibreOffice then has to resolve the reference for
real, fails, writes `#NAME?`, and deletes every link. `recalc.py` refuses to run in that state
— copy those cells' values out of the original before you save over them (`--force` overrides,
and accepts the loss).

## Choosing formulas that survive verification

LibreOffice implements fewer functions than Excel, and one it cannot evaluate becomes a
literal `#NAME?` baked into the file you deliver.

- **Prefer Excel-2007-era functions** — `SUMIFS`, `INDEX`, `MATCH`, `IFERROR`, `SUMPRODUCT` — which need no prefix.
- **Six post-2007 functions work, but only with an `_xlfn.` prefix**, because openpyxl writes your formula into the XML verbatim and Excel stores post-2007 names prefixed (its UI hides the prefix): `_xlfn.TEXTJOIN`, `_xlfn.CONCAT`, `_xlfn.IFS`, `_xlfn.SWITCH`, `_xlfn.MAXIFS`, `_xlfn.MINIFS`. Written bare, each yields `#NAME?`.
- **Never use `XLOOKUP`, `XMATCH`, `SORT`, `FILTER`, `UNIQUE`, or `SEQUENCE`.** The runtime's LibreOffice cannot evaluate them under *any* prefix. Newer builds do evaluate them, but they are spilling array functions and an openpyxl-written file has no spill metadata, so only the top-left cell of the range gets a value — and `recalc.py` reports `total_errors: 0` on the truncated result. Use `INDEX`/`MATCH` for lookups, and sort, filter, and de-duplicate in Python before writing the cells.
- A formula LibreOffice could not parse is written back **lowercased** — a quick tell beside a `#NAME?`.

## openpyxl gotchas

- **Reading a model takes two loads.** `data_only=True` yields cached values with the formulas gone; the default yields formula strings with no values. One pass cannot give you both.
- **`data_only=True` is destructive if you save.** That workbook has no formulas left, so saving replaces every one with a literal — permanently.
- **`data_only=True` on a file openpyxl just wrote returns `None` everywhere** — run `recalc.py` first. (A formula whose result is `""` also reads back as `None`.)
- **`insert_rows` / `delete_rows` only shift cell values.** Merged ranges, formula references (`=SUM(D8:D17)` stays as it was), row heights and data validation stay put, so everything below the insertion point breaks. Avoid them in any user's form.
- **`copy_worksheet` works within one workbook only,** and leaves out the page header and footer, print titles, print area, page breaks, freeze panes, data validation, conditional formatting, images and charts. Use `scripts/copy_sheet.py` instead.
- **`ws.print_title_rows = None` does nothing,** and neither does it for `print_area`. The old value is kept.
- **Merged cells: write the top-left anchor only.** Every other cell in the range is a `MergedCell` whose `.value` is read-only. **Never unmerge to get past that error** — it means the address is wrong.
- **`.xlsm` loses its macros unless you pass `keep_vba=True`** to `load_workbook`.
- **A sheet name containing a space must be quoted** in a cross-sheet reference: `='Assumptions Inputs'!$B$5`. Unquoted, it evaluates to `#VALUE!`.

## Dependencies

`openpyxl`, `pandas`, `markitdown` (pip, preinstalled — install only if an import fails or the command is missing) · LibreOffice (`soffice`, auto-configured for sandboxed environments via `scripts/office/soffice.py`)
