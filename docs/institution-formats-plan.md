# Institution formats: letters, notices, minutes and forms in the institution's own layout

Status: plan, 2026-12-05. Nothing built yet. Builds on the institution knowledge base
(`docs/institution-kb-plan.md`, `kb/features/institution-kb.md`).

An institution admin uploads its own formats once: office orders, letters, notices, meeting
minutes, requisition and claim forms. When a member asks for "a requisition form for 2 monitors"
or "an office order posting X to ICT", the Office Assistant picks the matching format, fills it
from what it knows, and returns a file in the same layout that the member can edit in Word or Excel.

Test cases, all three must pass before release:

| # | File | Kind |
|---|---|---|
| T1 | UGC office order (scan, Bangla, `অফিস আদেশ`) | Word, rebuilt from a layout spec |
| T2 | `Conveyance form JI .xlsx` (BdREN local conveyance claim) | Excel, cell map |
| T3 | `Requisition_form_subscriptions_updated.xlsx` (purchase requisition) | Excel, cell map with item table |

## Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Where formats live | **Inside the institution knowledge base.** Same upload page, storage, limits, versions and tenant isolation. A document becomes a format when the admin turns on "Use as format" |
| 2 | What the model controls | **Only field values.** It never draws a layout or writes cell addresses. Our scripts build the file from the format and the values |
| 3 | Excel forms | **Fill a copy of the original file** through a cell map. Merges, borders, fonts and formulas stay as uploaded |
| 4 | Word formats | **Rebuild from a layout spec**: letterhead in the Word header, text in normal paragraphs, side-by-side parts in borderless tables. From a .docx original the header part is copied as is |
| 5 | Scans and PDFs | **Allowed, through the existing scan layout pipeline** (`decisions/scan-layout-luna-build.md`). Ask the admin for the logo as PNG/SVG, since a crop from a photo is poor |
| 6 | Going live | **Only after an admin approves a sample** built with made-up values. Drafts are invisible to members |
| 7 | Sample data in uploads | **Detected and cleared at upload**, shown to the admin to confirm |
| 8 | Where values come from | **A source order per field**: profile → memory → knowledge base → web → the user's message; computed fields in code; anything left becomes a highlighted placeholder |
| 9 | Never guessed | Reference, memo and requisition numbers, amounts actually spent or claimed, approvals. **Always placeholders** unless the user types them; no automatic numbering |
| 10 | Web values | Public facts only (venue address, event name, typical price). Prices are marked as estimates with their source |
| 11 | Picking a format | **Members ask in plain words; no picker.** The model matches the request against the available categories and descriptions. The list it gets is name, category and the admin's **Used for** text. If two or more fit (e.g. purchase requisition and conveyance requisition), it asks the user which one, once |
| 12 | Signatures | **Printed signature blocks stay** (name, designation, phone, "কর্তৃপক্ষের অনুমোদনক্রমে," as typed text). **Everything put on top is removed**: handwritten signatures and initials, seals, office stamps, "Received" stamps, handwritten notes and dates. Signature space is left blank for wet signing |
| 13 | Drafting cost | **On us.** Drafting calls (Haiku, and Luna for scans) are logged in the usage ledger with `context: 'format-draft'` and not charged to the institution's balance or package |

## Data model

New collection `KbFormat` in `packages/data-schemas` (tenant-isolated, like `KbDocument`):

```ts
interface KbFormat {
  tenantId: string;
  documentId: ObjectId;          // the KbDocument, current version
  version: number;               // KbDocumentVersion it was drafted from
  kind: 'xlsx-cells' | 'docx-layout';
  name: string;                  // "Purchase requisition"
  category: string;              // "requisition", "conveyance", "office-order", "letter", "notice", "minutes"
  usedFor: string;               // written by the admin: what this format is used for and when (required, ≤ 300 chars)
  spec: TFormatSpec;             // validated by zod, see below
  assets: string[];              // logo and other images, stored beside the original
  status: 'drafting' | 'draft' | 'approved' | 'failed';
  sampleFile?: string;           // the filled sample the admin approved
  approvedBy?: ObjectId; approvedAt?: Date;
}
```

Replacing the document makes a new draft from the new version; the old approved format stays
live until the new draft is approved. Deleting the document deletes its formats.

Types and zod schemas go in `packages/data-provider/src/formats.ts` (shared with the console).

## Format spec

### Fields (both kinds)

```ts
interface TFormatField {
  label: string;                                   // shown to the model and in the console
  type: 'text' | 'number' | 'date' | 'choice' | 'person';
  required?: boolean;
  source: Array<'profile' | 'memory' | 'kb' | 'web' | 'user'>;
  computed?: 'words_en' | 'words_bn' | 'sum' | 'serial' | 'date_bn_over_en';
  template?: string;                               // "Designation: {designation}" when label and value share a cell
  format?: string;                                 // "dd/mm/yyyy", "bangla-digits"
  default?: string;
  placeholder?: string;                            // "[Requisition No.]"
  hint?: string;                                   // what a web search should look for
  estimate?: boolean;                              // web values are labelled as estimates
}
```

