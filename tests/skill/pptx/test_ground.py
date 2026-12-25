"""Checks for the tinted ground, the artwork echo and the full-colour pages."""
import json
import os
import re
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.oxml.ns import qn

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
sys.path.insert(0, str(SCRIPTS))
PALETTES = json.loads((SCRIPTS / 'palettes.json').read_text())
ARTWORKS = ['rings', 'ribbons', 'tiles', 'honeycomb', 'facets', 'leaves', 'arches', 'columns', 'network', 'halftone', 'waves', 'hills']
WORDS = 'Department teams gather every source file and check the licence terms'
LIST = {'type': 'list', 'items': [['Access', WORDS], ['Speed', WORDS], ['Support', WORDS]]}
CARDS = {'type': 'cards', 'items': [['Lead', WORDS], ['Curate', WORDS], ['Build', WORDS]]}
METRICS = {'type': 'metrics', 'items': [['94%', 'of campuses'], ['3,400', 'active staff']]}
BARS = {'type': 'bars', 'series': 'Users', 'items': [{'label': 'Khulna', 'value': 6}, {'label': 'Dhaka', 'value': 9}]}
COVER = {'title': 'Service review', 'cover': {'subtitle': 'What changed'}}

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs',
)


def build(folder, pages, cover='rings-light', palette='harbour', extra=None):
    (folder / 'pages').mkdir(parents=True, exist_ok=True)
    pages = [{'title': f'Slide {i}', **page} for i, page in enumerate(pages, 1)]
    titles = [page['title'] for page in pages]
    (folder / 'look.json').write_text(json.dumps([{'titles': titles, 'palette': palette, 'cover': cover}]))
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], 'figures': False, 'designs': False, 'slides': [{'title': title} for title in titles], **(extra or {})}))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    result = subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    return Presentation(folder / 'deck.pptx')


def stops(slide):
    ground = slide._element.find(f"{qn('p:cSld')}/{qn('p:bg')}")
    return [color.get('val') for color in ground.iter(qn('a:srgbClr'))]


def grounds(deck, palette='harbour'):
    dark = PALETTES[palette]['colors']['dark']
    return ['dark' if stops(slide)[0] == dark else 'light' for slide in deck.slides]


def artwork(slide):
    return [shape for shape in slide.shapes if shape.name == 'Artwork']


def outline_points(shape):
    path = shape._element.find('.//' + qn('a:path'))
    across, down = shape.width / int(path.get('w')), shape.height / int(path.get('h'))
    return [(shape.left + int(p.get('x')) * across, shape.top + int(p.get('y')) * down) for p in path.iter(qn('a:pt'))]


def drawn_width(shape):
    from check_layout import resolve_font, text_width_emu

    run = shape.text_frame.paragraphs[0].runs[0]
    return text_width_emu(shape.text_frame.text, resolve_font(run.font.name, run.font.bold, False), run.font.size.pt)


def node(script):
    return json.loads(subprocess.run(['node', '-e', script], cwd=SCRIPTS, capture_output=True, text=True, check=True).stdout)


def test_text_reads_on_the_tint_of_every_palette():
    low = node("""
      const { contrast } = require('./colors'); const { lightGround, echoTones } = require('./ground');
      const low = [];
      for (const [name, { colors }] of Object.entries(require('./palettes.json'))) {
        const light = lightGround({ white: 'FFFFFF', ...colors });
        for (const [front, least] of [['ink', 7], ['muted', 4.5], ['primary', 4.5]]) if (contrast(light[front], light.page) < least) low.push([name, front]);
        if (light.page === colors.paper || light.surface !== colors.paper) low.push([name, 'ground']);
        if (contrast(colors.ink, echoTones(light, false).mid) < 4.5) low.push([name, 'foot']);
        if (contrast('FFFFFF', echoTones({ white: 'FFFFFF', ...colors }, true).mid) < 4.5) low.push([name, 'dark foot']);
      }
      console.log(JSON.stringify(low));""")
    assert low == []


@pytest.mark.parametrize('ground', ['light', 'dark'])
def test_the_artwork_echo_stays_off_the_text_and_inside_the_slide(tmp_path, ground):
    long_title = 'A long title that runs to two lines because it states the whole point of the slide in full'
    pages = [COVER, {'flow': [LIST]}, {'title': long_title, 'flow': [LIST]}, {'flow': [BARS]}, {'flow': [CARDS, {'type': 'text', 'text': WORDS}]}, {'flow': [METRICS]}]

    def one(name):
        deck = build(tmp_path / name, pages, f'{name}-{ground}')
        slides = list(deck.slides)[1:]
        assert sum(bool(artwork(slide)) for slide in slides) >= 4, name
        for slide in slides:
            assert len(artwork(slide)) <= 4, name
            shapes = list(slide.shapes)
            cards = [s for s in shapes if not s.has_text_frame or not s.text_frame.text.strip()]
            for x, y in (point for art in artwork(slide) for point in outline_points(art)):
                assert -9 <= x <= deck.slide_width + 9 and -9 <= y <= deck.slide_height + 9, name
                for text in (s for s in shapes if s.has_text_frame and len(s.text_frame.text.strip()) > 3 and s.text_frame.text != long_title):
                    inside = text.left < x < text.left + min(text.width, drawn_width(text)) and text.top < y < text.top + text.height
                    on_card = any(c.name != 'Artwork' and c.left <= text.left and c.top <= text.top and c.left + c.width >= text.left + text.width - 9 for c in cards)
                    assert not inside or on_card, (name, text.text_frame.text)
        report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(tmp_path / name / 'deck.pptx')], capture_output=True, text=True)
        assert report.returncode == 0, (name, report.stdout)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, ARTWORKS))


