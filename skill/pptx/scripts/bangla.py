"""Put Bangla text in a font that draws it, following the Nikosh policy.

    python3 bangla.py deck.pptx [--check]

A run that holds Bangla letters and names a font the sandbox cannot draw Bangla with (a Windows
font such as Nirmala UI, Vrinda or Shonar Bangla, or a Latin-only font such as Arial) gets Nikosh
in its Latin, East Asian and complex-script slots and the bn-BD language. A run already in an
installed Bangla font (SolaimanLipi, Kalpurush, Hind Siliguri, ...) keeps it. The theme's
Bengali script font, used where a run names no font, is set the same way.

Prints one line: what was changed, or "bangla: clean". With --check nothing is written and the
exit code is 2 when something would change. See kb/decisions/bangla-nikosh-font-policy.md.
"""

import re
import subprocess
import sys
import zipfile
from functools import lru_cache
from pathlib import Path

NIKOSH = "Nikosh"
BANGLA = re.compile(r"[ঀ-৿]")
RUN = re.compile(r"<a:r>(.*?)</a:r>", re.S)
RPR = re.compile(r"<a:rPr\b[^>]*?(?:/>|>.*?</a:rPr>)", re.S)
FACE = re.compile(r'<a:(latin|ea|cs) typeface="([^"]*)"[^>]*/>')
THEME_BENG = re.compile(r'(<a:font script="Beng" typeface=")([^"]*)(")')


@lru_cache(maxsize=1)
def bangla_families():
    """Installed families with Bangla coverage, as fontconfig reports them."""
    try:
        out = subprocess.run(["fc-list", ":lang=bn", "family"], capture_output=True, text=True, timeout=30).stdout
    except (OSError, subprocess.TimeoutExpired):
        return frozenset({NIKOSH})
    names = {name.strip() for line in out.splitlines() for name in line.split(",") if name.strip()}
    return frozenset(names | {NIKOSH})


def draws_bangla(face):
    return face in bangla_families()


def fix_rpr(rpr):
    """Return the run properties with Nikosh in every font slot and bn-BD, keeping other settings."""
    body = FACE.sub("", rpr)
    faces = f'<a:latin typeface="{NIKOSH}"/><a:ea typeface="{NIKOSH}"/><a:cs typeface="{NIKOSH}"/>'
    if re.search(r'\blang="[^"]*"', body):
        body = re.sub(r'\blang="[^"]*"', 'lang="bn-BD"', body, count=1)
    else:
        body = body.replace("<a:rPr", '<a:rPr lang="bn-BD"', 1)
    if body.endswith("/>"):
        return body[:-2] + ">" + faces + "</a:rPr>"
    # Font slots come after fills and effects and before hyperlinks and extensions in CT_TextCharacterProperties.
    for tag in ("<a:hlinkClick", "<a:hlinkMouseOver", "<a:rtl", "<a:extLst", "</a:rPr>"):
        at = body.find(tag)
        if at >= 0:
            return body[:at] + faces + body[at:]
    return body


def fix_slide(xml):
    """Return (new xml, fonts replaced) for one slide or chart part."""
    replaced = set()

    def run(match):
        inner = match.group(1)
        text = "".join(re.findall(r"<a:t>(.*?)</a:t>", inner, re.S))
        if not BANGLA.search(text):
            return match.group(0)
        rpr = RPR.search(inner)
        faces = dict(FACE.findall(rpr.group(0))) if rpr else {}
        face = faces.get("cs") or faces.get("latin")
        if face is None or face.startswith("+") or draws_bangla(face):
            return match.group(0)
        replaced.add(face)
        new = fix_rpr(rpr.group(0))
        return f"<a:r>{inner[:rpr.start()]}{new}{inner[rpr.end():]}</a:r>"

    return RUN.sub(run, xml), replaced


def process(deck, write):
    with zipfile.ZipFile(deck) as source:
        parts = {info.filename: source.read(info.filename) for info in source.infolist()}
        infos = source.infolist()
    replaced, has_bangla, changed = set(), False, {}
    for name, data in parts.items():
        if not re.match(r"ppt/(slides/slide|charts/chart|notesSlides/notesSlide)\d+\.xml$", name):
            continue
        xml = data.decode("utf-8")
        has_bangla = has_bangla or bool(BANGLA.search(xml))
        new, fonts = fix_slide(xml)
        if fonts:
            replaced |= fonts
            changed[name] = new.encode("utf-8")
    if has_bangla:
        for name, data in parts.items():
            if not re.match(r"ppt/theme/theme\d+\.xml$", name):
                continue
            xml = data.decode("utf-8")
            faces = {m.group(2) for m in THEME_BENG.finditer(xml)} - {NIKOSH}
            bad = {face for face in faces if not draws_bangla(face)}
            if bad:
                replaced |= {f"{face} (theme)" for face in bad}
                changed[name] = THEME_BENG.sub(lambda m: m.group(1) + (NIKOSH if m.group(2) in bad else m.group(2)) + m.group(3), xml).encode("utf-8")
    if write and changed:
        tmp = deck.with_suffix(".bangla.tmp")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as target:
            for info in infos:
                target.writestr(info, changed.get(info.filename, parts[info.filename]))
        tmp.replace(deck)
    return sorted(replaced)


def main(argv):
    if not argv or argv[0].startswith("-"):
        print(__doc__.strip().splitlines()[2].strip())
        return 1
    deck, check = Path(argv[0]), "--check" in argv
    replaced = process(deck, write=not check)
    if not replaced:
        print("bangla: clean")
        return 0
    verb = "would set" if check else "set"
    print(f"bangla: {verb} Bangla text in Nikosh (was {', '.join(replaced)})")
    return 2 if check else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
