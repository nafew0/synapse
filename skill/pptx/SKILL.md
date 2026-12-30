---
name: pptx
description: "Use this skill any time a .pptx or .potx file is involved in any way — as input, output, or both. This includes: creating slide decks, pitch decks, or presentations; reading, parsing, or extracting text from any .pptx or .potx file (even if the extracted content will be used elsewhere, like in an email or summary); editing, modifying, or updating existing presentations; combining or splitting slide files; working with templates (.potx), layouts, speaker notes, or comments. Trigger whenever the user mentions \"deck,\" \"slides,\" \"presentation,\" or references a .pptx or .potx filename, regardless of what they plan to do with the content afterward. If a .pptx or .potx file needs to be opened, created, or touched, use this skill."
user-invocable: false
license: Proprietary. LICENSE.txt has complete terms
---

# PPTX creation, editing, and analysis

**New deck from a topic only, in English or Bangla?** Use the composition workflow immediately below. Write `/mnt/data/qa/outline.json` and `/mnt/data/qa/pages/01.json`, etc., then run **`node /mnt/data/skills/pptx/scripts/compose.js /mnt/data/qa/outline.json /mnt/data/qa/draft.pptx`**. This is the default for an organization or services overview from a short prompt. A supplied template takes precedence.

## Compose and review new overview decks

