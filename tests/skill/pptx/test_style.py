"""Checks for the designs a new deck can draw: readable colours on every palette, clean pages, icons and fallbacks."""
import colorsys
import json
import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.util import Inches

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
          check('solid card', set.onFilled, set.filled, 4.5);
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


def hues(deck):
    """Hue in degrees of every strong colour the slides' own shapes are filled with."""
    found = set()
    for slide in Presentation(deck).slides:
        for shape in slide.shapes:
            if not shape.shape_type == 1 or shape.fill.type != 1 or shape.fill.fore_color.type != 1:
                continue
            r, g, b = (part / 255 for part in shape.fill.fore_color.rgb)
            hue, _, saturation = colorsys.rgb_to_hls(r, g, b)
            if saturation > 0.25 and max(r, g, b) - min(r, g, b) > 0.08:
                found.add(round(hue * 360))
    return found


@pytest.mark.parametrize('palette', ['emerald', 'crimson-steel', 'harbour'])
def test_a_deck_keeps_to_one_colour_family(tmp_path, palette):
    build(tmp_path, mixed_deck('en')[1:], design='blocks', palette=palette, figures=False)
    accent = PALETTES[palette]['colors']['accent']
    r, g, b = (int(accent[i:i + 2], 16) / 255 for i in (0, 2, 4))
    glint = colorsys.rgb_to_hls(r, g, b)[0] * 360
    seen = sorted(hue for hue in hues(tmp_path / 'deck.pptx') if abs((hue - glint + 180) % 360 - 180) > 15)
    gaps = [(b - a) % 360 for a, b in zip(seen, seen[1:] + seen[:1])] or [360]
    assert seen and 360 - max(gaps) % 360 <= 45, seen


def chart_of(folder, items, **block):
    build(folder, [{'title': 'Trend', 'flow': [{'type': 'bars', 'series': 'Cases', 'items': items, **block}]}], design='blocks', palette='harbour')
    chart = next(shape.chart for shape in Presentation(folder / 'deck.pptx').slides[0].shapes if shape.has_chart)
    return chart, chart._chartSpace.xpath('.//c:barDir')[0].get('val')


def test_years_are_columns_and_categories_are_bars(tmp_path):
    years, way = chart_of(tmp_path / 'years', [{'label': str(2021 + i), 'value': 5 + i} for i in range(4)])
    assert way == 'col' and list(years.plots[0].categories) == ['2021', '2022', '2023', '2024']
    assert chart_of(tmp_path / 'bangla', [{'label': label, 'value': 5} for label in ('২০২১', '২০২২', '২০২৩')])[1] == 'col'
    assert chart_of(tmp_path / 'kinds', [{'label': label, 'value': 5} for label in ('Dhaka', 'Khulna', 'Sylhet')])[1] == 'bar'


def test_a_chart_highlights_the_bar_asked_for(tmp_path):
    chart, _ = chart_of(tmp_path, [{'label': str(2021 + i), 'value': 9 - i} for i in range(4)], highlight=4)
    colours = [point.xpath('.//a:srgbClr')[0].get('val') for point in chart._chartSpace.xpath('.//c:dPt')]
    assert len(colours) == 4 and colours[3] not in colours[:3] and len(set(colours[:3])) == 1


def test_the_highlighted_item_is_the_large_one(tmp_path):
    build(tmp_path, [{'title': 'Reach', 'flow': [{'type': 'metrics', 'highlight': 2, 'items': [['68%', 'Sites'], ['146', 'Members'], ['7', 'Kinds']]}]}], design='blocks', palette='harbour')
    size = {run.text.strip(): run.font.size.pt for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.has_text_frame for p in shape.text_frame.paragraphs for run in p.runs}
    assert size['146'] > 1.3 * size['68%'] == 1.3 * size['7']


