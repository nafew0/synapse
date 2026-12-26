"""Pick what the pptx skill ships by deleting and moving pictures in a folder.

    python3 curate.py export CURATE_DIR CATALOGUE.jsonl     # inside an image with LibreOffice
    python3 curate.py apply CURATE_DIR CATALOGUE.jsonl      # on this machine

export writes:
  CURATE_DIR/designs/kept/<kind>/<N items>/<id>.png        designs the skill ships now
  CURATE_DIR/designs/candidates/<kind>/<N items>/<id>.png  designs that passed the automatic
                                                           checks but are not shipped
  CURATE_DIR/themes/<Theme>/<layout>.png                   every layout of every theme
  CURATE_DIR/designs/all/<pack - deck>/<id>.png            every slide of both packs, as it is
                                                           in the pack (python3 curate.py all
                                                           CURATE_DIR CATALOGUE makes just this)
Each design is shown filled with sample text on the Growing_Liberty theme; each layout with a title and
a few lines of text.

You then delete pictures of designs and layouts you do not want, move design pictures from
candidates/ into kept/ (any kind folder), or delete a theme's whole folder.

apply reads what is left:
  - designs: writes picks-v1.json from kept/ (the kind is the folder it sits in) and rebuilds
    skill/pptx/infographics
  - themes: drops deleted layouts and themes from config.json and the theme JSON files and
    rebuilds the theme masters
and reports what changed and any gaps: a kind and item count with fewer than 2 designs, or a
theme with no cover or no content layout left.
"""

import json
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SKILL = ROOT / "skill" / "pptx"
LIBRARY = SKILL / "infographics"
THEMES = SKILL / "themes"
PICKS = HERE / "picks-v1.json"
THEME_TOOLS = ROOT / "tools" / "pptx-themes"
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(SKILL / "scripts"))
import build as library_build  # noqa: E402
from deck import Builder, load_theme  # noqa: E402
from sheet import items as sample_items  # noqa: E402

"""Kinds whose designs are offered at all: kpi and comparison designs misstate data or need two-sided content."""
CANDIDATE_KINDS = ("cycle", "process", "timeline", "funnel", "pyramid", "matrix", "list", "stats")
WIDTH = 960
"""Preview layouts, widest content area last: a design that does not fit one is tried on the next."""
PREVIEW_LAYOUTS = (("Growing_Liberty", "content_wave"), ("Yellow_Idea", "content_plain"))


def folder_for(root, design):
    return root / design["kind"] / f"{design['items']} items"


def render(deck, out_dir, names):
    """Render a deck to one PNG per slide, named in slide order."""
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["soffice", "--headless", "--convert-to", "pdf", "--outdir", work, str(deck)], capture_output=True, check=False)
        pdf = next(Path(work).glob("*.pdf"), None)
        if pdf is None:
            raise RuntimeError(f"could not render {deck}")
        subprocess.run(["pdftoppm", "-png", "-scale-to-x", str(WIDTH), "-scale-to-y", "-1", str(pdf), f"{work}/p"], check=True)
        pages = sorted(Path(work).glob("p-*.png"), key=lambda p: int(p.stem.split("-")[-1]))
        for page, target in zip(pages, names):
            if target is None:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(page, target)


def export_designs(library, out_root, skip=()):
    """Fill every design of a library with sample text and render one picture per design."""
    designs = [d for d in json.loads((library / "manifest.json").read_text(encoding="utf8")) if d["id"] not in skip]
    by_kind = {}
    for design in designs:
        by_kind.setdefault(design["kind"], []).append(design)
    exported, missing = 0, []
    for kind, group in sorted(by_kind.items()):
        for theme, layout in PREVIEW_LAYOUTS:
            group = render_group(library, out_root, kind, group, theme, layout)
            if not group:
                break
        exported += len(by_kind[kind]) - len(group)
        missing += [d["id"] for d in group]
    return exported, missing


