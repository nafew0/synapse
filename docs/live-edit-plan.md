# Plan: mark a part of a file preview and ask the assistant to change only that part

Status: Excel (phase 1) and Word (phase 3) are built and committed on `feature/mark-and-ask`
(worktree `.claude/worktrees/mark-and-ask`, from `origin/bdren-prod` acf29945c8) and pass the
full suites with no new failures against production (2026-12-24). **Not pushed.** PowerPoint is
dropped; pictures (phase 3b) are built but not yet committed, and not yet run against a real image model. Run in the real app locally;
the only step not yet run for real is the edit inside the code sandbox. The switch `interface.fileMarks` is off by default.

## Where it stands (2026-12-23)

| Piece | Where |
|---|---|
| Mark type, limits, page protocol | `packages/data-provider/src/marks.ts` |
| Server intake (ownership, sheet and range checks), prompt block, marks on the message | `packages/api/src/files/marks/`, `agents/client.ts` (`prependMarks`) |
| Excel page script: selection by click, drag, Shift or arrows, the Comment button beside it, numbered pins, highlights, scroll to pin | `packages/api/src/files/documents/grid/render.ts` |
| Panel: comment box (Add / Send now), waiting list, chips, Apply / Apply all, sent bubble | `client/src/components/Artifacts/Marks/`, `Chat/Input/PendingMarkChips.tsx`, `MessageMarks.tsx` |
| File versions: keep before overwrite, list, restore, old-version preview | `packages/api/src/files/versions/`, `api/server/services/Files/versions.js` |
| Check of what an edit changed, with a result per comment | `packages/api/src/files/marks/scope/`, `marks/check.ts` |
| After-edit results, "Also changed", Undo, Show changes, version menu | `Marks/{Results,Outside,Undo}.tsx`, `client/src/components/Artifacts/Versions/`, `hooks/Artifacts/useFileVersions.ts` |
| Old stored previews render again so they can be marked | `packages/api/src/files/documents/refresh.ts` (`PREVIEW_FORMAT`) |
| "Marked edits" for the assistant | `skill/xlsx/SKILL.md`, `config/phase-one-office-agents.yaml` (agents not synced) |