@pytest.mark.parametrize('highlight', [0, 9, 'left'])
def test_an_unusable_highlight_is_ignored(tmp_path, highlight):
    items = [['68%', 'Sites'], ['146', 'Members'], ['7', 'Kinds']]
    build(tmp_path, [{'title': kind, 'flow': [{'type': kind, 'highlight': highlight, 'items': items}]} for kind in ('metrics', 'cards')], design='glow', palette='harbour')
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')


def test_a_picture_of_a_robot_needs_a_robot_in_the_subject():
    titles = node("""
      const { chooseFigure } = require('./topics');
      const pick = (about) => chooseFigure(about, '', 'seed', { used: new Set(), style: null })?.title ?? '';
      console.log(JSON.stringify([pick('engineers in a network operations centre'), pick('robot assistant')]));""")
    assert 'robot' not in titles[0].lower() and 'robot' in titles[1].lower()


@pytest.mark.parametrize('palette', ['emerald', 'crimson-steel', 'harbour', 'festival', 'yellow-idea', 'slate'])
def test_a_diagram_is_drawn_in_the_decks_own_colour(palette):
    accents = node(f"""
      const {{ dress }} = require('./style');
      const {{ contrast, lch }} = require('./colors');
      const deck = dress('blocks', require('./palettes.json')[{json.dumps(palette)}].colors);
      console.log(JSON.stringify(deck.accents.map((color) => ({{ hue: lch(color)[2], chroma: lch(color)[1], white: contrast('FFFFFF', color) }}))));""")
    assert len(accents) == 6 and all(one['white'] >= 2.95 for one in accents)
    lead = accents[0]['hue']
    assert all(abs((one['hue'] - lead + 180) % 360 - 180) <= 20 for one in accents if one['chroma'] > 0.03)


def test_icons_are_not_guessed_from_a_heading():
    names = node("""
      const { iconsFor } = require('./icons');
      console.log(JSON.stringify([iconsFor([{ head: 'Cut road dust' }, { head: 'Publish readings' }]), iconsFor([{ head: 'Cut road dust', icon: 'road' }, { head: 'Publish readings', icon: 'chart' }])]));""")
    assert names[0] is None and names[1] and len(set(names[1])) == 2


def test_numbers_in_a_bangla_deck_are_not_in_a_stray_serif(tmp_path):
    serif = next(name for name, one in PALETTES.items() if one['titleFont'] == 'Times New Roman')
    build(tmp_path, [{'title': 'ঝুঁকি', 'flow': [{'type': 'metrics', 'items': [['250+', 'ভূমিকম্প'], ['26 km', 'দূরত্ব']]}]}], design='glow', palette=serif)
    faces = {(run.font.name, run.font.bold) for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.has_text_frame for p in shape.text_frame.paragraphs for run in p.runs if '250' in run.text}
    assert faces == {(PALETTES[serif]['bodyFont'], True)}


def test_cambria_is_measured_at_its_real_width(tmp_path):
    """PowerPoint's Cambria has wider digits than the font that stands in for it here."""
    asked = {'faces': [{'name': 'Cambria', 'bold': bold, 'words': ['123,000', 'বই']} for bold in (False, True)]}
    result = subprocess.run([sys.executable, str(SCRIPTS / 'measure.py')], input=json.dumps(asked), capture_output=True, text=True, check=True)
    regular, bold = (face['widths'] for face in json.loads(result.stdout)['faces'])
    assert regular[0] == pytest.approx(352.7, abs=1) and bold[0] == pytest.approx(378.6, abs=1) and regular[1] > 0


def test_a_big_number_never_breaks_over_two_lines(tmp_path):
    build(tmp_path, [{'title': 'Deaths', 'flow': [{'type': 'metrics', 'items': [['78', 'Average'], ['23.2 million', 'People'], ['123,000', 'Deaths']]}]}], design='editorial', palette='harbour')
    numbers = [shape for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.has_text_frame and shape.text_frame.text.startswith(('78', '23.2', '123'))]
    assert len(numbers) == 3 and all(shape.text_frame.word_wrap is False for shape in numbers)


