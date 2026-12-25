"""Checks for the designs a new deck can draw: readable colours on every palette, clean pages, icons and fallbacks."""
import json
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from pptx import Presentation

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
PALETTES = json.loads((SCRIPTS / 'palettes.json').read_text())
STYLES = ['blocks', 'glow', 'editorial', 'midnight']
WORDS = {
    'en': ('Campus network', 'Sign in once and move between every campus without asking for a new password', 'Schools', 'Training'),
    'bn': ('ক্যাম্পাস নেটওয়ার্ক', 'একবার সাইন ইন করলেই নতুন পাসওয়ার্ড ছাড়া সব ক্যাম্পাসে সংযোগ পাওয়া যায়', 'বিদ্যালয়', 'প্রশিক্ষণ'),
}

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs')


def node(script):
    done = subprocess.run(['node', '-e', script], cwd=SCRIPTS, capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def build(folder, pages, env=None, **outline):
    (folder / 'pages').mkdir(parents=True, exist_ok=True)
    (folder / 'outline.json').write_text(json.dumps({'slides': [{'title': page['title']} for page in pages], **outline}))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    result = subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')],
                            capture_output=True, text=True, env={**os.environ, **(env or {})})
    assert result.returncode == 0, result.stderr
    return result.stdout


def mixed_deck(lang):
    head, detail, second, third = WORDS[lang]
    icons = ['wifi', 'school', 'presentation', 'money', 'calendar', 'phone']

    def points(count, text=detail):
        return [{'head': [head, second, third][i % 3], 'detail': text, 'icon': icons[i]} for i in range(count)]
    return [
        {'title': head, 'cover': {'subtitle': detail, 'detail': second}},
        {'title': f'{head} 2', 'flow': [{'type': 'metrics', 'items': [['68,362 Mbps', detail], ['1.056 million', second], ['30%', third]]}]},
        {'title': f'{head}: {detail}', 'flow': [{'type': 'cards', 'items': points(3)}, {'type': 'note', 'text': detail}]},
        {'title': f'{head} 4', 'flow': [{'type': 'cards', 'items': points(5)}]},
        {'title': f'{head} 5', 'columns': [
            {'width': 7, 'flow': [{'type': 'bars', 'series': second, 'items': [{'label': head, 'value': 48}, {'label': second, 'value': 12}, {'label': third, 'value': 7}]}]},
            {'width': 5, 'flow': [{'type': 'text', 'text': detail}]}]},
        {'title': f'{head} 6', 'flow': [{'type': 'compare', 'left': {'title': second, 'points': [detail, third]}, 'right': {'title': third, 'points': [detail, second]}}]},
        {'title': f'{head} 7', 'flow': [{'type': 'steps', 'items': [[f'{second} {i}', third] for i in range(7)]}]},
        {'title': f'{head} 8', 'flow': [{'type': 'table', 'header': [head, second], 'rows': [[third, detail], [second, detail]]}]},
        {'title': f'{head} 9', 'flow': [{'type': 'list', 'items': [[second, detail], [third, detail], [head, detail]]}]},
    ]


def layout_report(deck):
    return subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(deck)], capture_output=True, text=True).stdout


def shape_names(slide):
    return [shape.name for shape in slide.shapes]


def test_every_palette_reads_well_in_every_design():
    failures = node('''
      const { dress, styleNames } = require('./style'); const { contrast } = require('./colors'); const palettes = require('./palettes.json');
      const out = [];
      for (const [name, { colors }] of Object.entries(palettes)) for (const style of styleNames) {
        const design = dress(style, colors);
        for (const [ground, set] of Object.entries(design.sets)) {
          const check = (what, front, back, least) => { if (contrast(front, back) < least) out.push([name, style, ground, what, contrast(front, back).toFixed(2)]); };
          const ink = ['paper', 'light'].includes(ground) && !(design.dark && ground === 'paper') ? set.ink : 'FFFFFF';
          check('text', ink, set.page, 4.5);
          set.fills.forEach((fill, i) => { check('card text', ink, fill, 4.5); check('number', set.words[i], fill, 3); });
          check('solid card', 'FFFFFF', set.filled, 4.5);
        }
      }
      console.log(JSON.stringify(out));''')
    assert not failures, failures[:12]


@pytest.mark.parametrize('lang', ['en', 'bn'])
@pytest.mark.parametrize('style', STYLES)
def test_a_mixed_deck_is_clean_in_every_design(tmp_path, style, lang):
    names = sorted(PALETTES)[STYLES.index(style) + 4 * (lang == 'bn')::15]

    def one(palette):
        folder = tmp_path / palette
        out = build(folder, mixed_deck(lang), palette=palette, design=style)
        assert f'{style} style' in out
        assert layout_report(folder / 'deck.pptx').startswith('clean'), (palette, layout_report(folder / 'deck.pptx'))
        slides = Presentation(folder / 'deck.pptx').slides
        assert len(slides) == 9, 'a page was split'

    with ThreadPoolExecutor(3) as pool:
        list(pool.map(one, names))