1. Research the brief. For a short prompt, infer the audience and use roughly 6–9 slides. Give each slide one purpose and a focal element.

   **Collect facts before you write the outline.** For a topic you have to look up, search from two or three sides (what it is and who runs it, figures and results, recent reports) and read at least four pages, even for a five-slide deck. Look for amounts, dates, names, places and results, and give every content slide at least one. What an organisation says it aims to do is not a fact about it: put aims on one slide at most, and fill the others with what it has done, for whom and how much. The build sends back a deck of three or more content slides that rests on fewer than four web pages. Only when the user named the sources to use, or a second search found no more, add `"fewSources": "<why>"` to the outline.

   Example `qa/outline.json`:
   `{"slides":[{"title":"A national campus network","purpose":"Introduce the network","focus":"The institutions it connects","subject":"engineers monitoring a campus network"},{"title":"Every campus gets the same speed","purpose":"Show the benefit","focus":"One standard link","subject":"students using laptops in a library"}],"references":[{"id":"annual","title":"Annual report 2025","publisher":"Campus Network Office","date":"2025","url":"https://example.org/annual-report-2025","quotes":["The network links 122 member institutions, each on a 10 Gbps line.","Three staff run the service: a lead, a data curator and a systems engineer."]},{"id":"survey","title":"Student internet survey","publisher":"Planning Unit","date":"March 2026","url":"https://example.org/survey","quotes":["Of 1,840 students asked, 67% wanted longer opening hours."]}]}`

   **List every source once in `references`, and cite it where it is used:** put `[@annual]` in the page text right after each figure, quote or claim that comes from it, `[@annual; @survey]` for two. compose.js numbers the citations, turns each into a small link, and adds the References slide at the end, so never write that slide, the numbers or a list of links yourself. This covers web pages, the user's files (no `url`) and photos. Copy the title, publisher and publication date from the source; when it gives no publisher or date, leave that field out. The build stops when a slide cites a source that is not listed, or a listed source is cited nowhere. **Every online source needs `quotes`:** the exact sentences on the page that the slides rely on, copied in the page's own language, each holding the numbers you show. Quote only a page you opened and read; a search result is not a source. The build compares every quote with the text of the page and stops when the page does not say it, or when a cited number is in no quote of its source. Copy what each number counts as well as the number: "6 other organisations" is not "6 members", and "105" alone is no quote. A figure that stands over its label on the page is quoted with it: "105 Total staff". In a Bangla deck write Bangla digits: the build reads ৬১ and 61 as the same number, so leave the quotes as the page has them. When the build says a number is not on the page, correct the slide; do not add the number to the quotes. A number you worked out goes in the page's `"derived": ["31% = 38 / 122"]`; a number the user gave goes in `"fromUser": ["42 projects"]`. The quotes are printed in the speaker notes. Leave `references` out only when the deck uses nothing but what the user wrote in the request. When the user asks for an exact number of slides, count the References slide as one of them and say so.

   **Give every slide a `subject`:** two to eight plain English words for what a photo on it would show, in English even for a Bangla deck. Name the people, the place and what they do ("farmers harvesting rice", "doctor vaccinating a child"), not an idea ("innovation", "next steps"). compose.js has 228 drawings of people at work, recoloured to the palette, and puts a matching one beside the text on the slides that have room. `"figures": false` in the outline turns them off when the user wants no pictures.

   **Then get photos, before writing any page.** When you have the `find_photos` tool, call it once, right after writing the outline, for the cover and two to four content slides about people, places, work or things, spread over the deck: `{"topic":"campus networks at universities in Bangladesh","photos":[{"subject":"engineers monitoring a campus network","slide":"One team watches every link","search":"network engineers server room","real":false},{"subject":"students using laptops in a library","slide":"Students expect Wi-Fi in every room","search":"university students library laptop","real":false}]}`. `topic` is what the whole deck is about, with its field and country, and `slide` is that slide's title: photos from another field are refused by them. `subject` is the slide's `subject` from the outline, copied exactly: compose.js finds the photo by it, gives it one side of the slide, crops it around its subject, and prints its credit there and on the References slide. So write no `image` block, credit or reference for it, and do not change a slide's `subject` after this call. Choose slides whose content is a list, cards, steps or a few numbers, and keep their text short: at most four items of one short sentence. A chart, a table, a comparison or an infographic needs the whole slide. A photo that has no room on its slide goes on the cover when the cover has none. `"real": true` is for a named place, building, event or person, or a scene in a named country. Where no photo suits, the slide keeps its drawing: do not search again. When the tool says that photos could not be downloaded, tell the user so in one sentence with the finished deck; do not say that none suited. Skip this when the user wants no pictures or supplied their own; `"photos": false` in the outline takes placed photos out.

   **Leave the look to compose.js.** Every new deck draws one of 60 tested colour sets, with its fonts, one of 4 page designs and one of 24 cover designs at random, so decks do not repeat from one user or request to the next. Rebuilding or editing a deck keeps its look. Every page carries it: painted backgrounds, titles set in a panel of colour on some slides, coloured cards with icons, an echo of the cover's artwork, and full-colour slides in the middle and at the end. Do not add decoration or set a page's `background` yourself unless the user asks. Do not choose colours because of the topic. Only when the user asks, add to the outline:
   - plain white slides without decoration: `"pages":"plain"`.
   - a colour, such as "make it green": `"palette":"green"`. Takes `blue`, `teal`, `green`, `yellow`, `orange`, `brown`, `red`, `pink`, `purple` or `grey`.
   - different colours for the same deck: `"palette":"new"`.
   - a kind of design: `"design":"blocks"` (bold blocks of colour), `"glow"` (soft gradients, white cards), `"editorial"` (serif titles, thin lines, no cards) or `"midnight"` (dark slides).
   - brand colours or a specific look: `"style"`, where `colors` takes RRGGBB for any of `dark`, `paper`, `ink`, `muted`, `primary`, `secondary`, `accent`, `rule`, `surface` (card fill), `border` (card outline); `titleFont`/`bodyFont` take Arial, Calibri, Cambria, Georgia, Segoe UI or Times New Roman; `cardRadius` (inches, 0–0.3) and `cardBorder` (true/false) shape the cards. Colours that fail the contrast check are dropped with a `note:` and the drawn ones are kept.
2. Write one page spec per outline entry, at `qa/pages/01.json`, `qa/pages/02.json`, and so on. Copy its title exactly. The first slide is a **cover** page and every content slide is a **flow** page: you list the content, and compose.js chooses the arrangement, type size and every box so the slide is full and nothing overflows. Match the component to the content's shape and vary it: neighbouring slides should not use the same one. A page that does not fit becomes two, titled (1/2) and (2/2); when the user asked for an exact number of slides, put `"slideCount": <number>` in the outline and the build tells you what to shorten instead. Keep factual claims within the requested source scope.
3. Build, inspect and revise. Run the commands below. Read **every review sheet** with `read_file`, inspect each numbered slide for hierarchy, legibility, contrast and cropping, then edit the affected page files. Rebuild, rerun QA, and reopen the changed review sheets before delivery. You can build a single page by appending its one-based number to the compose command. Only publish after QA passes and the latest renders have been reviewed.

### Content slides: flow pages

```json
{
  "title": "Three staff run the whole service",
  "notes": "Three people sounds thin, and it is the first thing departments ask about. The lead meets every new department in person, so expect one meeting before storage is opened. If the engineer is away, the library's own IT desk covers storage faults.",
  "flow": [
    {"type": "cards", "items": [["Lead", "Runs the service and meets departments [@annual]"], ["Curator", "Checks and describes datasets [@annual]"], ["Engineer", "Keeps storage running [@annual]"]]},
    {"type": "note", "text": "Two in three students asked for longer opening hours [@survey]."}
  ]
}
```

