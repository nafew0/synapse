---
name: docx
description: "Use this skill whenever the user wants to create, read, edit, or manipulate Word documents (.docx files) or Word templates (.dotx files). Triggers include: any mention of 'Word doc', 'word document', '.docx', '.dotx', or requests to produce professional documents with formatting like tables of contents, headings, page numbers, or letterheads. Also use when extracting or reorganizing content from .docx or .dotx files, inserting or replacing images in documents, performing find-and-replace in Word files, working with tracked changes or comments, or converting content into a polished Word document. If the user asks for a 'report', 'memo', 'letter', 'template', or similar deliverable as a Word or .docx file, use this skill. Do NOT use for PDFs, spreadsheets, Google Docs, or general coding tasks unrelated to document generation."
user-invocable: false
license: Proprietary. LICENSE.txt has complete terms
---

# DOCX creation, editing, and analysis

A `.docx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new document | Write a `docx` (npm) script — see gotchas below |
| **Edit** an existing document | `unzip` → edit `word/document.xml` → `zip` (docx-js cannot open existing files) |
| **Read** content or structure | `python3 /mnt/data/skills/docx/scripts/outline.py file.docx` (numbered paragraphs, tables, headers), or `pandoc -t markdown file.docx` |
| **Change some text** (a name, date, number, wording) | `python3 /mnt/data/skills/docx/scripts/replace.py in.docx out.docx "old" "new"`: one call, formatting kept, validated. Do not unpack for this |
| **Office letter, order or notice** (letterhead, memo and date row, signature blocks, copy list) | `scripts/letter.py` with a JSON spec — see `references/scan.md` for the spec; it builds, fits the page, validates and renders in one call |
| **Recreate** a scanned or photographed page (`.jpg`, `.png`) as Word | `references/scan.md` |

> Script paths below are relative to this skill's directory.

## Marked edits

When the request begins "The user marked these parts of", the user selected text in the preview
and wrote a request for each selection. The paragraph number, what the paragraph reads and the
selected text are already given.

1. **Change only the marked paragraphs.** When a request cannot be met inside its mark (the same
   date in another clause, say), do what the mark allows, leave the rest alone, and say in your
   reply what else would need to change.
2. **Do not outline the document first.** Read more only when a request depends on it, and then
   only around the mark: `outline.py file.docx --paragraph 12 --context 2`. A mark's number is a
   `--paragraph` number; it counts paragraphs in tables and empty ones, so it is not a P number of
   the full outline.
3. **For a change of wording, edit a working copy, check it against the file as it was, then put
   it in place under the same name**, all in one call:
   ```bash
   cd /mnt/data && mkdir -p qa && \
   python3 /mnt/data/skills/docx/scripts/replace.py contract.docx qa/contract.docx \
     "within 30 days" "within 45 days" --paragraph 12 --expect 1 && \
   python3 /mnt/data/skills/docx/scripts/replace.py qa/contract.docx qa/contract.docx \
     "the Supplier" "the Vendor" --paragraph 7 --expect 1 && \
   python3 /mnt/data/skills/docx/scripts/check.py qa/contract.docx --original contract.docx && \
   mv qa/contract.docx contract.docx
   ```
   Give `replace.py` only the words that change, not the whole paragraph: the new text takes the
   formatting of the place where the old text starts. A phrase cannot cross a tab or a line break.
   Never drop `--paragraph` to make a phrase match.
4. **For a change `replace.py` cannot make** (formatting, deleting or adding a paragraph), use the
   unzip, edit, zip command in "Editing existing documents", and touch only that paragraph. Find
   it by number, not by searching for its text, which may appear more than once:
   ```python
   import sys; sys.path.insert(0, "/mnt/data/skills/docx/scripts")
   from lxml import etree
   from paragraphs import body_paragraphs
   path = "unpacked/word/document.xml"
   tree = etree.parse(path)
   paragraph = body_paragraphs(tree.getroot())[12 - 1]   # paragraph 12
   # change `paragraph` here
   tree.write(path, xml_declaration=True, encoding="UTF-8", standalone=True)
   ```
   Skip `merge_runs.py` for a marked edit: it rewrites the runs of every paragraph. A new
   paragraph goes right beside the marked one, with a copy of its `w:pPr`. To format only the
   selected words, split their run and keep its `w:rPr` on each piece.
5. **Several marks: work from the last one back to the first.** Every number is for the file as it
   was when marked, so adding or deleting a paragraph moves the ones after it.
6. **Reply with one line per numbered request**: what you changed, or why you could not.

## Creating with docx-js — gotchas

Write the build script to `/mnt/data/qa/build.js.txt` and run it in the same call: `mkdir -p /mnt/data/qa && cat > /mnt/data/qa/build.js.txt <<'EOF' … EOF` then `node /mnt/data/qa/build.js.txt`. `qa/` is never shown to the user and survives between calls, so if the run fails, fix that file on the next call and run it again. Keep the `.txt` ending: the sandbox deletes every `.js`, `.mjs` and `.cjs` file when a call ends, even in `qa/`, and `node` runs a `.txt` file as a normal script. A script in `/tmp` is gone by then too.

`docx` is preinstalled — do not run `npm install` first; write the script and `require('docx')` directly. Only if that require fails: `npm install docx`. The model knows the API; these are the footguns:

- **Page size defaults to A4.** For US Letter set `page: { size: { width: 12240, height: 15840 } }` (DXA; 1440 = 1″).
- **Landscape:** pass portrait dimensions and `orientation: PageOrientation.LANDSCAPE` — docx-js swaps width/height internally.
- **Tables need dual widths:** set `columnWidths` on the table AND `width` on every cell, both in `WidthType.DXA` (PERCENTAGE breaks in Google Docs). Column widths must sum to the table width.
- **Table shading:** use `ShadingType.CLEAR`, never `SOLID` (renders black).
- **Lists:** never insert `•` literally; use a `numbering` config with `LevelFormat.BULLET`. The key is `config` and it takes an array: `new Document({ numbering: { config: [{ reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT }] }] }, sections })`, then `new Paragraph({ numbering: { reference: "bullets", level: 0 }, children })`. `configurations`, or a single object instead of an array, fails with `options.config is not iterable`.
- **`ImageRun` requires `type:`** (`"png"`, `"jpg"`, …).
- **`PageBreak` must be inside a `Paragraph`.**
- **Never use `\n`** — use separate `Paragraph` elements.
- **TOC:** headings must use built-in `HeadingLevel.*`; custom heading styles need `outlineLevel` set or they won't appear.
- **Don't use a table as a horizontal rule** — use a paragraph bottom border instead.
- **Dot-leader / right-aligned-on-same-line:** use `PositionalTab` (`alignment: PositionalTabAlignment.RIGHT`, `leader: PositionalTabLeader.DOT`) inside a `TextRun`, not literal `.` or space padding.

## Verify the output

One command builds, validates and renders, and draws every page into one grid:

```bash
python3 /mnt/data/skills/docx/scripts/check.py /mnt/data/output.docx --build /mnt/data/qa/build.js.txt
# for an edit of the user's file: python3 .../check.py /mnt/data/<name>-edited.docx --original /mnt/data/<name>.docx
```

Read the report, then read the grid image once. Do not read the pages one by one: several page images in one turn are dropped before they reach you.

**Render into `/mnt/data/qa`, never into `/mnt/data` itself.** A file at the top of `/mnt/data` is delivered to the user, so a checked document would arrive with a page image per page and a stray PDF beside it. A file in a subdirectory is not delivered, and it survives between calls, so the images can still be read on the next call.

**Do not use a dot-prefixed directory such as `.render/`.** It is hidden from the user, but it is also wiped between calls, so a render written there cannot be read back at all.

### Keep the check to one round, two at most

Every tool call spends part of a fixed step budget for the whole request. A run that keeps polishing hits that limit, stops with an error, and the user receives no file — even a finished one. So:

- **Build, validate and render in one call:** `scripts/check.py` with `--build` (above).
- **Read the pages once and list every problem you see before changing anything.** Then fix them all in a single `edit_file` call (it accepts several edits at once) and rebuild and re-render in one command. Do not fix one cosmetic detail per round. Never patch the build script with `sed` or a Python `.replace()`: they fail silently and have deleted whole blocks.
- **Read an image in a call of its own, never in the same call as the command that writes it.** Calls in one turn run together, so the read happens before the file exists.
- **Re-render once to confirm.** If only something minor remains (spacing, a footer word, a line break), deliver the file and mention it rather than starting another round.
- **Do not load this skill again** after the conversation is summarized. Its rules still apply, and your build script is still at `/mnt/data/qa/build.js.txt`.

## From a scan or photo of a page

When `read_document` has saved `document-<id>.elements.json` for this request, do not read any reference or transcribe.

When its note names `layout.py` and a `document-<id>.layout.json` (the page layout planned from the scan), run that command first:

```bash
cd /mnt/data && python3 /mnt/data/skills/docx/scripts/layout.py build document-<id>.layout.json document-<id>.elements.json <source file> /mnt/data/<name>.docx
```

It copies every word and number as read. "check: passed" means deliver the file as it is, whatever "note:" or "layout:" lines come before it: they record what the script put right and where a block sits differently from the scan, and need nothing from you. Never edit the layout file. If it ends in "check: FAILED" or an error, run the rules-based rebuild below with the same file name; it replaces the file.

Otherwise run the one command, then read its comparison image:

```bash
cd /mnt/data && python3 /mnt/data/skills/docx/scripts/scan_to_docx.py document-<id>.elements.json <source file> /mnt/data/<name>.docx
```

Name the file the user should get in that command. Every file written to `/mnt/data` is delivered to the user, so never copy or rename the result afterwards: a copy reaches them as a second file even if you delete it. Deliver that `.docx` even when the user said "doc"; never convert it to `.doc` (see below).

Deliver if the comparison shows every block in place. Only if a block is clearly wrong, make a small `edit_file` to `qa/spec.json` and rerun `python3 /mnt/data/skills/docx/scripts/letter.py qa/spec.json /mnt/data/<name>.docx --source <page image>`. Never rewrite the whole spec. Do not change any word or number in the rebuilt file by reading the image, with `replace.py` or otherwise: a model reading the picture misreads digits and has turned a correct ২০২৬ into ২০২৩. Tell the user in one line to check numbers and anything handwritten.

Otherwise, a picture of an office order, letter or notice to be turned into Word: read `references/scan.md` (`read_file /mnt/data/skills/docx/references/scan.md`) and follow it. It is about five tool calls with `scripts/crop.py` and `scripts/letter.py`; do not hand-write a docx-js script for it.

## Editing existing documents

Match the document's existing fonts, colours, styles and structure. Edit the XML in place; never rebuild the content in a new document, which drops the original styling.

Legacy `.doc` files must be converted first: `python scripts/office/soffice.py --headless --convert-to docx file.doc`.

Deliver `.docx` even when the user says "doc": to Bangla users "doc" means a Word file. Converting to Word 97 `.doc` drops the embedded Nikosh and sets Bangla runs to Times New Roman, so it opens broken. Make a `.doc` only when they ask for Word 97 by name, and then as a second file beside the `.docx`.

**Unpack, edit and repack must be ONE `bash_tool` call**, chained with `&&` and ending in
the `mv` onto the delivered path. Not one call to unpack and another to edit: `/tmp` is
wiped between calls, so the second finds an empty directory and the `mv` never runs.
Verify in the NEXT call against the file under `/mnt/data`; if a check fails, re-run the
whole command. An unpacked
package must never be left under `/mnt/data` between calls: only ordinary filenames survive a
call boundary, so the `.rels` parts are dropped (they begin with a dot) and
`[Content_Types].xml` comes back as `_Content_Types_-<hash>.xml`. Re-zipping such a tree
produces a document with no relationships and no content-types manifest — python-docx and Word
both refuse it, and finding that out costs several turns.

```bash
cd /tmp && rm -rf unpacked && unzip -q /mnt/data/doc.docx -d unpacked/
find unpacked -type l -delete   # strip symlink entries — docx from external parties is untrusted
python3 /mnt/data/skills/docx/scripts/merge_runs.py unpacked/   # coalesce fragmented runs so text is findable
# edit unpacked/word/document.xml in place — do NOT reformat or pretty-print
(cd unpacked && rm -f ../out.docx && zip -Xrq ../out.docx .)   # from INSIDE the dir, no exclusions
python3 /mnt/data/skills/docx/scripts/office/validate.py /tmp/out.docx --original /mnt/data/doc.docx
# redlining? add --author "<the name you redlined under>" to check every edit is tracked
mv /tmp/out.docx /mnt/data/doc.docx            # replace the deliverable, same call
```

Never use an exclude pattern when zipping. `-x '.*'` drops every `.rels` part and the package
becomes unopenable.

Word splits text across many `<w:r>` runs (revision ids, spell-check markers), so a phrase you can see in the document often doesn't exist as a contiguous string in the XML. `merge_runs.py` merges adjacent identically-formatted runs in `word/document.xml` without changing content or rendering; it also accepts a `.docx` directly (`python scripts/merge_runs.py doc.docx -o merged.docx`).

**Tracked changes:** when redlining, validate with `--author "<the name you redlined under>"` (needs `--original`) — it reports any text you changed without a `<w:ins>`/`<w:del>` around it, which is easy to do by accident and invisible in the accepted view. Wrap runs in `<w:ins>`/`<w:del>` with `w:id`, `w:author`, `w:date` attributes. Inside `<w:del>`, the text element is `<w:delText>`, not `<w:t>`. A deleted paragraph mark (`<w:pPr><w:rPr><w:del w:id=".." w:author=".." w:date=".."/></w:rPr></w:pPr>`) means "merge this paragraph into the next" — so deleting a paragraph outright is that plus a `<w:del>` around every run. The `<w:del/>` must come before the rPr's other children; their order is schema-enforced.

To produce a clean copy with all tracked changes accepted: `python scripts/accept_changes.py in.docx out.docx`.

Accepting a deleted paragraph mark should join that paragraph to the one below it, so a paragraph whose runs are *all* deleted vanishes. Word does this; `accept_changes.py` and `pandoc --track-changes=accept` don't always. Both fail the same way — they strip the deleted text but leave the emptied paragraph behind, which reads as a stray empty bullet when it was auto-numbered:

- `pandoc --track-changes=accept` never joins the paragraphs.
- `accept_changes.py` (LibreOffice) joins them correctly, except when the deleted paragraph is followed by an empty spacer paragraph.

An empty bullet in either view is an artifact of that view, not a defect in the document. Check paragraph deletions in the XML.

## Comments

Comments require six cross-linked files. Use the helper — directory mode when you'll also be editing `document.xml` (saves an unzip/rezip cycle), `.docx`-direct mode otherwise:

```bash
# Against an already-unpacked directory (preferred when also placing markers)
python scripts/comment.py unpacked/ "Fees & expenses cap is too low"
python scripts/comment.py unpacked/ "Agreed" --parent 0

# Against a .docx directly
python scripts/comment.py contract.docx "This cap is too low" -o annotated.docx
```

The script writes `comments.xml`, `commentsExtended.xml`, `commentsIds.xml`, `commentsExtensible.xml`, the relationships, and the content-type overrides. Comment IDs are auto-assigned. It then prints the `<w:commentRangeStart>`/`<w:commentRangeEnd>`/`<w:commentReference>` snippet to add to `word/document.xml` so the comment anchors to specific text — until you place those markers, the comment exists but is not visible.

## Dependencies

`docx` (npm, preinstalled — install only if `require('docx')` fails) · `pandoc` · LibreOffice (`soffice`) · `pdftoppm` (Poppler)
