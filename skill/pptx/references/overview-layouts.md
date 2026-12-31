### Build a short overview from a slide plan

Use **`scripts/overview.js`** when the brief calls for standard layouts or an existing overview plan already uses them. It builds coordinated layouts with editable text and charts. The other authoring routes below cover other cases.

Write one JSON file under `/mnt/data/qa/` with `themeFamily` and `slides`. Pick one family for the whole deck after reading the brief and its sources.

| `themeFamily` | Use for |
|---|---|
| `research-brief` | Institutional overviews and evidence-led research or education briefings. Deep teal and tinted sage surfaces, with a split cover, pale chart fields, and high-contrast metric and contact panels. |
| `technical-report` | Engineering, infrastructure and operations. Navy and blue, with a light typographic cover and wide charts. |
| `public-guide` | Teaching, outreach and orientation. Plum and cream, with a centered serif cover and clear, readable comparisons. |

Choose `kind` and `layout` per slide. Use `split`, `type` or `centered` for a cover, `index` (title panel and stacked descriptions) or `table` for rows, `wide` or `callout` for bars, `sequence` for flow, `hero`, `spotlight` or `photo` for metrics, and `contact` for contact. Use `callout` with a useful takeaway, `split` with a cover photo, and `photo` with a metric photo. If a layout is omitted, the builder chooses a compatible one and alternates consecutive layouts when possible. Use `node /mnt/data/skills/pptx/scripts/overview.js --themes` for the exact supported choices by family. Choose the slide kinds that fit the evidence. When sources give comparable values in the same units (e.g. upload and download), include a native `bars` slide. Show every category when the complete comparison fits. Use `metrics` for standalone values. Omit optional details you could not verify. For a contact slide, use the verified official site if direct contacts are unavailable. Put source labels and dates on the slide, with full URLs in `urls`. For a short overview, use the closing slide for a next step or contact and keep reference URLs in notes. A photo is optional. Set `photo` to `{"path":"/mnt/data/qa/photo.jpg","width":1600,"height":1200,"credit":"Photo: Publisher","url":"https://example.org/source"}` only after the file is available.

| Kind | Fields besides `kind`, `title`, optional `source`, `urls`, `notes` |
|---|---|
| `cover` | `subtitle`, optional `photo` |
| `rows` | 2–5 `items` with `label` and `detail`, for offerings or options |
| `bars` | 2–8 `items` with `label` and numeric `value`, `subtitle` for units and period, optional `takeaway` for a separate fact |
| `flow` | 2–4 `items` with `label` and `detail`, optional `subtitle` for an example and `takeaway` for the outcome |
| `metrics` | 1–3 `items` with string `value` and `label`, optional `subtitle` for the period, optional `photo` (max 2 metrics with a photo) |
| `contact` | 1–3 `items` with `label` and `detail`, most useful contact first |

Example plan: `{"themeFamily":"research-brief","slides":[{"kind":"cover","layout":"split","title":"…","subtitle":"…"}]}`. A supplied brand palette can override `dark`, `paper`, `ink`, `muted`, `primary`, `secondary`, `accent` and `rule` with six-digit hex values in the `theme` object. Keep row and flow labels brief so they fit at presentation size.

```bash
node /mnt/data/skills/pptx/scripts/overview.js /mnt/data/qa/plan.json /mnt/data/qa/deck.pptx &&
python3 /mnt/data/skills/pptx/scripts/check.py /mnt/data/qa/deck.pptx
```

Keep the deck in `qa/` until the checks pass and you have inspected the render. If the report flags a placeholder, remove the optional claim or use verified wording, then rebuild. After review, move the accepted deck to `/mnt/data/` under its final filename so Synapse can attach it. Refer to it by filename in your reply.

