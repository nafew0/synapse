# Slide icons

`icons.txt` lists the Lucide icons the slide builder can use, one per line as `name|words`. The words
are what a card heading is matched against, so add the terms people write, in English.

```bash
node tools/pptx-icons/build.mjs
```

This writes `skill/pptx/scripts/icons.json`. Lucide is under the ISC licence; its notice is kept in
`skill/pptx/scripts/ICONS-LICENSE.txt`.
