# Infographic packs: index, render, sort

Turns the purchased infographic packs into a catalogue where every slide has a confirmed kind
(cycle, funnel, timeline…) and item count. That catalogue is the input for choosing and
preparing the library `deck.py` will use (`docs/pptx-infographics-plan.md`, phases I-1 and I-2).
The packs themselves stay where they are and are only read.

Everything these tools write goes to one output folder, `$OUT` below. We keep it in the main
checkout at `docs/infographics/`. A `.gitignore` inside that folder keeps all of it out of git,
since it holds thumbnails of purchased packs:

```bash
OUT="$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/docs/infographics"
mkdir -p "$OUT" && printf '*\n' > "$OUT/.gitignore"
```

## 1. Index (20 seconds)

```bash
uv run --no-project --python 3.12 --with lxml python -I index.py \
  --pack A="$HOME/Downloads/Compressed/01-MASSIVE-Powerpoint-Infographics" \
  --pack B="$HOME/Downloads/Compressed/5000+ Infographics" --out "$OUT"
```

This writes:
- `$OUT/catalogue.jsonl`: one line per slide, with its source deck and slide number, text boxes
  (text, position, size), shape counts, item count and a first guess at its kind.
- `$OUT/decks.json`: the deck list that `render.py` reads.

Where the guess comes from:
- **The folder or deck name**, when it names a kind (`Funnel`, `SWOT`, `Asia Map`). Those
  names are listed in `kinds.py`. This guess is reliable.
- **Otherwise, the slide's structure.** This guess is weak: it agreed with the folder name only
  about a third of the time. The sorter shows it as a hint and never pre-selects it.

The `Arrows Small Size` deck is skipped: it repeats `Arrows` at a smaller size.

## 2. Render thumbnails (about an hour)

```bash
A="$HOME/Downloads/Compressed/01-MASSIVE-Powerpoint-Infographics"; B="$HOME/Downloads/Compressed/5000+ Infographics"
docker run --rm --network none -v "$A":"$A":ro -v "$B":"$B":ro -v "$PWD":/t:ro -v "$OUT":/o \
  --entrypoint python3 bangla-skill-test:latest -I /t/render.py /o > "$OUT/render.log" 2>&1
```

It writes `$OUT/thumbs/<deck>/<NNN>.png`, 640 px wide.
- **Image:** any image with LibreOffice and Poppler works.
- **Mounts:** the packs are mounted read-only, at the same paths they have on this Mac.
- **Network:** none.
- **Parallel runs:** four LibreOffice processes, each with its own profile. Two processes
  sharing a profile fail, so profiles are handed out one per running conversion.
- **Rerunning:** decks already rendered are skipped. `grep FAILED "$OUT/render.log"` lists decks to
  retry.

## 3. Sort (a few hours, in as many sittings as you like)

```bash
python3 sort.py "$OUT"          # then open http://localhost:8765
```

The sidebar lists every deck with its progress and its folder kind (or "mixed"). Pick a deck
and work through its grid:

| Key | Does |
|---|---|
| letter (shown at the bottom) | set the focused slide's kind and move on |
| `1`–`9` | set the item count, before or after the kind |
| `Enter` | accept the folder's kind for this slide |
| `Shift`+`Enter` | accept the folder's kind for every unsorted slide in the deck |
| `x` | skip: not useful |
| `Space` | enlarge the slide |
| arrows | move |
| `]` | next unfinished deck |

**Fastest route:**
1. **Decks whose folder names a kind:** glance at the grid, fix the odd ones out, then press
   `Shift`+`Enter`.
2. **"Mixed" decks:** go slide by slide.

**Saving and exporting:**
- Each choice is saved at once to `$OUT/labels.jsonl`; a later choice for the same slide wins.
- **Export**, or `python3 sort.py "$OUT" --export`, writes two things:
  - `$OUT/catalogue-labelled.jsonl`, the input for choosing designs
  - `$OUT/sorted/<kind>/<N items>/`, one thumbnail per sorted slide, to browse in Finder.
    Slides without an item count go in `other/`. Each export rebuilds these folders from
    scratch, so a relabelled slide moves. The thumbnails are hard links, so the folders take no
    extra space.