def test_a_timeline_with_wrapping_dates_runs_down_the_page(tmp_path):
    items = [['31 May 2023', 'The first airport goes live'], ['10 September 2024', 'Two more airports follow'], ['Next', 'Local airports across the country']]
    build(tmp_path, [{'title': 'Airports went live in stages', 'frame': 'side', 'flow': [{'type': 'timeline', 'items': items}, {'type': 'text', 'text': 'Two servers give full redundancy.'}]}], design='editorial', palette='harbour')
    dates = [shape for shape in Presentation(tmp_path / 'deck.pptx').slides[0].shapes if shape.has_text_frame and shape.text_frame.text in [date for date, _ in items]]
    assert len({shape.left for shape in dates}) == 1 or all(shape.width > 2.1 * 914400 for shape in dates)


@pytest.mark.parametrize('design', ['blocks', 'glow', 'editorial', 'midnight'])
def test_steps_with_a_note_always_fit(tmp_path, design):
    """A library design that leaves no room for the note gives way to the plain drawing instead of stopping the build."""
    items = [['Sign in', 'The device presents home credentials over 802.1X.'], ['Request climbs', 'Regional, then national, servers forward it home.'],
             ['Home decides', 'The home server verifies the credentials.'], ['Access granted', 'The visited campus lets the visitor online.']]
    page = {'title': "A visitor's login is checked at home, not at the venue", 'flow': [{'type': 'steps', 'items': items}, {'type': 'note', 'text': 'eduroam does not share credentials with the site being visited.'}]}
    build(tmp_path, [page], design=design, palette='harbour', slideCount=1)
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')


def text_shape(slide, text):
    return next(shape for shape in slide.shapes if shape.has_text_frame and text in shape.text_frame.text)


DATED = {'type': 'timeline', 'items': [['2009', 'A project under the grants commission'], ['2019', 'A trust with its own board'], ['2026', 'Every public university connected']]}


@pytest.mark.parametrize('style', STYLES)
@pytest.mark.parametrize('other', [
    DATED, {'type': 'list', 'items': [['Fast', 'Ten gigabits to each campus'], ['Safe', 'Watched day and night']]},
    {'type': 'bars', 'series': 'Members', 'items': [{'label': '2019', 'value': 40}, {'label': '2026', 'value': 78}]}])
def test_a_lone_number_stands_beside_its_neighbour(tmp_path, style, other):
    build(tmp_path, [{'title': 'Built on fibre', 'flow': [other, {'type': 'metrics', 'items': [['78', 'Member universities']]}, {'type': 'note', 'text': 'It leases two cores'}]}], design=style)
    slide = Presentation(tmp_path / 'deck.pptx').slides[0]
    number, closing = text_shape(slide, '78'), text_shape(slide, 'It leases')
    assert number.left > closing.left + closing.width * 0.8 and number.top < closing.top
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')


@pytest.mark.parametrize('style', STYLES)
@pytest.mark.parametrize('lang', ['en', 'bn'])
@pytest.mark.parametrize('count', [2, 4, 6, 8])
def test_timelines_and_single_numbers_fit(tmp_path, style, lang, count):
    head, detail, second, _ = WORDS[lang]
    labels = [f'{2019 + i}' if lang == 'en' else f'২০{19 + i}'.translate(str.maketrans('0123456789', '০১২৩৪৫৬৭৮৯')) for i in range(count)]
    pages = [
        {'title': head, 'flow': [{'type': 'timeline', 'items': [[label, detail] for label in labels]}]},
        {'title': f'{head} 2', 'flow': [{'type': 'timeline', 'items': [{'label': label, 'head': second, 'detail': second} for label in labels]}, {'type': 'note', 'text': detail}]},
        {'title': f'{head} 3', 'flow': [{'type': 'metrics', 'items': [['68,362 Mbps', detail]]}]},
        {'title': f'{head} 4', 'columns': [{'width': 7, 'flow': [{'type': 'timeline', 'items': [[label, second] for label in labels[:4]]}]}, {'width': 4, 'flow': [{'type': 'metrics', 'items': [['1.056 million', detail]]}]}]},
    ]
    build(tmp_path, pages, design=style, designs=False)
    report = layout_report(tmp_path / 'deck.pptx')
    assert report.startswith('clean'), report