def render_group(library, out_root, kind, group, theme, layout):
    """Render the designs that fit on this layout; return the ones that did not."""
    slides = [{"layout": layout, "title": f"{kind} · {d['items']} items",
               "infographic": {"kind": kind, "design": d["id"], "items": sample_items(d["items"], False), "centre": "Admissions"}}
              for d in group]
    builder = Builder(load_theme(theme, THEMES), THEMES, library)
    builder.build(slides)
    failed = {int(p.split(":")[0].split()[1]) for p in builder.problems}
    with tempfile.TemporaryDirectory() as work:
        deck = Path(work) / f"{kind}.pptx"
        builder.presentation.save(deck)
        names = [None if n in failed else folder_for(out_root, d) / f"{d['id']}.png" for n, d in enumerate(group, 1)]
        render(deck, out_root, names)
    return [d for n, d in enumerate(group, 1) if n in failed]


def export_themes(out_root):
    count = 0
    for path in sorted(THEMES.glob("*.json")):
        theme = json.loads(path.read_text(encoding="utf8"))
        slides, names = [], []
        for name, layout in theme["layouts"].items():
            role = layout.get("role", "content")
            spec = {"layout": name, "title": f"{theme['name']} · {name}"}
            if role == "content":
                spec["bullets"] = ["A first point about the topic", "A second point with a little more detail", "A third point"]
            else:
                spec["subtitle"] = "A subtitle line"
            slides.append(spec)
            names.append(out_root / theme["name"] / f"{name}.png")
        builder = Builder(theme, THEMES)
        builder.build(slides)
        with tempfile.TemporaryDirectory() as work:
            deck = Path(work) / "theme.pptx"
            builder.presentation.save(deck)
            render(deck, out_root, names)
        count += len(names)
    return count


def export(curate, catalogue):
    curate = Path(curate)
    if curate.exists():
        raise SystemExit(f"{curate} exists: move it away first, so no choices in it are lost")
    kept, missing = export_designs(LIBRARY, curate / "designs" / "kept")
    if missing:
        raise SystemExit(f"shipped designs that could not be previewed, so apply would drop them: {', '.join(missing)}")
    shipped = {d["id"] for d in json.loads((LIBRARY / "manifest.json").read_text(encoding="utf8"))}
    with tempfile.TemporaryDirectory() as work:
        library_build.build(catalogue, Path(work), None, CANDIDATE_KINDS)
        candidates, _ = export_designs(Path(work), curate / "designs" / "candidates", skip=shipped)
    layouts = export_themes(curate / "themes")
    export_all(curate, catalogue)
    (curate / "exported.json").write_text(json.dumps({
        "designs": sorted(shipped),
        "themes": {p.stem: list(json.loads(p.read_text(encoding="utf8"))["layouts"]) for p in sorted(THEMES.glob("*.json"))},
    }, indent=1), encoding="utf8")
    print(f"exported {kept} shipped designs, {candidates} candidates and {layouts} theme layouts to {curate}")


def export_all(curate, catalogue):
    """Every indexed slide, grouped by deck and named by id, linked from the thumbnails (no copies)."""
    thumbs = Path(catalogue).parent / "thumbs"
    root = Path(curate) / "designs" / "all"
    count = 0
    for line in Path(catalogue).read_text(encoding="utf8").splitlines():
        row = json.loads(line)
        source = thumbs / row["deck"] / f"{row['slide']:03d}.png"
        if not source.exists():
            continue
        target = root / f"{row['pack']} - {row['topic']}" / f"{row['id'].replace('-powerpoint-infographics', '')}.png"
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            try:
                target.hardlink_to(source)
            except OSError:
                shutil.copyfile(source, target)
        count += 1
    print(f"linked {count} slides into {root}")


def kept_picks(curate):
    picks = []
    for png in sorted((Path(curate) / "designs" / "kept").glob("*/*/*.png")):
        kind = png.parent.parent.name
        picks.append({"id": png.stem, "kind": kind})
    return picks