Decisions taken while building:
- There is no Mark button any more (changed after the first run below, at the user's request). The
  app sends `mode { on, labels }` by itself whenever a comment can be made; the page then shows a
  Comment button beside a settled selection. That button, or Enter, sends `selection` with
  `commit: true`, which opens the comment box. `draft { mark }` tells the page which part has its
  box open. Older mentions of the Mark button below describe the first design.
- Several saves of a file in one run count as one version, so Undo goes back to before the edit.
- Versions are kept only when `interface.fileMarks` is on.
- The agent's view-only response gained `can_run_code` (a yes/no), because ordinary users are not
  sent the agent's tool list and the Mark button needs to know.
- The page sends only the place; the app adds the file id. Checked marks are on `req.fileMarks`,
  never `req.body.marks`.
- A second file cannot be marked while comments for another file are waiting.
- Mid-run (steer and queued) messages never carry marks.

### Test run on `Imtiaz-VM` (2026-12-23)

Feature copy and an `origin/bdren-prod` baseline, each in a Node 24.16.0 container limited to
5 CPUs and 10 GB, in `~/mark-and-ask-tests` (still there, 5.3 GB; containers removed).

| Check | Feature | Baseline | New from this work |
|---|---|---|---|
| Type-check data-provider / data-schemas / packages/api / client | 1 / 0 / 10 / 6 errors | same | none |
| data-provider suite | passed | passed | none |
| data-schemas suite | 2 files failed | 4 files failed | none (feature's are among the baseline's) |
| packages/api suite | 10,750 passed, 73 failed | 10,652 passed, 36 failed | none: the 37 feature-only failures were `bdren/move.spec.ts` (database did not start under load) and one timing test in `subagentThreads.spec.ts`; run alone, `move.spec.ts` fails the same 9 as the baseline and the other passes |
| api suite | 4,225 passed, 29 failed | 4,089 passed, 43 failed | none proven: three suites that ran out of memory pass alone (35 tests); `server/index.spec.js` timed out in the full run and, run alone, fails the same way on **both** copies (its in-memory database refuses the connection), though it passed in the baseline's full run |
| client suite | 5,555 passed, 3 failed | 5,463 passed, 3 failed | none |
| ESLint on the 157 changed files | clean | | |

### Run in the real app (local, 2026-12-23)

Built once in the worktree and run on port 3081 against a throwaway database with
`interface.fileMarks: true`, the Office Assistant synced into it, and a seeded `budget.xlsx`
shown as a delivered file. The code sandbox was blocked on purpose.

| Step | Result |
|---|---|
| Server starts with this work | yes |
| Mark button appears in the real Sandpack preview | yes: the page's `ready` message reaches the app across origins |
| Click a cell, comment box opens with the address and takes focus | yes (`Budget!B2`, `Budget!A7`) |
| Numbered pins on the preview, waiting list, Apply all, kept across reload (local storage) | yes |
| Send with no typed text | yes: saved with both checked marks (label, file name) |
| Office Assistant reads the marks | yes: loaded the xlsx skill "to follow its Marked edits section", worked from A7 back to B2, and ran the `cells.py budget.xlsx qa/budget.xlsx --set …` command from the skill; the blocked sandbox then failed it, and the reply said so plainly |
| Delivery of the edited file | run through the real `processCodeOutput` with the bytes the real `cells.py` produced locally (two marked cells plus `C3` changed on purpose), served from a local stand-in for the sandbox download: version 2 kept, both comments `done`, `C3` reported as changed outside the marks |
| Panel after the edit | numbered highlights on B2 and A7, an unnumbered one on C3, "Also changed: Value changed, Budget!C3", a result per comment, Show changes on, the warning on the file card |
| Version menu and old-version view | "Version 2 · Current" and "Version 1"; version 1 opens read-only with Restore and Back to current |
| Undo | "Putting this version back…" then "Version 1 was put back"; the stored file holds 120000 again, versions 1 and 2 are kept, current is version 3 restored from 1 |

Checked on a narrow window (marking) and a wide one (results), in dark mode. Screenshots:
`logs/marks-01-pins.png` to `marks-04-undone.png` in the worktree.

### Second run: select, then Comment (local, 2026-12-23)

Same setup, after the Mark button was replaced.

| Step | Result |
|---|---|
| Header | no Mark button; hint "Select cells in the preview, then choose Comment…" |
| Drag from B2 to C3 in the real preview | range selected; a Comment button appears just past its bottom-right corner; nothing opens in the app |
| Click Comment | comment box "Change for Budget!B2:C3" with focus in it; Add and Send now stay disabled until text is typed |
| Enter | comment added: range outlined with pin 1, "Changes (1)", Apply, chip in the message box |
| Click A7, Comment, type, **Send now** | one message with both comments (`Budget!B2:C3`, `Budget!A7`); pins, list and chips clear |
| Office Assistant | loaded the xlsx skill for "Marked edits" and read only the Budget sheet (`outline.py --sheet Budget`) because the first comment depends on the cells' values; the blocked sandbox then failed it |

Screenshots: `logs/marks-05-drag.png`, `logs/marks-06-comment-box.png`. Seen but not changed:
the Comment button sits over part of the next cell down and to the right.

### Word (phase 3), built 2026-12-23

Same select-then-Comment flow for `.docx`, on the in-browser Word preview.

| Piece | Where |
|---|---|
| Paragraph numbering and text (every `w:p` under `w:body` in document order, tables included; text boxes, headers, footers and notes excluded) | `packages/api/src/files/marks/word/walk.ts`, `skill/docx/scripts/paragraphs.py`; shared fixtures in `tests/skill/docx/paragraphs/` |
| Intake: the paragraph is found by its text and occurrence, with a "contains" fallback for a paragraph the preview split at a page break | `packages/api/src/files/marks/word/text.ts`, `intake.ts` |
| Word change check: paragraphs aligned by text, wording and formatting compared by meaning, added and removed parts, headers, styles, pictures | `packages/api/src/files/marks/word/` |
| Preview: one shared page core for Excel and Word; text selection, Comment button, pins over the selected words, highlights on changed paragraphs | `packages/api/src/files/documents/marks/channel.ts`, `marks/text.ts`, `html.ts` |
| Panel wording for text marks, refusal messages, new change kinds | `client/src/components/Artifacts/Marks/`, `client/src/utils/marks.ts` |
| Assistant tools: `replace.py --paragraph N`, `outline.py --paragraph N --context K`, "Marked edits" in the Word skill | `skill/docx/` |

Local run in the real app (seeded `notice.docx`, sandbox blocked): double-click a word shows
Comment; comment added with a pin over the word; a second comment on the second of two
identical paragraphs; Send now sent both, resolved to paragraphs 2 and 5; the Office Assistant
ran `replace.py … --paragraph 5 --expect 1` then `--paragraph 2`, the check and the move, as the
skill says. Delivery through the real `processCodeOutput` with bytes from the real `replace.py`
(plus one planted change in the last paragraph): version 2, both comments `done`, the planted
change listed as "Wording changed" outside the marks; changed paragraphs highlighted and
numbered; Undo put version 1 back. Screenshots `logs/marks-07` to `marks-09`.

Limits: a selection must sit inside one body paragraph; the same words twice in one paragraph
cannot be told apart (no offset in the mark); the LibreOffice (picture) Word preview cannot be
commented on; paragraphs docx-preview does not draw (simple fields, tracked moves) are refused;
`replace.py`'s validator needs Python 3.10 or later (fine in the sandbox, not on this Mac).

### Test run on `Imtiaz-VM` after the Word work (2026-12-24)

Feature copy at `fc3fcc8224` plus two test fixes, against the earlier `origin/bdren-prod`
baseline results. One container, 8 CPUs, 16 GB.

| Check | Feature | Baseline | New from this work |
|---|---|---|---|
| Type-check data-provider / data-schemas / packages/api / client | 1 / 0 / 10 / 6 errors | same | none, after replacing `Array.prototype.at` in `grid/mark.spec.ts` |
| ESLint on the 178 changed files | clean | | |
| data-provider suite | 1,703 passed, 0 failed | 1,637 passed | none |
| data-schemas suite | 126 failed | 150 failed | none: `conversation.spec.ts` (125) failed on the test database's download lock; alone it passes 125 of 125 |
| packages/api suite | 10,877 passed, 36 failed | 10,652 passed, 36 failed | none |
| api suite | 4,233 passed, 36 failed | 4,089 passed, 43 failed | one real: `routes/files/files.test.js` expected preview format 1 after the format went to 3; fixed to use the constant. The other feature-only failures (banner, grants, institutionUsage, four suites whose worker crashed) pass alone: 8 files, 76 tests |
| client suite | 5,577 passed, 3 failed | 5,463 passed, 3 failed | none |

Still not verified:
- A marked edit executed by the real code sandbox, and with it the live second attachment event
  during a run and the recalculation step of `check.py`. The only sandbox configured is the
  production one (`interpreter.bdren.ai`); it was not used.
- Light mode; a phone-width view of the results panel; a failed send (400) in the browser.
- `api/server/index.spec.js` on the feature copy in a quiet run (see above).
- S3 storage for versions; a tool-approval pause and resume with marks.

Next steps: one real marked edit through a sandbox; then commit; then phase 2 (PowerPoint).

### Pictures (phase 3b), built 2026-12-24

| Piece | Where |
|---|---|
| Area marks on a picture: checks, pixel size, labels `Area 1…` | `packages/api/src/files/marks/image/intake.ts`, `marks/intake.ts` |
| Who may send them: `interface.fileMarks` and the spec's `imageMarks` | `marks/handler.ts`, `models.ts` (`imageMarks`), `librechat.yaml` (Image Generation spec) |
| The guide copy with numbered boxes drawn outside the areas | `marks/image/guide.ts` |
| The two pictures added to the turn; the picture's own shape replaces the pinned 16:9 | `marks/image/turn.ts` (`addMarkedPicture`), `marks/image/shape.ts`, `agents/initialize.ts` |
| Paste of the marked areas onto the original, re-framing check, result per comment | `marks/image/paste.ts`, thresholds in `marks/image/limits.ts` |
| Saving the edit as a new picture with `currentVersion` and `metadata.sourceFileId` | `turn.ts` (`editMarkedPicture`), `api/server/controllers/agents/callbacks.js`, `saveBase64Image` (`keepSize`, `fields`) |
| Box drawing, Comment button, comment box, waiting list, results in the image dialog | `client/src/components/Chat/Messages/Content/ImageMarks/`, `hooks/Artifacts/{useDrawArea,useImageMarks}.ts`, `DialogImage.tsx` |
| Outcome line under the picture in the chat | `ImageMarks/Outcome.tsx` |

How it behaves:
- At normal zoom a drag on the picture draws a box; zoomed in, a drag pans and Shift+drag
  draws. "Comment on the whole picture" in the top bar works without a mouse and on touch.
  Touch drawing is not built.
- Generated pictures and pictures uploaded in a user message can be marked (png, jpeg, webp).
- A picture is "in the conversation" when one of the user's messages there has it in `files`
  or `attachments`; generated pictures are stored without a `conversationId`.
- Marks the current model cannot act on stay waiting and are not sent (`canSendMarks`).

Local run in the real app, against a stand-in image model (a small local server that answers
like an image model: it repaints the boxes it is told about, re-encodes the picture with small
losses, and re-frames on request). The real model could not be used: the OpenRouter key on the
Mac has under $1 of credit, which image output needs.
- Two boxes sent in one message; the model received the picture, the guide and the text;
  result "1 of 2 changes made"; outside the boxes 0 of 739,986 pixels differ from the original.
- Results survive a reload.
- A re-framed reply was first pasted with visible seams: the mean-difference test misses a
  picture of flat colours. Added a second test, the share of outside pixels that differ by 24
  grey levels or more (limit 2%). The same case then came back whole with "The model changed
  other parts of the picture too, so the whole picture is new."
- An uploaded 3:4 portrait: the request carried `aspect_ratio: 3:4` instead of the pinned 16:9;
  the 864 by 1184 reply was pasted onto the 768 by 1024 original with 0 pixels changed outside.
- The dependency patch that reads a returned picture (`patches/@librechat+agents++@langchain+openai`)
  was not applied in this worktree's `node_modules`; `npx patch-package` fixed that. Without it
  no generated picture shows at all.

Not verified for pictures: any real image model (framing, whether it copies the guide boxes
into its reply, several boxes in one call, the thresholds in `limits.ts`); Grok's accepted
shapes; phone width; light mode has no effect (the dialog is always dark).

## Goal

1. The user opens a Word, Excel, PowerPoint or PDF file in the preview panel and **marks** a
   part of it: a cell range, a piece of text, a shape on a slide, an area of a page.
2. A comment box opens beside the mark and the user types the change for that part. The mark
   stays on the preview as a numbered pin.
3. The user sends **one mark or many**. One comment goes as a single edit; several go together
   as a batch. Either way it is one message and one run.
4. The Office Assistant changes **only the marked parts** and delivers one new file under the
   same name.
5. The server checks what actually changed and reports it per comment. Anything changed outside
   the marks is shown to the user, with one click to undo.
6. The preview opens the new version with every changed part highlighted and numbered to match
   the comments. Older versions stay available.

This is the pattern Genspark ("Mark and Edit"), Gamma (Agent mode) and ChatGPT ("Ask for
changes") use. The user does not type or format inside the preview; that is a later, separate
step (see "Not in this plan").

## What the code does today

| Area | Today | Where |
|---|---|---|
| Preview source | Only files the sandbox produces get a panel preview. The server renders HTML in the background and stores it in `File.text` with `textFormat: 'html'`. | `finalizePreview`, `api/server/services/Files/Code/process.js:146`; `bufferToOfficeHtml`, `packages/api/src/files/documents/html.ts:1743` |
| Preview display | The HTML is handed unchanged to a Sandpack `static` iframe on another origin. Scripts run in it. | `client/src/hooks/Artifacts/useArtifactProps.ts:55`; `client/src/utils/artifacts.ts:176` |
| Preview to app messages | None. No page posts anything out and the app listens for nothing. | whole of `client/src/components/Artifacts/` |
| Excel page | Own grid with click, shift-click and arrow-key selection. It already works out the cell address for its name box, but keeps it inside the page. | `packages/api/src/files/documents/grid/render.ts:101-136` |
| Word page | docx-preview from a CDN: one `<p>` per paragraph, no ids. mammoth fallback has no script. | `html.ts:701-728`, `:591-611` |
| PowerPoint page | Three renderers: LibreOffice to PDF to one bare `<canvas>` per slide (only if `soffice` is on the API host), pptx-preview from a CDN, or a plain slide list. None carries shape ids. | `html.ts:1548-1577`; `libreoffice.ts:470-486` |
| PDF | No panel preview at all. Uploaded PDFs open in a modal with the browser's viewer. | `html.ts:1666`; `FilePreviewDialog.tsx:311` |
| Uploaded Office files | No preview: "Preview unavailable". Their `File.text` holds extracted plain text for the model. | `FilePreviewDialog.tsx:31-84`; `api/server/services/Files/process.js:986` |
| Marking chat text | Built: select text in a reply, "Add to chat", chips in the message box, saved on the message as `quotes: string[]`, put in front of the prompt. | `QuoteButton.tsx`, `PendingQuoteChips.tsx`, `packages/api/src/utils/quotes.ts`, `prependQuotes` in `packages/api/src/agents/client.ts:147` |
| Follow-up edits | The earlier file is copied back into the sandbox by filename on the next turn. The model never sees a `file_id`, and generated files are not listed for it. | `primeFiles`, `process.js:921-1195`, `:841-859` |
| Edit tools | Excel edits by address (`cells.py --set 'Sheet!D11=…'`). Word and PowerPoint `replace.py` match a phrase across the whole file with no slide or paragraph filter. PDF has no edit-text workflow. | `skill/xlsx/scripts/cells.py`; `skill/pptx/scripts/replace.py:103-106` |
| Scope check | Excel only: `check.py --original src --allow 'Sheet!B2:D9'` fails when anything outside the allowed ranges changed. It runs when the model chooses to run it. | `skill/xlsx/scripts/check.py:77`, `verify_structure.py` |
| Versions | Delivering under the same name overwrites the same record and bytes; the old file is gone. The panel's "Version N" list is every file in the conversation, not versions of one file. | `claimCodeFile`, `packages/data-schemas/src/methods/file.ts:340`; `useArtifacts.ts:148-159` |
| File names for edits | The instructions disagree: same name, `-edited`, `_updated`. | `config/phase-one-office-agents.yaml:128-130`, `:209-211`; `skill/xlsx/SKILL.md:38`, `:56` |

KB lessons this plan follows:

- **Map preview positions back by text, not DOM index** (`kb/decisions/format-fields-added-by-admin.md`).
- **A check that re-saves the file is an edit** (`kb/issues/xlsx-edits-lose-design.md`): the scope
  check reads both files and writes nothing.
- **A defect seen only in our preview is a preview bug** (`kb/issues/pptx-chart-title-preview-and-font-pin-repair.md`):
  marks point at the real file's parts, never at what the preview drew.

## Design

### 1. The mark

One shared type in `packages/data-provider/src/marks.ts`, used by the client, the request and
the message record:

```ts
type FileMark =
  | { kind: 'cells'; file_id: string; sheet: string; range: string }
  | { kind: 'text'; file_id: string; quote: string; paragraph: string; occurrence: number }
  | { kind: 'shape'; file_id: string; slide: number; shapeIds: number[] }
  | { kind: 'area'; file_id: string; page: number; rect: [number, number, number, number] };
```

Every mark also has an optional `note: string`, the user's comment for that part.

- `cells`: Excel. `range` is `B2` or `B2:D9`.
- `text`: Word. `quote` is the selected text, `paragraph` is the whole paragraph's text, and
  `occurrence` says which one when several paragraphs have the same text.
- `shape`: PowerPoint. `slide` is the position in the deck (1-based), not the XML file number.
- `area`: PDF, and a dragged box on a slide. `rect` is left, top, width, height as fractions of
  the page.

Limits: 20 marks per message, one file per message, 1,500 characters per `quote` and
`paragraph` (the quotes limit), 500 characters per `note`. The limit of 20 is a starting point;
the batch tests in "Testing" settle it.

After the server checks a mark it adds a `label` (for example `Slide 3 · Title 1`, `Sheet1!B2:D9`)
and the real part it points at (slide part name, paragraph number in `word/document.xml`).

### 2. Marking in the preview

The server adds one small script to each preview page it builds. All four scripted pages
already allow inline scripts in their CSP, so the CSP does not change.

Messages between the page and the app, all with `source: 'lc-mark'` and a version number:

| Direction | Message | Meaning |
|---|---|---|
| page to app | `ready { kinds }` | this page can be marked; the app shows the Mark button only after this |
| page to app | `selection { mark }` / `cleared` | what is selected right now |
| app to page | `mode { on }` | turn marking on or off |
| app to page | `pins { items }` | draw the numbered outline of each mark waiting to be sent |
| app to page | `highlight { items }` | draw the numbered outline of each part this version changed |

The app listens with one `message` listener in a new `useMarkChannel` hook. It accepts a
message only when `event.source` is the preview iframe's own window and the body passes the
`FileMark` schema. All visible text (button, bar, chips) lives in the app and uses
`useLocalize()`; the page shows only outlines.

Per format:

- **Excel.** The grid already tracks `active` and `anchor`. Post sheet name plus range on
  mouse-up and key-up. The sheet name comes from the tab label; hidden sheets and columns are
  already accounted for by `data-cols` and the row header.
- **Word.** On `selectionchange`, find the paragraph element holding the selection and post the
  selected text, the paragraph's text and its occurrence. Selections across more than one
  paragraph, or in a header or footer, are refused in v1 with a short message.
- **PowerPoint.** At render time the server reads each slide's shapes (id, name, type, box) and
  embeds them in the page as a small JSON **mark map**. The script lays invisible boxes over
  each slide by fraction of the slide size, so it works the same on the PDF canvas and on
  pptx-preview. Hover outlines a shape, click selects it, shift-click adds another. Dragging on
  empty space makes an `area` mark.
- **PDF.** Drag a box on a page: an `area` mark. See phase 5.

Pages with no script (mammoth-only Word, slide list, CSV) never send `ready`, so they show no
Mark button.

**Notes and pins.** When something is selected, a comment box opens in the panel beside the
preview with the mark's label. The user types the change and saves it. The app then:

- keeps the mark outlined on the preview with its number (a pin), by sending the page the full
  pin list after every change;
- lists it in a **Changes** list in the panel, where each comment can be edited or removed, and
  clicking one scrolls the preview to its pin;
- shows it as a chip in the message box.

**Apply** (one comment) or **Apply all** (several) sends them. The message box text is optional
and is for an instruction about the whole file. Waiting comments are kept in local storage per
conversation, so a reload does not lose them.

Two marks on the same part are merged into one, with both notes.

**After the edit.** The new version carries the list of what changed (design 7). When it opens,
the app sends that list to the page and each changed part is outlined with the number of the
comment that asked for it. The outlines stay until the user turns off **Show changes**, and
they come back whenever that version is opened.

| Format | What is highlighted | Not shown on the page |
|---|---|---|
| Excel | each changed cell | deleted rows and columns: listed in the panel only |
| PowerPoint | each changed or added shape, at its place in the new slide | deleted shapes: listed only |
| Word | each changed or added paragraph, found in the page by its new text | deleted paragraphs: listed only |
| PDF | the changed area of the page | |

Highlighting the changed words inside a Word paragraph, not the whole paragraph, is a later
step.

### 3. Reading shapes from a deck (new)

No TypeScript in the repo reads slide geometry today. New module
`packages/api/src/files/marks/pptx.ts`:

- Slide order from `ppt/presentation.xml` (`sldIdLst` plus rels), so slide 3 is the third slide
  the user sees.
- For each shape in the slide's `p:spTree`: `p:cNvPr` id and name, type, and its box from
  `a:off` / `a:ext`. A placeholder with no box of its own takes it from the layout, then the
  master. Shapes inside groups get the group's transform applied.
- The slide size from `p:sldSz`, so boxes become fractions.

It is used in three places: the mark map in the preview, checking a `shape` mark, and the scope
check. Tests use real decks (PowerPoint, pptxgenjs, LibreOffice export, the `deck.py` output).

### 4. From the chip to the model

Follow the quotes path field for field; it already covers save, display, moderation and replay.

| Step | Quotes today | Marks |
|---|---|---|
| Pending state | `pendingQuotesByConvoId` | `pendingMarksByConvoId` (`client/src/store/families.ts`) |
| Chips | `PendingQuoteChips.tsx` | `PendingMarkChips.tsx`, mounted next to it in `ChatForm.tsx` |
| On the message | `currentMsg.quotes` | `currentMsg.marks` (`useChatFunctions.ts:515-539`); `createPayload` sends it with no change |
| Server intake | `getReferencedQuotes` | `getReferencedMarks(raw, { user, conversationId })` in `packages/api/src/files/marks/intake.ts` |
| Saved | `quotes` on the message schema | `marks` in `packages/data-schemas/src/schema/message.ts` and `packages/data-provider/src/schemas.ts` |
| Sent bubble | `MessageQuotes.tsx` | `MessageMarks.tsx` |
| Prompt | `prependQuotes` | `prependMarks` in `packages/api/src/agents/client.ts` |

`getReferencedMarks` does what quotes does not need to:

1. Checks the shape and the limits.
2. Loads the file with an owner-scoped query and checks it belongs to this conversation. A
   `file_id` in a new body field has no ownership check today, so this one is required.
3. Reads the file's bytes and confirms the mark exists: the sheet and range are real, the
   paragraph text is found (by text and occurrence), the shape ids are on that slide.
4. Rejects the request with a clear message when a mark does not match, for example because
   the file changed since it was marked.

`prependMarks` puts a short block in front of the user's turn. The model sees the sandbox path,
because it works by filename:

```
The user marked these parts of /mnt/data/plan.pptx. Change only these parts.
Deliver the file under the same name.
1. slide 3 (ppt/slides/slide7.xml), shape id 4 "Title 1", text: "Quarterly results"
```

Each line ends with that mark's note, for example `→ "Shorten to one line"`. With several marks
the block also says to work from the end of the file backwards, because deleting a row,
paragraph or slide moves everything after it. The server resolves every mark against the same
starting version for the same reason.

Quoted file text in this block is data, labelled as such, the same way quotes are. Notes pass
the same moderation and PII filters as the message text.

Today a message with no text and no attached file is refused (`useChatFunctions.ts:304-309`).
A message whose marks have notes counts as content, on the client and the server.

Marks are accepted only when the conversation's agent can run code (the Office Assistant). The
Mark button is hidden elsewhere.

### 5. Edit tools: address a part, not the whole file

| Format | Change | File |
|---|---|---|
| Excel | None needed: `cells.py --set` and `check.py --allow` already take the marked range. | |
| PowerPoint | `replace.py --slide N [--shape ID]` limits the match to that slide and shape. `outline.py --ids` prints the shape id and the slide part name. `check.py --slides N` passes the filter through to `check_layout.py` (which has it) so old defects on other slides do not fail a one-shape edit. | `skill/pptx/scripts/` |
| Word | `replace.py --paragraph N` limits the match to that paragraph. `outline.py` numbering changes to count every `w:p` in document order, tables included, to match the server's count. | `skill/docx/scripts/` |
| PDF | Phase 5. | |

Each `SKILL.md` gets a short "Marked edits" section: use the address given, do not run the
outline first, deliver under the same name. The agent YAML gets one line on marked edits, and
its file-name rules are made consistent (decision 1). Agent changes need
`node config/sync-office-agents.js --apply`.

The paragraph and slide counting rules exist once in TypeScript and once in Python. A shared
fixture set (same files, expected numbers in one JSON file) is run by both test suites so they
cannot drift.

### 6. Versions

Marked edits make "the agent changed the wrong thing" a normal event, so the old file must
survive.

- New `versions` array on the File record (`packages/data-schemas/src/schema/file.ts`):
  `{ version, filepath, bytes, createdAt, messageId, marks, changes }`, newest 10 kept.
- Before `processCodeOutput` overwrites an existing record, copy the current bytes to a version
  key in file storage and push the entry. Retention follows the file.
- The first edit of an **uploaded** file already creates a separate record (different context),
  so the upload stays untouched. Record the link in `metadata.sourceFileId`.
- `GET /api/files/:file_id/versions` lists them; `POST …/versions/:version/restore` puts one
  back and starts a new preview render. An old version's preview is rendered on request, not
  stored.
- The panel's version menu shows the versions of the open file. Code artifacts keep today's
  behaviour.

### 7. Scope check and highlight

New module `packages/api/src/files/marks/scope/` with one function per format. It runs in the
delivery path (`processCodeOutput`) when the turn has marks and a delivered file has a marked
file's name. It compares the previous bytes with the new ones, reads only, and returns the
list of changed parts.

| Format | Allowed to change | Everything else |
|---|---|---|
| Excel | cells in the marked ranges; cached results of formulas elsewhere | same formula, value and style per cell; other sheets and parts the same |
| PowerPoint | the marked shapes on the marked slide; new shapes inside a marked area; that slide's rels and new media | other shapes on the slide the same; every other part byte-identical |
| Word | the marked paragraphs; paragraphs added next to them; new media and rels | every other body paragraph and table the same; styles and numbering the same |

Result:

- Stored on the version as `changes`, and sent with the attachment. Each change names the mark
  it falls inside, so the panel reports per comment: **done**, **no change made**, or **changed
  something else**.
- **Inside the marks only:** the preview highlights what changed.
- **Outside the marks:** the file card and panel show "Also changed: slide 5, Title" with an
  **Undo** button (restore the previous version). The file is still delivered (decision 2).

The check does not feed back into the running model in v1. Excel already has its in-run gate.
The outside-change rate measured in testing decides whether Word and PowerPoint need one too.

### 8. Switch

`interface.fileMarks` in `librechat.yaml`, off by default, so it can be turned on in dev first.

## Phases

Branch: `feature/mark-and-ask` from `bdren-dev` (the grid and quotes are there; this branch,
`feature/draft-blocks`, has neither the grid nor is it merged to dev).

### Phase 0: checks before building
1. In a local run, post a message from a preview page and confirm the app receives it with
   `event.source` equal to the iframe window. Sandpack's static server may wrap the page. Fall
   back to Sandpack's own `listen()` channel (it forwards messages flagged `codesandbox: true`)
   if it does.
2. Find which PowerPoint renderer dev and production use: is `OFFICE_PREVIEW_LIBREOFFICE` set
   and is `soffice` on the API hosts. Not known today.
3. Confirm the slide wrapper order in a rendered pptx-preview page.
4. Confirm a real edit run can be tested: local `code-interpreter`, or only on bdren-dev.
5. Settle the decisions below.

### Phase 1: Excel, end to end
The thinnest slice, and it builds everything shared.
1. `FileMark` type, `marks` on the message, intake with ownership and existence checks.
2. Mark script in the grid page; `useMarkChannel`; Mark button, comment box, pins, Changes
   list, chips, bubble; Apply and Apply all; waiting comments kept across a reload.
3. `prependMarks`; "Marked edits" in `skill/xlsx/SKILL.md`; agent YAML line.
4. Versions: schema, copy-before-overwrite, list and restore routes, panel menu.
5. Scope check for Excel with a result per comment; changed-cell highlight with Show changes;
   "Also changed" with Undo.
6. Old previews: stored HTML from before this change has no mark script. Add a preview format
   number; the preview route renders again when a stored one is older.

### Phase 2: PowerPoint (dropped by the user, 2026-12-24)
Not wanted. Kept here for reference only.
1. Shape reader (design 3) and the mark map in all scripted slide pages.
2. Hover, click and drag marking on slides.
3. `replace.py --slide/--shape`, `outline.py --ids`, `check.py --slides`; SKILL section.
4. Scope check for decks; highlight.

### Phase 3: Word
1. Text marking in the docx-preview page; paragraph matching on the server by text.
2. `replace.py --paragraph`; `outline.py` numbering; SKILL section.
3. Scope check for Word; highlight.

### Phase 3b: images (asked for by the user, 2026-12-24; built the same day)
Draw a box on a picture, comment on it, and get the picture back with only the boxes changed.
It must work with any image model, so it uses no provider's mask API.

What is there today (read from the code, nothing run):
- Image generation is a chat completion on the `OpenRouter Image` endpoint (`librechat.yaml`:
  Gemini 3.1 Flash Image, Flash Lite Image, Grok Imagine), spec "Image Generation". The picture
  arrives inline on the reply and `ModelEndHandler.handleInlineImages`
  (`api/server/controllers/agents/callbacks.js`) saves it as a file with context
  `image_generation`.
- The spec's instructions already say to change an attached picture when asked. There is no way
  to point at a part of it.
- The tool route (`image_edit_oai`, `gemini_image_gen`, Flux in `api/app/clients/tools/structured/`)
  is not what the spec uses. Only OpenAI's edit call takes a mask, which is why a mask cannot be
  the design.
- Pictures open in `DialogImage.tsx` (zoom and pan), not in the side panel. The `area` mark
  (a rectangle as fractions of the page) is already in `marks.ts`.

Design:
1. **Marking.** Drag a box on the picture in the image dialog; the same Comment button, comment
   box, waiting list and chips as the file previews. This is plain React over the picture: no
   iframe and no page protocol. Up to 20 boxes, one picture per message.
2. **What the model is sent.** The server, not the browser, builds it with `sharp`: the
   original picture, a copy with the numbered boxes drawn on it, and text listing each box
   with its comment and "change only inside the boxes". Any model that reads a picture and
   returns one can take this.
3. **Keeping the rest unchanged.** The server resizes the model's picture to the original's
   size and pastes only the boxed areas, with a soft edge, onto the original. Nothing outside
   a box can change, by construction. If the model moved or re-framed the picture (the area
   outside the boxes differs a lot), pasting would leave seams: then deliver the model's
   picture whole and say that other parts changed too.
4. **After the edit.** Same as files: a result per comment, the changed boxes outlined, the
   earlier picture kept as a version, Undo.
5. **Who gets it.** The image spec (and any model on an image endpoint), not the Office
   Assistant. Today the Comment button needs an agent that runs code; images need their own
   rule. Uploaded pictures can be marked too: the edit is a new generated picture and the
   upload stays as the original.

Decided when building started (2026-12-24):
- The edit arrives as a new picture on the reply and the earlier picture stays above it in the
  conversation. So pictures use no version menu and no Undo (this replaces "kept as a
  version, Undo" in point 4). The new file carries `currentVersion` (marks with a result,
  `changes`, `check`) and `metadata.sourceFileId`.
- Who may mark a picture is a switch on the model spec, `imageMarks: true`, beside
  `interface.fileMarks`. It is set on the "Image Generation" spec.
- The guide boxes are drawn just outside the areas, so a model that copies them into its
  picture cannot leak them into what is pasted back.
- The image endpoint pins every reply to 16:9. For a marked edit the pinned shape is replaced
  with the one nearest the original picture, where the endpoint pins one at all.

To check first: that each of the three models keeps size and framing when asked for a local
change (decides how often step 3 falls back); whether one call handles several boxes well;
cost, since every edit is charged as one image.

### Phase 4: uploaded files
Uploaded Office files have no preview, so they cannot be marked until the assistant has edited
them once.
1. Render a preview for an uploaded Word, Excel or PowerPoint file the first time it is opened.
   It cannot go in `File.text`, which holds the text the model reads. Store it in a new
   `filepreviews` collection keyed by file and preview format number.
2. Open uploaded Office files in the panel instead of the modal.
3. Marking then works as in phases 1 to 3. The first marked edit creates the assistant's copy
   and leaves the upload as the original.

### Phase 5: PDF
The weak case: a PDF has no paragraphs or shapes to address, and the skill has no edit-text
workflow.
1. Panel preview for PDFs: the existing pdf.js page (`libreoffice.ts:359-518`) fed the PDF
   itself, with a text layer added so text can be selected. Size cap applies.
2. `area` and text marks on a page.
3. What the assistant does with the mark, in this order: rebuild from the source if it made the
   PDF in this conversation; fill a form field; otherwise cover and re-set the text in that
   area and say plainly that the result is an overlay.
4. Scope check at page level: other pages' text unchanged.

pdf.js reads many digital Bangla PDFs as damaged text (`kb/gotchas/pdfjs-bangla-text-layers-garbled.md`),
so text marks on those pages will be wrong. `area` marks still work; test on real Bangla files
before offering text marks for PDF.

### Phase 6: after first use
Marks across several files in one message, undo of one comment's change instead of the whole
version, word-level highlight in Word, touch marking on phones, an in-run scope check for Word
and PowerPoint if testing shows the need.

## Decisions needed

1. **File name for a marked edit.** *Recommended: same name, with versions kept.* The preview
   then updates in place and the version menu means something. The alternative, a new
   `-edited` file each time, needs no version storage but fills the conversation with copies.
   Either way the three conflicting rules in the instructions become one.
2. **When the assistant changes something outside the mark.** *Recommended: deliver, show what
   else changed, offer Undo.* Blocking the file loses a mostly-right result and gives the user
   nothing to judge.
3. **Who gets it.** *Recommended: Office Assistant only.* Chat models cannot edit Office files
   (`docs/chat-file-editing-plan.md`, decision 1).
4. **PDF.** *Recommended: build phases 1 to 4 first and decide on phase 5 after seeing use.*
5. **Uploaded-file previews in a new collection** (phase 4), not in `File.text`.

## Testing

- **Unit, `packages/api`:** mark intake (bad shape, over limits, another user's file, a mark
  that no longer matches); shape reader on real decks from four generators; paragraph matching
  with repeated text, Bangla text, tables; scope checks with before/after pairs for an in-mark
  edit, an out-of-mark edit, an added shape, a formula whose cached result moved.
- **Database, `mongodb-memory-server`:** `marks` saved on the message; version copy on
  overwrite, the cap of 10, restore, retention.
- **Preview pages:** render each page type and assert the mark script and map are present and
  the CSP is unchanged.
- **Client:** the channel ignores messages from other windows and bad bodies; chips add, remove
  and clear on send; the Mark button appears only after `ready`; loading, success and error
  states of restore.
- **Skills (`pytest tests/skill`):** new flags on `replace.py`, `outline.py`, `check.py`; the
  shared numbering fixtures. There are no tests for pptx `replace.py` or `outline.py` today.
- **Real runs:** a fixed set of about 30 marked edits per format on real user-style files, in
  batches of 1, 3 and 10 comments, including batches that delete a row, paragraph or slide.
  Record per comment: done as asked (yes/no), anything else changed (yes/no); per run: tool
  steps, tokens, seconds. Targets, and the limit on marks per send, are set after the first
  run.

## Risks

- **Preview and file disagree.** The mark map and paragraph text come from the file; the
  picture comes from a renderer. A shape drawn in a slightly different place still selects the
  right shape, but the outline may sit a little off. Checked per renderer in phase 2.
- **Three PowerPoint renderers.** The overlay is by fraction so it should not care, but each
  one needs its own check.
- **Messages from the preview are untrusted.** The page shows file content. Every mark is
  checked again on the server against the user's own file, and a mark only ever adds a chip the
  user sees before sending.
- **Text inside a mark can carry instructions.** Same exposure as quotes; it is labelled as
  quoted data and passes the same moderation and PII filters.
- **Storage.** Ten versions of a 20 MB deck is 200 MB. The cap and the retention rule limit it;
  the cap may need to be by total size.
- **Preview size limits.** Files over 4 MB get no preview today and so cannot be marked.
- **Two counters.** Slide and paragraph numbering in TypeScript and Python must agree; the
  shared fixtures guard this.
- **Large batches.** The more comments in one run, the more likely one is missed or done
  wrong. The per-comment result makes a miss visible; Undo restores the whole version, not one
  comment's change.

## Not in this plan

- Typing or formatting directly inside the preview.
- A full embedded editor. ONLYOFFICE Docs (AGPL v3; the 20-connection limit was removed in
  version 9.4, May 2026) is the candidate if users need one. It would be an "Open in full
  editor" button and a separate plan.
- Taking only the marked part from the assistant's file and placing it into the original, so
  nothing else can change by construction. Stronger than a check, but styles, shared strings
  and relationships make it easy to produce a broken file.