**`notes` is required on every flow page:** two to four sentences the presenter says aloud, adding the reason, example or caveat the slide leaves out, not reading the slide back. Make each title the point of the slide ("Salt cuts rice output by a fifth"), not its topic ("Impact on rice"). Say something in every detail: what was found, for whom, how much, by when. The build sends back details that only repeat their heading and points that name a study without its finding.

Give no positions, sizes or colours. A page of only `text` and `note` looks empty: fold it into a neighbouring slide. `flow` takes 1–4 blocks, top to bottom; one or two is usual. For two columns use `"columns": [{"width": 5, "flow": [...]}, {"width": 7, "flow": [...]}]` in place of `flow`, for example a number and its explanation beside a chart.

| Block | Content | Use for |
|---|---|---|
| `cards` | `items`, 2–8 | parallel items to scan |
| `list` | `items`, 2–8 | points in order of importance, or longer explanations; `"numbered": false` drops the numbers |
| `steps` | `items`, 2–7 | a procedure, first step first |
| `timeline` | `items`, 2–8, each `["Jan 2027", "What happens"]` | dates or phases only; every label is a date or a phase, so a fact without one goes in a `note` |
| `metrics` | `items`, 1–4, each `["94%", "What it measures"]` | figures; one alone is set very large, and one or two next to a `timeline`, `list`, `cards`, `steps` or chart stand on a panel beside it |
| `compare` | `left` and `right`, each `{"title", "points": [1–6]}` | before and after, two options |
| `table` | `header`, `rows` (1–12) | rows and columns of facts |
| `bars` | `series`, `items` of `{"label", "value"}`, 2–8 | comparing categories, or years, which stand as columns |
| `line` | `labels` (3–16), `series` of `{"name", "values"}`, 1–3 | a trend over time |
| `infographic` | `kind`, `items` | a drawn diagram, see below |
| `quote` | `text`, `by` | someone's words |
| `text` | `text`; `"lead": true` for larger | a short paragraph beside or above another block |
| `note` | `text` | the one-line takeaway, on a dark band; at most two slides in three |
| `image` | `path`, `width`, `height` (pixels), `alt`, `url` | a picture the user gave, or one from a source page |
| `figure` | `about` | a drawing of the subject beside the other blocks, see below |

An item is `["Heading", "Detail"]`, a plain sentence, or `{"label", "head", "detail"}`. Headings take 1–4 words and details up to about 25; write the detail the audience needs, not a fragment. `"highlight": 2` on `cards` or `metrics`, or `"left"`/`"right"` on `compare`, makes one item the largest or puts it on a solid colour: use it for the item the slide is about. On `bars`, `"highlight": 4` colours the fourth bar; without it the largest is coloured, so give it whenever the title is about another one. **Give each item of `cards` and `list` an `icon`:** `{"head":"Campus Wi-Fi","detail":"Sign in once at any campus","icon":"wifi"}`, one or two plain English words for a thing you could draw (`school`, `money`, `phone`, `rice`, `calendar`), in English even for a Bangla deck. Icons are drawn only when every item of the block has an `icon` that matches. If the build says the content does not fit, shorten it or move part of it to another slide.

**Infographics** are drawn diagrams from the skill's library, recoloured to the palette: `{"type":"infographic","kind":"cycle","items":[["Plan","Agree the questions"],["Collect","Record at the shed"],["Review","Check with the co-op"]]}`. Kinds: `process` (3–6 steps), `cycle` (3–6 stages that repeat), `timeline` (3–6 dates), `funnel` (4–5, widest first), `pyramid` (4–6, top first), `matrix` (4), `swot` (4, in S, W, O, T order), `list` (3–6). Details stay under about 12 words, and every item has one or none does. Use one where the content has that shape, on a `paper` page without columns. The first `steps` page with nothing else but a `note` becomes a `process` design by itself when one fits; when none does, it is drawn plainly. A `timeline` is set in large dates.

