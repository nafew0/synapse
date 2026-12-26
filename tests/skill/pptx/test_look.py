"""Checks for the look compose.js gives a deck: colours, covers, and text that stays inside its shape."""
import json
import os
import re
import shutil
import subprocess
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.oxml.ns import qn

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
sys.path.insert(0, str(SCRIPTS))
PALETTES = json.loads((SCRIPTS / 'palettes.json').read_text())
MANIFEST = json.loads((SCRIPTS.parent / 'infographics' / 'manifest.json').read_text())
FAMILIES = {'blue', 'teal', 'green', 'yellow', 'orange', 'brown', 'red', 'pink', 'purple', 'grey'}
LONG_TITLE = {
    'en': 'Protecting every campus network in the country from the attacks people meet each day',
    'bn': 'গবেষণা তথ্য ব্যবস্থাপনা: বিশ্ববিদ্যালয় শিক্ষক ও গবেষকদের জন্য পূর্ণাঙ্গ নির্দেশিকা',
}
PLACED = {'title': 'One idea', 'heading': {'box': [0.8, 0.6, 11, 1]}}

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs')


def build(folder, pages, **outline):
    (folder / 'pages').mkdir(parents=True, exist_ok=True)
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], 'slides': [{'title': page['title']} for page in pages], **outline}))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    return subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')], capture_output=True, text=True)


def cover_page(title='Admissions 2027'):
    return {'title': title, 'cover': {'subtitle': 'For applicants', 'detail': 'Admissions office'}}


def palette_of(folder):
    return Presentation(folder / 'deck.pptx').core_properties.subject.split('palette ')[1]


def deck_with(folder, titles, **outline):
    result = build(folder, [cover_page(titles[0]), *({'title': t, 'flow': [{'type': 'cards', 'items': [['One', 'First.'], ['Two', 'Second.']]}]} for t in titles[1:])], **outline)
    assert result.returncode == 0, result.stderr
    return palette_of(folder)


def channels(color):
    return [int(color[i:i + 2], 16) / 255 for i in (0, 2, 4)]


def contrast(a, b):
    def luminance(color):
        r, g, b = (c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels(color))
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)


def test_colour_sets_are_many_readable_and_spread_over_the_colour_wheel():
    assert len(PALETTES) >= 60
    families = Counter(pack['family'] for pack in PALETTES.values())
    assert set(families) == FAMILIES
    assert max(families.values()) <= len(PALETTES) * 0.2
    assert len({(p['colors']['dark'], p['colors']['primary'], p['colors']['accent']) for p in PALETTES.values()}) == len(PALETTES)
    for name, pack in PALETTES.items():
        colors = pack['colors']
        for front, back, least in (('paper', 'dark', 7), ('ink', 'paper', 7), ('ink', 'surface', 7), ('primary', 'paper', 4.5),
                                   ('muted', 'paper', 4.5), ('secondary', 'dark', 4.5), ('accent', 'dark', 3)):
            assert contrast(colors[front], colors[back]) >= least, (name, front, back)


def test_the_same_request_from_different_people_gets_different_looks(tmp_path):
    with ThreadPoolExecutor(4) as pool:
        picked = list(pool.map(lambda n: deck_with(tmp_path / str(n), ['Admissions 2027', 'Who can apply']), range(16)))
    # 16 random draws from 60 land on fewer than 9 different ones about once in 10 million runs.
    assert len(set(picked)) >= 9, picked


def test_a_deck_keeps_its_look_when_rebuilt_or_edited_and_the_next_deck_differs(tmp_path):
    titles = ['Admissions 2027', 'Who can apply', 'How to apply', 'Contact']
    first = deck_with(tmp_path, titles)
    assert deck_with(tmp_path, titles) == first
    assert deck_with(tmp_path, [*titles[:2], 'Fees and waivers', titles[3]]) == first
    seen = [first]
    for topic in ('Library hours', 'Network upgrade', 'Budget review', 'Sports week'):
        seen.append(deck_with(tmp_path, [topic, f'{topic} in detail']))
    assert len({PALETTES[name]['family'] for name in seen}) == len(seen), seen


