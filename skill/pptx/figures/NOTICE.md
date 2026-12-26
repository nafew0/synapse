# Figure sources

Every figure here comes from the "01-MASSIVE PowerPoint Infographics" pack, purchased with a
licence for this use. The purchase receipt is held with the source files. Each figure's `source`
in `manifest.json` names its original deck and slide.

`tools/pptx-infographics/figures.py` prepared them from the picks in
`tools/pptx-infographics/figures-v1.json`: each drawing was lifted off its slide as one group of
shapes, and its colours were turned into theme slots so that it takes a deck's palette.

Rebuild them with that command; do not edit the files by hand.