Never-guess fields (decision 9) are created with `source: ['user']` and the console does not let an
admin widen it.

### `xlsx-cells`

```jsonc
{
  "sheet": "AI Subs",
  "fields": { "requester": { "cell": "A6", "template": "Requester Name : {name}", "source": ["profile"] } },
  "choices": { "trip": { "one_way": "B13", "two_way": "D13", "mark": "✔" } },
  "table": {
    "rows": "12:17",
    "columns": { "A": "serial", "B": "description", "C": "quantity", "D": "unit_cost", "F": "budget_line" },
    "keep_formulas": ["E"],
    "grow": "insert"                                  // extra items insert rows before the total, ranges extended
  },
  "fixed": ["A2", "A4", "A9:F11", "B18", "E18"],
  "clear": ["B12", "C12", "D12", "F12", "A14", "B20"] // sample data removed at upload
}
```

### `docx-layout`

Letterhead (logo asset, lines, rule) plus an ordered list of blocks: `ref_date`, `title`, `body`,
`fixed`, `signature`, `address`, `copy_list`, `table`, `attendees`, `agenda`, `decisions`,
`action_items`. Page size, margins, font (Nikosh for Bangla) and sizes are part of the spec. The
T1 mapping in the design discussion is the reference example.

## How it works

### 1. Upload and drafting (backend, `packages/api/src/formats/`)

When "Use as format" is on, the KB ingest job also queues a `format-draft` job:

1. **Read the original.**
   - `.xlsx`: a sandbox script `skill/formats/scripts/read_xlsx.py` dumps every sheet's cells,
     merges, fonts, borders and formulas as JSON.
   - `.docx`: `read_docx.py` dumps header/footer parts, paragraphs, tables, tab stops and images.
   - PDF or scan: the existing `read_document` + Luna layout plan, which already handles T1.
2. **Propose the spec.** One model call (Haiku 5.5) gets the dump and returns a `TFormatSpec`:
   which cells are labels, which are values, which values are sample data, the item table, the
   computed fields and a source order per field. Validated with zod; on failure, one retry with the
   errors, then `failed` with a message for the admin.
3. **Build a sample** with made-up values through the same builder members will use (step 3),
   render it to PDF/PNG for the console, and set `status: 'draft'`.

Drafting is free to the institution (decision 13): usage is recorded with `balance: { enabled: false }`, as for the memory agent (`decisions/memory-usage-logged-not-charged.md`).

The proposal marks signatures per decision 12: printed signature text becomes `fixed` or a `person` field; handwriting, seals and stamps go in the spec's `remove` list (scans) or `clear` list (xlsx/docx images), and the sample shows them gone.

### 2. Admin review (bdren.ai console, `bdrenai` repo)

On the knowledge base page, a format document shows a **Format** panel:

- the original and the sample side by side;
- a field list: label, required, source order, placeholder; edits rebuild the sample;
- the cells or blocks it will clear as sample data;
- name and category (pick or type);
- **Used for** (required): when the admin picks the category, a text box asks what this format is used for, e.g. "Claim taxi/rickshaw/Uber fares for official trips inside Dhaka, same day" or "Buying goods or software subscriptions over the office budget". The drafting step pre-fills a suggestion; the admin edits or replaces it. Approve stays disabled until it is filled;
- for scans: "Upload the logo" when the logo came from a crop;
- **Approve** (or Discard draft).

Admin API in `packages/api/src/admin/formats.ts`, routes beside `/api/admin/kb/*`, gated by the
existing `read:kb` / `manage:kb` capabilities and `resolveAdminTenant`:
`GET /formats`, `GET /formats/:id`, `PATCH /formats/:id` (spec, name, category, usedFor), `POST /formats/:id/sample`,
`POST /formats/:id/approve`.

### 3. Builders (sandbox skill `skill/formats/`)

```
skill/formats/
  SKILL.md                 when and how to use institution formats
  scripts/fill_xlsx.py     copy the original, write values, insert table rows, extend ranges, recalc
  scripts/build_docx.py    letterhead + blocks → .docx (reuse pieces of docx/scripts/letter.py and layout.py)
  scripts/compute.py       amount in words (en, bn), Bangla digits, Bangla calendar date, serials, totals
  scripts/check.py         every required field filled or a placeholder; formulas intact; totals match;
                           no sample data left; docx passes docx/scripts/office/validate.py
```

Placeholders are written as `[Label]` with a yellow fill (xlsx) or highlight (docx) so they are
easy to spot. `check.py` lists them for the reply.