def test_a_colour_the_user_asks_for_is_used_and_new_draws_again(tmp_path):
    titles = ['Admissions 2027', 'Who can apply']
    assert PALETTES[deck_with(tmp_path, titles, palette='green')]['family'] == 'green'
    kept = deck_with(tmp_path, titles)
    assert PALETTES[kept]['family'] == 'green'
    assert PALETTES[deck_with(tmp_path, titles, palette='navy')]['family'] == 'blue'
    redrawn = deck_with(tmp_path, titles, palette='new')
    assert PALETTES[redrawn]['family'] != 'blue'
    assert deck_with(tmp_path, titles, palette='new') == redrawn


def test_an_unknown_colour_is_noted_and_the_deck_still_builds(tmp_path):
    result = build(tmp_path, [cover_page()], palette='sparkly')
    assert result.returncode == 0
    assert 'palette "sparkly" is not a colour family' in result.stdout


def test_a_damaged_look_file_is_ignored(tmp_path):
    (tmp_path / 'look.json').write_text('{"half": ')
    assert build(tmp_path, [cover_page()]).returncode == 0


def covers():
    done = subprocess.run(['node', '-p', "JSON.stringify(require('./cover').covers)"], cwd=SCRIPTS, capture_output=True, text=True)
    return json.loads(done.stdout) if done.returncode == 0 else []


@pytest.mark.parametrize('lang', ['en', 'bn'])
def test_every_cover_keeps_its_artwork_on_the_slide_and_off_the_text(tmp_path, lang):
    page = cover_page(LONG_TITLE[lang])

    def one(cover):
        folder = tmp_path / cover
        folder.mkdir()
        (folder / 'look.json').write_text(json.dumps([{'titles': [page['title']], 'palette': 'harbour', 'cover': cover}]))
        result = build(folder, [page])
        assert result.returncode == 0, (cover, result.stderr)
        deck = Presentation(folder / 'deck.pptx')
        shapes = list(deck.slides[0].shapes)
        art = [s for s in shapes if s.name == 'Artwork']
        texts = [s for s in shapes if s.has_text_frame and s.text_frame.text.strip()]
        assert len(art) >= 4 and len(texts) == 3, cover
        for s in art:
            assert s.left >= 0 and s.top >= 0 and s.left + s.width <= deck.slide_width + 9 and s.top + s.height <= deck.slide_height + 9, cover
            for t in texts:
                assert s.left >= t.left + t.width or s.top >= t.top + t.height, (cover, t.text_frame.text)
        report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(folder / 'deck.pptx')], capture_output=True, text=True)
        assert report.returncode == 0, (cover, report.stdout)

    names = covers()
    assert len(names) == 24
    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, names))


def test_a_cover_with_a_source_keeps_clear_of_foot_artwork(tmp_path):
    (tmp_path / 'look.json').write_text(json.dumps([{'titles': ['Admissions 2027'], 'palette': 'harbour', 'cover': 'waves-dark'}]))
    assert build(tmp_path, [{**cover_page(), 'source': 'Source: admissions office, 2026'}]).returncode == 0
    slide = Presentation(tmp_path / 'deck.pptx').slides[0]
    source = next(s for s in slide.shapes if s.has_text_frame and s.text_frame.text.startswith('Source'))
    assert all(s.left >= source.left + source.width for s in slide.shapes if s.name == 'Artwork')


def test_dark_slides_shade_between_two_colours_that_both_carry_white_text(tmp_path):
    slide = {**PLACED, 'background': 'dark', 'elements': [{'type': 'text', 'box': [0.8, 3, 8, 1], 'text': 'Said once.'}]}

    def one(name):
        assert build(tmp_path / name, [slide], palette=name).returncode == 0
        stops = [color.get('val') for stop in Presentation(tmp_path / name / 'deck.pptx').slides[0]._element.iter(qn('a:gs')) for color in stop]
        assert len(stops) == 2 and all(contrast('FFFFFF', stop) >= 7 for stop in stops), (name, stops)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, PALETTES))


def test_placed_text_shrinks_to_fit_its_box(tmp_path):
    text = 'Every department gets the same service, whatever its size'
    page = {**PLACED, 'elements': [{'type': 'text', 'role': 'subhead', 'box': [0.8, 2, 4, 0.72], 'text': text}]}
    assert build(tmp_path, [page]).returncode == 0
    run = next(r for s in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if s.has_text_frame
               for p in s.text_frame.paragraphs for r in p.runs if r.text == text)
    assert 13 <= run.font.size.pt < 22
    report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(tmp_path / 'deck.pptx')], capture_output=True, text=True)
    assert report.returncode == 0, report.stdout