**Figures** come from each slide's `subject` by themselves, so most decks need no `figure` block. Add `{"type":"figure","about":"farmers harvesting rice"}` to the `flow` of a `paper` page when a certain slide must have one: it takes half the slide, beside one to three short blocks, so not with a chart, a table or an infographic. The library covers agriculture, education, online learning, libraries, science, health, energy and environment, construction, transport, AI, security, meetings, offices and remote work. A deck never repeats a figure. When nothing matches, or the text needs the room, the page is built without it and a `note:` says so: leave it at that, or describe it once more in other words.

`series` is shown above a chart, so put what it measures, the units and the period there ("Mean time to restore, hours, 2026"). Cite a chart's source at the end of its `series`, a table's in the cell or a `note`, and never in a slide title. The cited quotes and URLs are added to the notes. `source` is for a short line at the foot of a slide that is not a citation, such as "Illustrative figures". Drop optional claims you cannot verify. Page numbers are added to every slide but the first and last; `"pageNumbers": false` in the outline drops them.

**Bangla decks** work the same way: write the text in Bangla and compose.js sets it in Nikosh, 10% larger. Do not choose a Bangla font.

### Covers

```json
{"title": "A national campus network", "cover": {"subtitle": "What it connects, and what comes next", "detail": "IT Services, December 2026"}}
```

The artwork is abstract, or a photo or drawing of the first slide's `subject`; `"figure": "engineers monitoring a network"` in the cover asks for a drawing.

`subtitle` and `detail` are optional: leave out a date, name or venue you were not given instead of writing `[Meeting date]`. compose.js sizes and places the text and draws the artwork beside it. Use it for the first slide, and for a closing slide that only says thank you or gives one contact line.

### Single-idea slides: placed elements

Only a slide built around one statement or photo uses `elements`, with a box for each, `[x, y, width, height]` in inches on the 13.33 × 7.5 slide:

```json
{
  "title": "Nobody should wait a week for storage",
  "background": "dark",
  "heading": {"box": [0.8, 2.2, 11.5, 1.9], "role": "display"},
  "elements": [
    {"type": "text", "box": [0.8, 4.3, 10, 0.8], "role": "subhead", "color": "secondary", "text": "Requests are answered in two working days"}
  ]
}
```

Text is set smaller when its box is a little too small. The build stops and names the element when text would have to be tiny, or hangs over the edge of a shape.

A closing slide with more than one point, such as next steps or decisions, is a flow page, not hand-placed text. End on what the audience should do or decide. Leave out a closing slide that only sends them to a website: the references already link it.

Element types: `text`, `rect` (`color`), `card`, `rule` (`[x, y, width, 0]`), `image`, and the charts and tables above. Text roles: `hero` (88 pt), `display` (48), `title`, `subhead`, `body`, `label`, `metric`, `caption`; `align` is left, center or right. Colours: `dark`, `paper`, `ink`, `muted`, `primary`, `secondary`, `accent`, `rule`, `surface`, `border`, `white`. A page's `background` is `paper` or `dark`; flow pages take it too.

```bash
node /mnt/data/skills/pptx/scripts/compose.js /mnt/data/qa/outline.json /mnt/data/qa/draft.pptx &&
python3 /mnt/data/skills/pptx/scripts/check.py /mnt/data/qa/draft.pptx --review
```

Move the final reviewed draft to `/mnt/data/` under its deliverable filename and refer to the attachment by filename.

## Design new decks outside the composition workflow

1. **Resolve a short brief and start.** Infer audience and purpose, use the request's language, and choose a length the evidence supports. A short organization overview usually needs 6–9 slides. Ask only when a missing fact or decision blocks the work. Research before laying out slides. When official sources are requested, use claims you checked in official publications, service pages or data. Omit claims supported only by third-party coverage. Use the published measure names and verify units, periods and event dates, and keep full source URLs in the relevant speaker notes.
2. **Plan one job per slide.** Give each slide a takeaway, focal element, composition and source. For a services overview, show what the audience can do, explain a service through a concrete use case, and close with a useful action or contact. Choose layouts by purpose: an edge-to-edge photo split for a strong opening or feature, editorial rows for parallel offerings, a wide chart for a comparison, a simple flow for a process, and one dominant figure for scale. Vary compositions through the deck. Keep cards for items the audience needs to scan in parallel.
3. **Secure visuals before planning photo slots.** Find relevant published photos on official source pages or use suitable supplied assets. Confirm the image can be opened in the authoring workspace and inspect the crop for the focal subject. Credit the publisher and link the source in notes. If retrieval fails, switch to a meaningful typographic cover, chart or editable diagram. Never ship an empty photo frame or pass off an illustration as a real event.
4. **Set the visual system and choose the builder.** Set the dark and light surfaces, text, supporting color and one purposeful accent. Reuse the same margins, type hierarchy and spacing. Use an existing theme when its imagery and layouts fit the slide plan. Use custom pptxgenjs layouts when the plan calls for more control of the photo crop, chart or composition. Use strong contrast and reserve the accent for emphasis.
5. **Make the evidence readable and editable.** Use native bars for comparable categories, a line for a time series, and separate callouts for measures with different units. Keep bar baselines at zero and preserve exact embedded values. Put units and period by the chart. Use color to distinguish series or focus attention, and give the exhibit the space saved by removing repeated takeaways.
6. **Review the rendered sequence.** Run the required QA and look at the slide grid. Check that the focal element reads at a glance, photo crops support the story, type and evidence labels are legible, and adjacent slides vary without losing alignment. Fix the specific slides that miss the plan.