### 4. Chat tool `institution_format` (`packages/api/src/formats/tool.ts`)

Offered in `initializeAgent` beside `institution_kb`, only to agents that have `execute_code`
(the Office Assistant) and only when the tenant has an approved format. Catalog cached for 60 s
like `hasInstitutionKb`.

- `list` → name, category and the admin's **Used for** text for each approved format. The model chooses by these alone; similar matches → one which-one question (decision 11) (also put in the instructions when
  there are 20 or fewer, so the model often needs no call).
- `get(format_id)` → the field list with labels, types, required, source order and hints (no cell
  addresses), and copies the original, the spec and its assets to `/mnt/data/formats/<name>/`
  using the deferred code-file path from `d2685f594f` (`deferCodeFiles`).

### 5. Filling the fields (Office Assistant prompt + `skill/formats/SKILL.md`)

For each field, in the field's source order:

| Source | How |
|---|---|
| profile | `req.user` name and email, passed in the `get` result |
| memory | memories already in context through `useMemory`; the reply says which values came from memory |
| kb | `institution_kb` search (budget-line codes, approver names, office addresses) |
| web | `web_search` / `webpage_reader`, public facts only, with the source; prices marked as estimates |
| user | the request and earlier messages; missing **required** user fields are asked for in one question |
| computed | `compute.py`, never the model |

Anything still empty becomes the field's placeholder. The reply ends with three short lists:
filled from memory, estimated from the web (with sources), still to fill in.

When the user gives a personal detail that was missing (designation, phone), the normal memory
agent saves it; no new memory code.

### 6. Skill routing

`official-correspondence`, `govdoc` (when merged), `docx` and `xlsx` SKILL.md files get one rule:
if the request matches an institution format, use `skill/formats/` and that format; fall back to
the general layouts only when none matches.

## Build order

| Phase | Work | Done when |
|---|---|---|
| 1 | Spec types and zod schemas; `KbFormat` schema and methods | Unit tests on schemas and tenant isolation (mongodb-memory-server) |
| 2 | `fill_xlsx.py`, `compute.py`, `check.py` with hand-written specs for T2 and T3 | T2 and T3 filled from sample values; formulas recalc; 6+ items grow the table; Bangla and English amounts in words |
| 3 | `institution_format` tool, sandbox copy, skill and prompt; field sources and placeholders | In the local app: "prepare a requisition for 2 monitors" and "conveyance claim for yesterday's trip to Engineering Staff College" give correct files with memory values, web estimate and placeholders listed |
| 4 | Drafting job: `read_xlsx.py` + spec proposal; sample data detection | Uploading T2 and T3 unchanged produces specs equal to the hand-written ones (or close enough that the admin needs ≤ 2 edits) |
| 5 | Admin API and console Format panel | Admin uploads, edits a field, approves; members only see approved formats |
| 6 | `docx-layout`: `read_docx.py`, `build_docx.py`, scan path through the layout plan | T1 rebuilt as an editable .docx that matches the scan by eye (LibreOffice render in `sandbox-fonts-test`); a new office order filled from a chat request |
| 7 | Meeting minutes and notices on the docx path; eval set | 20-prompt eval across T1–T3 and a minutes format: right format picked, no invented never-guess fields, placeholders listed |
| 8 | Rollout | Local → `bdren-dev` (test institution) → prod after the user's go-ahead |

Phases 1–3 deliver the Excel path end to end with hand-written specs, which is the quickest
useful version: an admin's spec can be written by us while drafting and the console are built.

## Tests

- `packages/data-schemas`: `KbFormat` methods, tenant isolation, approve/replace rules.
- `packages/api/src/formats`: spec validation, catalog cache, tool `list`/`get`, never-guess fields
  cannot be widened.
- `tests/skill/formats`: fill and check for T2/T3, table growth, computed fields, placeholders;
  docx build for T1 validated with `docx/scripts/office/validate.py`.
- Real end-to-end runs in the local app (run-synapse) with the real sandbox, per phase.

## Risks

- **Drafting misreads a form** (labels as values, wrong table range). Mitigated by the sample review
  and approval; nothing reaches members unapproved.
- **Memory is stale or missing.** The reply names every value taken from memory.
- **Web prices are wrong or out of date.** Marked as estimates with the source; amounts claimed are
  never looked up.
- **Bangla rendering.** Nikosh in the sandbox; check renders with `sandbox-fonts-test` as for the
  office order work.
- **Scans with poor logos.** The console asks for the logo file.

## Settled questions (2026-12-05)

1. Drafting cost: on us (decision 13).
2. Members ask in plain words; similar categories → ask which one (decision 11).
3. Signatures: keep printed signature text, remove handwriting, seals and stamps (decision 12).
4. Reference and requisition numbers: always placeholders (decision 9).