The kinds and their keys live in `kinds.py`. Change them there before sorting starts: renaming
a kind after slides carry it means relabelling those slides.

## 4. Curate what ships (Finder)

```bash
# render the folder (LibreOffice needed, so in the image; packs mounted at their own paths)
docker run --rm --network none -v "$PWD/../..":/r:ro -v "$OUT":/data -v "$A":"$A":ro -v "$B":"$B":ro \
  --entrypoint python3 bangla-skill-test:latest -I /r/tools/pptx-infographics/curate.py export /data/curate /data/catalogue.jsonl
```

`$OUT/curate/` then holds:

| Folder | Holds |
|---|---|
| `designs/kept/<kind>/<N items>/` | the designs the skill ships now, filled with sample text |
| `designs/candidates/<kind>/<N items>/` | designs that passed the checks but are not shipped |
| `themes/<Theme>/` | one picture per layout of each theme |

To change what ships, edit the folder in Finder:
- **Drop a design:** delete its picture from `kept/`.
- **Add a design:** move its picture from `candidates/` into a kind folder in `kept/`. The kind
  folder decides its kind.
- **Add any slide from the packs:** copy it from `designs/all/<pack - deck>/` into a kind folder in
  `kept/`. These pictures show the slide as it is in the pack; `apply` prepares it and reports it
  if it cannot. `python3 curate.py all CURATE CATALOGUE` recreates `all/` on its own.
- **Drop a layout:** delete its picture.
- **Drop a theme:** delete the theme's whole folder.

Then rebuild:

```bash
uv run --no-project --python 3.12 --with python-pptx --with lxml python -I curate.py apply "$OUT/curate" "$OUT/catalogue.jsonl"
```

This rewrites `picks-v1.json`, the theme JSON files and `../pptx-themes/config.json`, and rebuilds
`skill/pptx/infographics` and the theme masters. It also prints the changes and any gaps: a kind
and item count with fewer than 2 designs, or a theme with no cover or content layout.

**Designs drawn for one subject** (coins, plants, test tubes) carry `"about": "<words>"` in
`picks-v1.json`. The composer uses such a design only on a slide about one of those words.

## 5. Fit and audit (two minutes)

The packs' own text boxes are looser than the shapes behind them, so after any change to the
library, work out where text may go, then check it as rendered. Both need LibreOffice and poppler,
so run them in the sandbox or test image:

```bash
python3 fit.py                          # writes safe boxes, backgrounds and item order into manifest.json
python3 audit.py --library              # fills every design and looks under each word; also --bangla, --min-size 9
python3 audit.py deck.pptx              # the same check for any deck
```

`fit.py` marks a design `unsafe` when its text would be too cramped, its lettering is incomplete or
its items do not read in order. The composer skips those. `REVIEWED` in `fit.py` lists the ones
dropped by eye.

## 6. Figures (20 seconds)

Pack A's scene decks hold drawings of people and places, each one group of vector shapes.
`figures.py` lifts the ones named in `figures-v1.json` into `skill/pptx/figures`, one deck per set:

```bash
uv run --no-project --python 3.12 --with python-pptx --with lxml python -I figures.py "$OUT/catalogue.jsonl" ../../skill/pptx/figures --picks figures-v1.json
uv run --no-project --python 3.12 --with python-pptx --with lxml python -I figures.py "$OUT/catalogue.jsonl" /tmp/look --sets "Science,Meeting"   # every scene of a set, to choose from
```

- Colours become theme slots, so a figure takes each deck's palette. Sets in `NATURAL` keep their own.
- Each pick has a `title` (what is drawn, also its description for screen readers), `words` (its
  subjects) and `shared` (its set's subjects, which count for less). `topics.js` matches a slide's
  `subject` against them, so a new figure is found only by the words given here.
- When a slide gets the wrong figure, fix the words, or add a synonym in `topics.js`.
- Leave out drawings with text, brands, flags or anything unfit for a university audience.