@pytest.mark.parametrize('style', STYLES)
def test_title_panels_change_place_through_the_deck(tmp_path, style):
    cards = {'type': 'cards', 'items': [['Fast', 'Ten gigabits to each campus'], ['Safe', 'Watched day and night'], ['Shared', 'One bill for every member'], ['Open', 'Any college can join']]}
    build(tmp_path, [{'title': 'Cover', 'cover': {}}] + [{'title': f'Reason {n}', 'flow': [cards]} for n in range(6)], design=style)
    slides = list(Presentation(tmp_path / 'deck.pptx').slides)[1:]
    assert layout_report(tmp_path / 'deck.pptx').startswith('clean')
    places = {(round(one.left / 914400, 1), round(one.top / 914400, 1), round(one.width / 914400, 1)) for one in (text_shape(slide, 'Fast') for slide in slides)}
    assert len(places) >= 4, places


def test_a_building_is_not_a_hammer():
    shown = node("const { iconsFor } = require('./icons'); console.log(JSON.stringify(iconsFor([{ icon: 'building', head: 'Office' }, { icon: 'build', head: 'Works' }])))")
    assert shown == ['building-2', 'hammer']
    shown = node("const { iconsFor } = require('./icons'); console.log(JSON.stringify(iconsFor([{ icon: 'city', head: 'Dhaka' }, { icon: 'building', head: 'Old buildings' }])))")
    assert shown == ['building-2', 'house']


RULER = """
const { Ruler } = require('./flow');
const ruler = new Ruler({ titleFont: 'Calibri', bodyFont: 'Calibri' });
const text = 'Via IIG and research bandwidth through TEIN[3]';
const before = ruler.width('Via IIG and research bandwidth through TEIN', 18, 'body') / 1.04;
const own = ruler.width('Via IIG and research bandwidth through', 18, 'body') / 1.04;
console.log(JSON.stringify({ before, own, tucked: ruler.tucked(text, before + 0.02, 18, 'body'), close: ruler.tucked(text, ruler.width(text, 18, 'body') / 1.04, 18, 'body'), roomy: ruler.tucked(text, 20, 18, 'body') }));
"""


def test_a_citation_never_starts_a_line():
    seen = node(RULER)
    assert seen['own'] - 0.1 < seen['tucked'] < seen['before'] and seen['roomy'] == 20
    assert seen['close'] < seen['before'], 'a line that only just holds the citation may lose it in another renderer'


@pytest.mark.parametrize('style', ['blocks', 'editorial'])
def test_a_short_list_reaches_across_the_page(tmp_path, style):
    items = [['NOC', 'Watches every link'], ['Helpdesk', 'Answers by telephone and email'], ['Consultancy', 'Designs campus networks']]
    # Of two such pages in a row, the first gets the colour panel and the second the whole width.
    before = [['Fibre', 'Joins the campuses'], ['Radio', 'Reaches the islands']]
    build(tmp_path, [{'title': title, 'flow': [{'type': 'list', 'items': shown}]} for title, shown in (('Links', before), ('Support', items))], design=style, figures=False)
    boxes = {shape.text_frame.text: shape for shape in Presentation(tmp_path / 'deck.pptx').slides[1].shapes if shape.has_text_frame}
    head, detail = boxes['Helpdesk'], boxes['Answers by telephone and email']
    assert detail.left > head.left + Inches(2) and detail.top == head.top