@pytest.mark.parametrize(('elements', 'message'), [
    ([{'type': 'text', 'box': [0.8, 2, 2, 0.3], 'text': 'Far too many words for a box this small to hold'}], 'does not fit its 2 × 0.3 in box'),
    ([{'type': 'card', 'box': [0.8, 2, 2, 0.8], 'heading': 'A heading', 'body': 'Far too many words for a card this small to hold.'}], "card's text does not fit"),
    ([{'type': 'rect', 'box': [1, 2, 3, 1], 'color': 'dark'}, {'type': 'text', 'box': [2, 2.2, 6, 0.6], 'text': 'Half on the panel and half off it, which reads badly'}], 'hangs over the edge of the shape'),
])
def test_placed_text_that_cannot_fit_is_named(tmp_path, elements, message):
    result = build(tmp_path, [{**PLACED, 'elements': elements}])
    assert result.returncode == 2
    assert message in result.stderr and 'Page 1' in result.stderr


def test_placed_text_inside_a_panel_is_fine(tmp_path):
    page = {**PLACED, 'elements': [{'type': 'rect', 'box': [1, 2, 6, 2], 'color': 'dark'}, {'type': 'text', 'box': [1.3, 2.3, 5.4, 1.4], 'text': 'Inside.'}]}
    assert build(tmp_path, [page]).returncode == 0


def test_every_shipped_design_has_a_safe_box_and_a_background_for_each_text():
    usable = [design for design in MANIFEST if 'unsafe' not in design]
    assert len(usable) >= 90
    kinds = {design['kind'] for design in usable}
    assert kinds == {design['kind'] for design in MANIFEST}
    for design in usable:
        assert sorted(design.get('order', [1])) == list(range(1, len(design.get('order', [1])) + 1))
        for key, text in design['texts'].items():
            assert len(text['back']) == 3, (design['id'], key)
            if re.fullmatch(r'slot:item\d+\.(head|body|text|value|date)', key):
                x, y, w, h = text['box']
                assert w > 0.35 and h > 0.15 and x >= 0 and y >= 0 and x + w <= 13.34 and y + h <= 7.5, (design['id'], key)


@pytest.mark.parametrize('lang', ['en', 'bn'])
def test_design_text_stays_in_its_safe_box_at_one_size_per_role(lang):
    from infographic import SLOT, Area, Library, Measure, fill_all, fitted_size, place, shape_name, text_shapes
    from pptx.util import Inches

    words = {'en': ['Plan together', 'Agree the main questions first'], 'bn': ['যৌথ পরিকল্পনা', 'মূল প্রশ্নগুলো আগে ঠিক করা']}[lang]
    deck, library = Presentation(), Library()
    deck.slide_width, deck.slide_height = Inches(40 / 3), Inches(7.5)
    colors = PALETTES['solar']['colors']
    tools = Measure('Calibri', [colors['primary']] * 6, colors['ink'], colors['paper'], 12, colors)
    refused = []
    for design in library.designs:
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        items = [{'head': words[0], 'body': words[1], 'value': '94%', 'date': '2027'}] * design['items']
        elements, factor = place(slide, library, design, Area([0.65, 1.7, 12.03, 5.1]))
        if fill_all(elements, design, items, words[0], factor, tools):
            refused.append(design['id'])
            continue
        sizes = {}
        for shape in text_shapes(elements):
            match = SLOT.match(shape_name(shape))
            if not match or match.group(2) == 'number':
                continue
            runs = [(t.text, int(r.find(qn('a:rPr')).get('sz'))) for r in shape.iter(qn('a:r')) for t in r.iter(qn('a:t'))]
            sizes.setdefault(match.group(2), set()).update(size for _, size in runs)
            text = ''.join(part for part, _ in runs)
            assert fitted_size(shape, text, [(text, None)], elements, tools) is not None, design['id']
        assert all(len(found) == 1 for found in sizes.values()), (design['id'], sizes)
    assert len(refused) <= 3, refused