def test_a_title_that_fills_the_line_is_not_drawn_over(tmp_path):
    title = 'A long title that runs to two lines because it states the whole point of the slide in full'
    slide = build(tmp_path, [{'title': title, 'flow': [LIST]}], 'network-light', 'slate').slides[0]
    heading = next(s for s in slide.shapes if s.has_text_frame and s.text_frame.text == title)
    assert not [1 for art in artwork(slide) for x, y in outline_points(art) if x < heading.left + heading.width and heading.top < y < heading.top + heading.height]


def test_pages_are_tinted_with_white_cards_and_so_is_the_master(tmp_path):
    deck = build(tmp_path, [COVER, {'flow': [CARDS]}])
    first, last = stops(deck.slides[1])
    assert first != last and 'FFFFFF' not in (first, last)
    assert 'FFFFFF' in [fill.get('val') for shape in deck.slides[1].shapes for fill in shape._element.findall(f"{qn('p:spPr')}/{qn('a:solidFill')}/{qn('a:srgbClr')}")]
    assert [color.get('val') for color in deck.slide_master._element.find(f"{qn('p:cSld')}/{qn('p:bg')}").iter(qn('a:srgbClr'))] == [first, last]


def test_the_references_slide_has_the_artwork_too(tmp_path):
    source = {'id': 'a', 'title': 'Generative AI use and misuse call for assessment reform across all of higher education in many countries and in every subject', 'publisher': 'Science', 'url': 'https://example.org/a'}
    deck = build(tmp_path, [{'flow': [{'type': 'text', 'text': 'Salt is spreading [@a].'}]}], 'tiles-light', extra={'references': [source]})
    assert len(deck.slides) == 2 and artwork(deck.slides[1])


def test_plain_pages_stay_white_without_artwork(tmp_path):
    deck = build(tmp_path, [COVER, {'flow': [METRICS]}, {'flow': [LIST]}, {'flow': [CARDS]}, {'flow': [LIST]}], extra={'pages': 'plain'})
    for slide in list(deck.slides)[1:]:
        assert stops(slide) == ['FFFFFF'] and not artwork(slide)


def test_the_closing_page_and_one_in_the_middle_take_the_dark_ground(tmp_path):
    pages = [COVER, {'flow': [LIST]}, {'flow': [METRICS]}, {'flow': [BARS]}, {'flow': [CARDS]}, {'flow': [LIST]}]
    assert grounds(build(tmp_path / 'a', pages)) == ['light', 'light', 'dark', 'light', 'light', 'dark']
    assert grounds(build(tmp_path / 'b', pages[:3])) == ['light'] * 3


def test_dark_pages_never_touch_and_never_hold_a_chart(tmp_path):
    pages = [COVER, {'flow': [METRICS]}, {'flow': [METRICS]}, {'flow': [METRICS]}, *[{'flow': [CARDS]}] * 6, {'flow': [BARS]}]
    for cover in ('rings-dark', 'rings-light'):
        found = grounds(build(tmp_path / cover, pages, cover))
        found[0] = cover.split('-')[1]
        assert not re.search('dark dark', ' '.join(found)), found
        assert found[-1] == 'light' and 2 <= found[1:].count('dark') <= 3, found


def test_a_background_the_page_names_is_kept(tmp_path):
    pages = [COVER, {'flow': [LIST]}, {'flow': [METRICS], 'background': 'paper'}, {'flow': [LIST], 'background': 'dark'}, {'flow': [LIST]}, {'flow': [LIST], 'background': 'paper'}]
    assert grounds(build(tmp_path, pages)) == ['light', 'light', 'light', 'dark', 'light', 'light']


def test_infographic_text_is_judged_against_the_tint():
    from infographic import Measure, contrast
    from lxml import etree

    colors = {**PALETTES['harbour']['colors']}
    ground = 'DDE9EE'
    faint = next(f'{v:02X}' * 3 for v in range(255, 0, -1) if contrast(f'{v:02X}' * 3, 'FFFFFF') >= 4.5)
    for given, kept in ((None, True), (ground, False)):
        rpr = etree.fromstring(f'<a:rPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:solidFill><a:srgbClr val="{faint}"/></a:solidFill></a:rPr>')
        Measure('Calibri', [colors['primary']] * 6, colors['ink'], colors['paper'], 12, colors, given).on_background(rpr, ['accent1', 0, 255], 12, False)
        assert (rpr[0][0].get('val') == faint) is kept