def test_new_decks_draw_a_design_and_keep_it(tmp_path):
    pages = [{'title': 'Start', 'cover': {}}, {'title': 'Middle', 'flow': [{'type': 'list', 'items': [['One', 'First.'], ['Two', 'Second.']]}]}]
    build(tmp_path, pages)
    first = json.loads((tmp_path / 'look.json').read_text())
    assert first[0]['style'] in STYLES
    build(tmp_path, pages)
    assert json.loads((tmp_path / 'look.json').read_text()) == first
    for i in range(3):
        build(tmp_path, [{**page, 'title': f'{page["title"]} deck {i}'} for page in pages])
    assert {look['style'] for look in json.loads((tmp_path / 'look.json').read_text())} == set(STYLES)


def test_an_unknown_design_is_named_and_one_is_drawn(tmp_path):
    out = build(tmp_path, [{'title': 'Start', 'cover': {}}], design='neon')
    assert 'design "neon" is not one of blocks, glow, editorial, midnight' in out


def test_icons_are_drawn_when_every_card_has_one(tmp_path):
    def cards(*icons):
        return {'title': 'Kinds', 'flow': [{'type': 'cards', 'items': [{'head': 'ধরন', 'detail': 'বিবরণ', 'icon': icon} for icon in icons]}]}
    build(tmp_path / 'all', [cards('wifi', 'school', 'money')], design='blocks', palette='harbour')
    build(tmp_path / 'some', [cards('wifi', 'school', 'zzz')], design='blocks', palette='harbour')
    counts = [sum(name.startswith('Icon') for name in shape_names(Presentation(tmp_path / kind / 'deck.pptx').slides[0])) for kind in ('all', 'some')]
    assert counts == [3, 0]


def test_a_unit_does_not_shrink_its_number(tmp_path):
    build(tmp_path, [{'title': 'Reach', 'flow': [{'type': 'metrics', 'items': [['68,362 Mbps', 'Bandwidth'], ['146', 'Members'], ['7', 'Kinds']]}]}], design='blocks', palette='harbour')
    runs = [run for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.has_text_frame for p in shape.text_frame.paragraphs for run in p.runs]
    size = {run.text.strip(): run.font.size.pt for run in runs}
    assert size['68,362'] == size['146'] >= 36 and size['Mbps'] < size['68,362'] / 2


def test_brand_colours_are_kept(tmp_path):
    out = build(tmp_path, [{'title': 'One', 'flow': [{'type': 'cards', 'items': [['A', 'First.'], ['B', 'Second.']]}]}],
                design='blocks', style={'colors': {'primary': '0F7C80', 'surface': 'EFF6F5'}})
    assert 'note:' not in out
    fills = {str(shape.fill.fore_color.rgb) for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.shape_type == 1 and shape.fill.type == 1 and shape.fill.fore_color.type == 1}
    assert 'EFF6F5' in fills


def test_a_library_diagram_gets_a_light_page_in_a_dark_deck(tmp_path):
    items = [['Plan', 'Agree the questions'], ['Collect', 'Record at the shed'], ['Review', 'Check with the co-op'], ['Share', 'Publish the list']]
    build(tmp_path, [{'title': 'Loop', 'flow': [{'type': 'infographic', 'kind': 'cycle', 'items': items}]}], design='midnight', palette='harbour')
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')


@pytest.mark.parametrize('style', STYLES)
def test_a_deck_builds_without_sharp(tmp_path, style):
    block = tmp_path / 'block.js'
    block.write_text("const M = require('node:module'); const load = M._load; M._load = (name, ...rest) => { if (name === 'sharp') throw new Error('missing'); return load(name, ...rest); };")
    build(tmp_path, mixed_deck('en'), design=style, palette='harbour', env={'NODE_OPTIONS': f'--require {block}'})
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')
    assert not [shape for slide in Presentation(tmp_path / 'deck.pptx').slides for shape in slide.shapes if shape.name.startswith('Background picture')]


@pytest.mark.parametrize('style', STYLES)
def test_a_long_bangla_chart_caption_fits_its_box(tmp_path, style):
    caption = 'হাসপাতালে ভর্তি (জন): ২০২৩ ও ২০২৪-২০২৫ পূর্ণ বছর, ২০২৬ ৭ সেপ্টেম্বর পর্যন্ত। উৎস: BEACON'
    bars = {'type': 'bars', 'items': [{'label': str(2023 + i), 'value': 100 + i} for i in range(4)]}
    pages = [{'title': f'বছর {i}', 'flow': [{**bars, 'series': f'{caption[:len(caption) - 4 * i]} [@beacon]'}, {'type': 'text', 'text': 'গত বছরের তুলনায় কম।'}]} for i in range(10)]
    build(tmp_path, pages, design=style, palette='tangerine', figures=False, references=[{'id': 'beacon', 'title': 'Dengue report', 'publisher': 'BEACON'}])
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean'), layout_report(tmp_path / 'deck.pptx')


def test_a_number_with_a_bangla_unit_is_measured(tmp_path):
    build(tmp_path, [{'title': 'ক্ষমতা', 'flow': [{'type': 'metrics', 'items': [['1,200 মেগাওয়াট', 'মোট ক্ষমতা'], ['92%', 'বিদ্যুৎ সুবিধা'], ['7', 'বিভাগ']]}]}], design='blocks', palette='harbour')
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')