def report_gaps(manifest):
    counts = Counter((d["kind"], d["items"]) for d in manifest)
    return [f"{kind} with {n} items has only {c} design" for (kind, n), c in sorted(counts.items()) if c < 2]


def apply_designs(curate, catalogue):
    picks = kept_picks(curate)
    old = {p["id"] for p in json.loads(PICKS.read_text(encoding="utf8"))}
    new = {p["id"] for p in picks}
    PICKS.write_text(json.dumps(picks, indent=1) + "\n", encoding="utf8")
    if LIBRARY.exists():
        for stale in LIBRARY.glob("*.pptx"):
            stale.unlink()
    manifest, _, reasons = library_build.build(catalogue, LIBRARY, str(PICKS))
    prepared = {d["id"] for d in manifest}
    for pick in picks:
        if pick["id"] not in prepared and not any(r.startswith(pick["id"]) for r in reasons):
            reasons.append(f"{pick['id']}: not found in the catalogue")
    print(f"designs: {len(new)} kept ({len(new - old)} added, {len(old - new)} dropped)")
    if reasons:
        print("  could not prepare: " + "; ".join(reasons))
    for gap in report_gaps(json.loads((LIBRARY / "manifest.json").read_text(encoding="utf8"))):
        print(f"  gap: {gap}")


def apply_themes(curate):
    config_path = THEME_TOOLS / "config.json"
    config = json.loads(config_path.read_text(encoding="utf8"))
    themes_dir = Path(curate) / "themes"
    for path in sorted(THEMES.glob("*.json")):
        theme = json.loads(path.read_text(encoding="utf8"))
        name = theme["name"]
        folder = themes_dir / name
        if not folder.exists():
            path.unlink()
            (THEMES / theme["file"]).unlink(missing_ok=True)
            config.pop(name, None)
            print(f"theme {name}: removed")
            continue
        keep = {png.stem for png in folder.glob("*.png")}
        dropped = [layout for layout in theme["layouts"] if layout not in keep]
        if not dropped:
            continue
        theme["layouts"] = {k: v for k, v in theme["layouts"].items() if k in keep}
        config[name]["layouts"] = {k: v for k, v in config[name]["layouts"].items() if v["name"] in keep}
        fallback = "content" if "content" in keep else next((k for k, v in theme["layouts"].items() if v.get("role", "content") == "content"), None)
        theme["aliases"] = {alias: (target if target in keep else (fallback if alias not in ("cover", "section", "closing") else "cover"))
                            for alias, target in theme.get("aliases", {}).items()}
        theme["variants"] = {k: [v for v in names if v in keep] for k, names in theme.get("variants", {}).items()}
        theme["variants"] = {k: v for k, v in theme["variants"].items() if v}
        path.write_text(json.dumps(theme, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
        subprocess.run([sys.executable, "-I", str(THEME_TOOLS / "clean.py"), str(THEME_TOOLS / "sources" / f"{name}.pptx"),
                        str(config_path), str(THEMES / f"{name}.pptx"), str(THEMES)], check=True, capture_output=True)
        print(f"theme {name}: dropped {', '.join(dropped)}")
        roles = {v.get("role", "content") for v in theme["layouts"].values()}
        if "cover" not in roles or "content" not in roles:
            print(f"  gap: {name} needs a cover and a content layout")
    config_path.write_text("{\n" + ",\n".join(
        f'  "{k}": {{\n    "layouts": {{\n' + ",\n".join(f'      "{lk}": {json.dumps(lv)}' for lk, lv in v["layouts"].items()) + "\n    }\n  }"
        for k, v in config.items()) + "\n}\n", encoding="utf8")


def main(argv):
    if len(argv) != 3 or argv[0] not in ("export", "apply", "all"):
        print(__doc__)
        return 1
    command, curate, catalogue = argv
    if command == "export":
        export(curate, catalogue)
    elif command == "all":
        export_all(curate, catalogue)
    else:
        apply_designs(curate, catalogue)
        apply_themes(curate)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