For an existing `overview.js` plan or a request to use the standard layout presets, read `references/overview-layouts.md`.

A `.pptx` is a ZIP archive of XML files. Choose your approach by task:

| Task | Approach |
|---|---|
| **Create** a new deck outside the overview workflow | Follow **Design new decks outside the composition workflow** before building. Write a `pptxgenjs` script — see gotchas below. Never author in `python-pptx`: the idioms here are pptxgenjs, and transliterating them invents methods that do not exist (python-pptx has no `Slide.add_notes`; notes live at `slide.notes_slide.notes_text_frame.text`). python-pptx is for the read and validate scripts |
| **Edit** an existing deck, or build from a template | unzip → edit `ppt/slides/slideN.xml` → zip |
| **Change some text** on existing slides | `python3 /mnt/data/skills/pptx/scripts/replace.py in.pptx out.pptx "old" "new"`: one call, formatting kept, validated. Do not unpack for this |
| **Read** structure | `python3 /mnt/data/skills/pptx/scripts/outline.py deck.pptx` (each slide's shapes, positions, text, notes) |
| **Read** content | `markitdown deck.pptx` (one block per slide under `<!-- Slide number: N -->` markers); visual grid: `python scripts/thumbnail.py deck.pptx`; build and check: `python scripts/check.py deck.pptx` |

## Where working files go

**A file written at the top of `/mnt/data` is delivered to the user. A file in any
subdirectory is not.** That is the whole rule: `/mnt/data/deck.pptx` is the deliverable,
`/mnt/data/qa/slide-1.jpg` is yours.

**One request, one file at the top level.** Fixing a defect means *replacing* the deck, not
writing a second one beside it:

```bash
rm -f /tmp/rebuilt.pptx && zip -Xrq /tmp/rebuilt.pptx .   # from INSIDE the unpacked tree
mv /tmp/rebuilt.pptx /mnt/data/deck.pptx
```

Zip from inside the directory with no exclusions. A package is mostly dot-files —
`_rels/.rels`, `ppt/_rels/presentation.xml.rels`, one per slide — and an exclude pattern like
`-x '.*'` silently drops every one of them. The result has no relationships at all: python-pptx
raises `no relationship of type '...officeDocument'`, LibreOffice says "source file could not
be loaded", and the deck is unopenable.

Never `deck_fixed.pptx`, `deck_v2.pptx`, `deck_final.pptx`. Each one is delivered, so a deck
corrected three times arrives as four decks and the user has to guess which is current.

Renders, intermediate PDFs, thumbnail grids, montages and cropped images go in a
subdirectory — use **`/mnt/data/qa/`** so there is one place to find and clear them. Those
survive between calls, so you can render on one call and read them back on the next, and the
user never sees them.

**An unpacked package is the exception: never leave one under `/mnt/data`.** Unzip, edit and
re-zip inside a SINGLE call, with the tree in `/tmp`. Only ordinary filenames survive a call
boundary: `.rels` parts are dropped because they begin with a dot, and `[Content_Types].xml`
comes back renamed to `_Content_Types_-<hash>.xml`. Re-zipping a tree that has crossed a call
therefore produces a package with no relationships and no content-types manifest — a deck that
cannot be opened, and several wasted turns discovering it.

Do not use a dot-prefixed directory. It is hidden from the user, but it is also wiped between
calls, so a render written to `.render/` cannot be read back at all.

## Scripts

This skill is mounted at **`/mnt/data/skills/pptx/`** — the script paths in the table below are
relative to it, so `scripts/check_layout.py` is run as
`python3 /mnt/data/skills/pptx/scripts/check_layout.py`. Do not guess another root: a wrong guess
costs a round trip per script. Everything else is plain Python, `node`, or shell.

| Script | What it does |
|---|---|
| `scripts/check.py deck.pptx [--build qa/build.js.txt] [--original src.pptx]` | **The QA step.** Builds, fixes content types, validates, runs the layout gate and placeholder scan, and draws the slide grid, in one call with one short report. |
| `scripts/thumbnail.py deck.pptx [prefix]` | Labeled contact sheet of every slide — the visual-QA grid, and how you pick template layouts. `.pptx` only. Writes to `/mnt/data/qa/thumbnails.jpg` and prints the path. Pass `prefix` when two decks are in flight at once, or the second overwrites the first's grid |
| `scripts/add_slide.py unpacked/ slide2.xml [--after slideN.xml]` | Duplicate a slide (or a `slideLayoutN.xml`) with all the package bookkeeping. Also takes a `.pptx` directly with `-o out.pptx` |
| `scripts/fix_content_types.py deck.pptx` | Removes `[Content_Types].xml` overrides naming parts the package does not contain. **Run on every pptxgenjs deck right after `writeFile()`** — pptxgenjs declares one slideMaster per *slide*, so an N-slide deck claims N masters and writes one. Idempotent |
| `scripts/clean.py unpacked/` | Delete slides, media, and rels no longer referenced. Run **after** `<p:sldIdLst>` is final |
| `scripts/office/validate.py deck.pptx [--original src.pptx]` | Schema, relationship, content-type, chart and slide checks; each failure names its fix. Pass `--original` for any template-derived deck — it baselines the schema checks against the template, so the template's own XSD errors don't read as yours |
| `scripts/office/soffice.py --headless --convert-to pdf deck.pptx` | LibreOffice wrapper — bare `soffice` hangs in this sandbox |
| `scripts/bangla.py deck.pptx [--check]` | Sets Bangla text in a font the sandbox and Office both draw (Nikosh) when it names one they cannot, such as Nirmala UI, Vrinda or Arial. `check.py` runs it on every deck |
| `scripts/check_layout.py deck.pptx [--original src.pptx] [--slides 2,5] [--json]` | Slide size, overflowing text, text covered by a later shape, shapes off the canvas. Measured with the deck's own fonts; exits 2 on defects |

## Creating with pptxgenjs — gotchas

`pptxgenjs` is preinstalled — do not run `npm install` first; write the script and `require('pptxgenjs')` directly. Only if that require fails: `npm install pptxgenjs`. The model knows the API; these are the footguns:

- **Set `pres.layout` before adding slides.** The default canvas is `LAYOUT_16x9` = **10" × 5.625"**, not 13.3" wide. Coordinates past the edge are written, not clamped — the shape just isn't on the slide. Use `pres.layout = "LAYOUT_WIDE"` (13.333" × 7.5") unless the deck you are matching says otherwise.
- **Hex colors: never `#`, never 8 digits.** `color: "FF0000"`. Both `"#FF0000"` and alpha baked into the hex (`"00000020"`) **corrupt the file**. For translucency: `transparency: 0-100` on fills and images, `opacity: 0.0-1.0` on shadows — each is silently ignored on the other.
- **pptxgenjs mutates option objects in place** (converts values to EMU on first use). Never share one `shadow`/options object across two `add*` calls — build a fresh object each time.
- **Shadow `offset` must be ≥ 0** — a negative offset corrupts the file. To cast a shadow upward, use `angle: 270` with a positive offset.
- **`letterSpacing` is silently ignored** — the real option is `charSpacing`.
- **Lists:** `bullet: true` on each item, never a literal `•` (renders double bullets). Set `breakLine: true` on every array item except the last. Space bulleted paragraphs with `paraSpaceAfter`, not `lineSpacing` (huge gaps).
- **One `new pptxgen()` per output file** — never reuse an instance.
- **`rectRadius` only works on `ROUNDED_RECTANGLE`**, not `RECTANGLE`.
- **Gradient fills aren't supported** — use a gradient image as the background instead.
- **Text boxes have built-in internal padding** — set `margin: 0` whenever text must align with a shape, line, or icon at the same x.
- **Speaker notes go in `slide.addNotes("...")`** (plain text, once per slide), never in a text box on the slide.
- **Keep charts native.** Use `addChart()` for everything PowerPoint can chart (pass an array of `{type, data, options}` for combos). For PowerPoint-native features the library doesn't expose (trendlines, error bars), compute the extra series yourself or post-process the generated OOXML — do not fall back to a rendered image. Only chart types PowerPoint has no native form for (Sankey, network, chord) go in as images.
- **Default charts render bare** — no title, no data labels, dated palette. Set `showTitle` + `title`, `showValue: true` + `dataLabelPosition`, `chartColors: [...]` from your palette, and quiet the frame (`catAxisLabelColor`/`valAxisLabelColor`, `valGridLine: { color, size }`, `catGridLine: { style: "none" }`, `showLegend: false` for a single series).
- **On a stacked bar or column chart, `dataLabelPosition` must be `ctr`, `inEnd`, or `inBase`.** `outEnd` **corrupts the file**.
- **A combo series using `secondaryValAxis`/`secondaryCatAxis` needs both `valAxes` and `catAxes` on the chart options, two entries each.** Without them pptxgenjs writes axis *ids* it never declares, and PowerPoint **discards that chart** and reports the file as corrupt. Supplying only `valAxes` is not enough.
- **After `writeFile()`, run `python scripts/office/validate.py deck.pptx`.** It reports the two chart faults above and the slide-XML defects PowerPoint refuses, and names the fix for each. Fix them in your generator, not by hand-editing the packed XML.
- **Never reorder the children of `<p:presentation>`.** pptxgenjs writes `<p:notesMasterIdLst>` right after `<p:sldIdLst>` and points both masters at one theme part. PowerPoint reads that happily — move the element and the same deck becomes unopenable.
- **Icons:** render `react-icons` to SVG (`ReactDOMServer.renderToStaticMarkup`), rasterize with `sharp` at ≥256px, and insert via `addImage({ data: "image/png;base64," + buf.toString("base64") })` — the `image/png;base64,` prefix is required (`react-icons`, `react`, `react-dom`, and `sharp` are preinstalled — `npm install react-icons react react-dom sharp` only if a require fails).

## Slide size

**Every deck is 16:9 — 13.333" × 7.5" (`LAYOUT_WIDE`).** That is what projectors, laptops and
PowerPoint's own default expect; a 4:3 deck (10" × 7.5") shows as a narrow panel with black bars
either side, and is immediately visible as wrong.

- `python-pptx`'s default is **4:3**. Creating a `Presentation()` without setting the size gives
  you the wrong shape, so set both dimensions before adding any slide:

  ```python
  from pptx.util import Inches
  presentation.slide_width = Inches(13.333)
  presentation.slide_height = Inches(7.5)
  ```

- **Editing or redesigning: keep the source deck's dimensions,** whatever they are. Read
  `slide_width`/`slide_height` from the original and set the same values on the output. A deck
  rebuilt at a different size puts every carried-over position in the wrong place, even when the
  ratio still works out to 16:9 — 10" × 5.625" is 16:9 too, and half the width of a 13.333" deck.
- `check_layout.py` reports a deck whose slides are not 16:9, and reports a redesign whose
  canvas differs from the original when you pass `--original`.

## Editing, redesigning or using a template

When the task starts from a deck or template the user gave you, read `references/editing.md` (`read_file /mnt/data/skills/pptx/references/editing.md`) before changing anything, and pass `--original <their deck>` to `check.py`.

## Typography and spacing

### Typography

**Font names you write into the .pptx are rendered by the user's PowerPoint, not by this environment.** Your visual QA renders via LibreOffice, which substitutes fonts it doesn't have — and for some fonts the substitute has different widths, so your QA preview can show text overflow (or fit) that the real deck won't have. To keep your QA trustworthy:

- **Safe fonts** (render true-to-width in QA *and* ship with Office): **Arial, Calibri, Cambria, Times New Roman, Courier New, Bookman Old Style, Century Schoolbook**. Use these for body text and anything where fit matters.
- **Headers with personality at zero QA risk**: pair a safe-list serif header (Cambria, Bookman Old Style, Century Schoolbook) with a safe-list sans body (Calibri or Arial). You get visual contrast without giving up reliable overflow checks.
- **If the user asks for a font outside the safe list** (e.g. Georgia or Trebuchet MS): use it where the user asked, but size those containers with extra slack (~10%) and don't trust QA text-fit on those elements — the preview of that font is approximate. If the user hasn't specified, prefer safe-list fonts for body text.
- **QA-unreliable fonts** (substitute has different widths — overflow checks can be wrong): Georgia, Trebuchet MS, Impact, Arial Black, Garamond, Consolas, Palatino Linotype. Calibri Light substitution varies by environment; treat as QA-unreliable. Fine for titles/accents with slack; don't trust QA text-fit on these.
- **Never default to Aptos** — Office's post-2023 default has no metric-compatible substitute here *and* is missing from older Office installs, so it's unreliable on both ends.

| Element | Size |
|---------|------|
| Slide title | 36-44pt bold |
| Section header | 20-24pt bold |
| Body text | 14-16pt |
| Captions | 10-12pt muted |

### Spacing

- 0.5" minimum margins
- 0.3-0.5" between content blocks
- Leave breathing room—don't fill every inch

### Avoid (Common Mistakes)

- **Don't repeat the same layout** — vary columns, cards, and callouts across slides
- **Don't center body text** — left-align paragraphs and lists; center only titles
- **Don't skimp on size contrast** — titles need 36pt+ to stand out from 14-16pt body
- **Don't default to blue** when you build outside the composition workflow; vary the colours from deck to deck
- **Don't mix spacing randomly** — choose 0.3" or 0.5" gaps and use consistently
- **Don't style one slide and leave the rest plain** — commit fully or keep it simple throughout
- **Don't forget text box padding** — when aligning lines or shapes with text edges, set `margin: 0` on the text box or offset the shape to account for padding
- **Don't use low-contrast elements** — icons AND text need strong contrast against the background; avoid light text on light backgrounds or dark text on dark backgrounds
- **NEVER use accent lines under titles** — these are a hallmark of AI-generated slides; use whitespace or background color instead
- **NEVER add decorative color bars or accent stripes** — this includes: header/footer bars spanning the slide width, vertical sidebar stripes down one edge of the slide, thin accent stripes along one edge of a card or content block, and "single-side borders" on rectangles. These read as AI-generated filler. If you want to set a card apart, use a subtle background tint, a drop shadow, or an icon — not an edge stripe.
- **Don't default to cream/beige backgrounds** — compose.js tints the pages itself; in a deck built any other way, when no background is specified, use white (`FFFFFF`) or the user's brand palette; avoid warm-neutral defaults like `F5F5DC`, `FAF0E6`, `FAEBD7`, `FFF8E1`
- **Don't ship text that overflows its shape** — if text doesn't fit, reduce font size, split across slides, or enlarge the container; never leave content cut off or spilling past bounds

## QA (Required)

One command builds the deck and runs every check:

```bash
python3 /mnt/data/skills/pptx/scripts/check.py /mnt/data/<deck>.pptx --build /mnt/data/qa/build.js.txt
# a composed deck: run compose.js first and drop --build
# for an edit or a template: add --original /mnt/data/<their deck>.pptx and drop --build
```

It runs the generator, `fix_content_types.py`, `validate.py`, the layout gate (`check_layout.py`), a scan for leftover placeholder text, and draws one labelled grid of every slide. The report ends with the grid's path. Exit 0 means every check passed; 2 means something to fix, named by slide and shape.

1. **Read the report, then read the grid image once.** One image shows every slide. Do not render or read slides one by one: several slide images in one turn are dropped before they reach you.
2. **List every defect before changing anything:** what the report names, plus what the grid shows (text running out of a box or off the slide, overlapping shapes, low contrast, uneven gaps, cramped margins, leftover placeholder text).
3. **Fix them all in one `edit_file` call** on the generator, then rerun the same `check.py` line. Never patch the generator with `sed` or a Python replace.
4. **Two rounds at most.** Every call spends part of a fixed step budget, and a run that reaches it delivers nothing. Layout-gate defects must be fixed; if only minor visual polish remains, deliver and mention it.

Do not deliver while the layout gate reports defects: a defect it reports is real even if the render looks fine, because the renderer may draw a narrower font than PowerPoint. If a check cannot run, say so rather than implying the deck was verified. `references/qa.md` explains each check in detail.

## Dependencies

`pptxgenjs` (npm, preinstalled — install only if `require('pptxgenjs')` fails) · `markitdown[pptx]`, `Pillow`, `python-pptx`, `defusedxml`, `lxml` (pip — text dump, thumbnail, clean, validate, layout check) · `fontconfig` (`fc-match`, so the layout check measures with the deck's real fonts) · LibreOffice (`soffice`, auto-configured for sandboxed environments via `scripts/office/soffice.py`) · `pdftoppm` (Poppler)
