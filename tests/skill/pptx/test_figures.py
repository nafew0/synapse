"""Checks for the figures compose.js picks by subject: the right drawing, in its place, in the deck's colours."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.oxml.ns import qn

ROOT = Path(__file__).resolve().parents[3] / 'skill' / 'pptx'
SCRIPTS = ROOT / 'scripts'
FIGURES = json.loads((ROOT / 'figures' / 'manifest.json').read_text())
BY_TITLE = {figure['title']: figure for figure in FIGURES}
LIST = {'type': 'list', 'items': ['Farmers get alerts by phone', 'Yields rose by 18 percent', 'Training reached 1,200 homes']}
SUBJECTS = {
    'farmers harvesting rice': 'agriculture-03',
    'scholarship funding for students': 'education-13',
    'container ship at the port': 'transportation-and-logistics',
    'nurse giving a vaccine': ('health-06', 'medical-18'),
    'solar panels in a rural village': ('ecology', 'environmental'),
    'student with a phishing email': ('e-learning', 'education', 'security', 'meeting'),
    'librarian in a library archive': ('office-scenes', 'education'),
}

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs')


def figure(about):
    return {'type': 'figure', 'about': about}


def build(folder, pages, look='rings-light', **outline):
    (folder / 'pages').mkdir(parents=True, exist_ok=True)
    titles = [page['title'] for page in pages]
    outline = {'palette': 'harbour', 'slides': [{'title': title} for title in titles], **outline}
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], **outline}))
    (folder / 'look.json').write_text(json.dumps([{'titles': titles, 'palette': outline['palette'], 'cover': look}]))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    done = subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    return Presentation(folder / 'deck.pptx').slides, done.stdout


def drawn(slide):
    return [shape for shape in slide.shapes if shape.name == 'Figure']


def description(shape):
    return shape._element.find(qn('p:nvGrpSpPr') + '/' + qn('p:cNvPr')).get('descr')


def ids(slides):
    return [BY_TITLE[description(shape)]['id'] for slide in slides for shape in drawn(slide)]


def overlaps(a, b):
    return min(a.left + a.width, b.left + b.width) - max(a.left, b.left) > 0 and min(a.top + a.height, b.top + b.height) - max(a.top, b.top) > 0


def choose(cases):
    script = ("const {chooseFigure}=require('./topics');console.log(JSON.stringify(JSON.parse(process.argv[1]).map(([about,seed])=>"
              "chooseFigure(about,'',seed,{used:new Set(),style:null})?.id??null)))")
    return json.loads(subprocess.run(['node', '-e', script, json.dumps(cases)], cwd=SCRIPTS, capture_output=True, text=True, check=True).stdout)


@pytest.mark.parametrize('about', SUBJECTS)
def test_every_deck_gets_a_figure_of_the_subject(about):
    for found in choose([[about, f'deck {n}'] for n in range(12)]):
        assert found.startswith(SUBJECTS[about]), found


def test_a_subject_the_library_lacks_gets_no_figure():
    assert choose([[about, 'x'] for about in ('quantum entanglement', 'innovation', '', 'people working', 'গবেষণা', 'flood damage in a village')]) == [None] * 6


def test_different_decks_get_different_figures_of_one_subject():
    assert len(set(choose([['scientist with a microscope', f'deck {n}'] for n in range(12)]))) >= 3


def test_every_figure_can_be_found_by_its_own_title():
    script = ("const {chooseFigure,figures}=require('./topics');console.log(JSON.stringify(figures.filter((f)=>"
              "!chooseFigure(f.title,'','x',{used:new Set(figures.filter((o)=>o.id!==f.id).map((o)=>o.id)),style:null})).map((f)=>f.id)))")
    assert json.loads(subprocess.run(['node', '-e', script], cwd=SCRIPTS, capture_output=True, text=True, check=True).stdout) == []


@pytest.mark.parametrize('title, items', [('Alerts raised yields', LIST), ('সতর্কতায় ফলন বেড়েছে', {'type': 'list', 'items': ['কৃষকেরা ফোনে সতর্কতা পান', 'ফলন ১৮ শতাংশ বেড়েছে']})])
def test_a_figure_stands_clear_of_the_text_and_keeps_its_shape(tmp_path, title, items):
    slides, output = build(tmp_path, [{'title': title, 'flow': [items, figure('farmers harvesting rice')]}, {'title': 'Second', 'flow': [LIST]}])
    [shape] = drawn(slides[0])
    texts = [other for other in slides[0].shapes if other.has_text_frame and other.text_frame.text.strip()]
    assert len(texts) >= 3 and not any(overlaps(shape, text) for text in texts)
    width, height = BY_TITLE[description(shape)]['size']
    assert shape.width / shape.height == pytest.approx(width / height, rel=0.01)
    assert shape.left >= 0 and shape.left + shape.width <= 12192000 and shape.top + shape.height <= 6858000
    assert 'note:' not in output
    numbers = [node.get('id') for node in slides[0].shapes._spTree.iter(qn('p:cNvPr'))]
    assert len(numbers) == len(set(numbers))


def test_a_deck_never_repeats_a_figure(tmp_path):
    about = ['scientists in a laboratory', 'scientist testing a sample in a laboratory', 'laboratory microscope research', 'a researcher in the laboratory']
    slides, _ = build(tmp_path, [{'title': f'Finding {n}', 'flow': [LIST, figure(text)]} for n, text in enumerate(about)])
    found = ids(slides)
    assert len(found) == len(set(found)) == 4


def test_a_page_with_no_match_is_built_plainly_and_says_so(tmp_path):
    slides, output = build(tmp_path, [{'title': 'Spin', 'flow': [LIST, figure('quantum entanglement')]}])
    assert not drawn(slides[0]) and 'note: page 1: no figure matches "quantum entanglement"' in output


def test_text_that_needs_the_room_drops_the_figure(tmp_path):
    text = 'The research office reviews each application against the published criteria and writes to the applicant within ten working days of the meeting'
    cards = {'type': 'cards', 'items': [{'head': f'Part {n}', 'body': text} for n in range(6)]}
    slides, _ = build(tmp_path, [{'title': 'How reviews work', 'flow': [cards, figure('committee meeting')]}])
    assert len(slides) == 1 and not drawn(slides[0])
    assert sum(text in shape.text_frame.text for shape in slides[0].shapes if shape.has_text_frame) == 6


@pytest.mark.parametrize('ground', ['light', 'dark'])
def test_a_cover_figure_replaces_the_artwork_beside_the_title(tmp_path, ground):
    cover = {'title': 'Safe water research in rural Bangladesh', 'cover': {'subtitle': 'A three-year study', 'figure': 'scientists testing water in a laboratory'}}
    slides, _ = build(tmp_path, [cover, {'title': 'Second', 'flow': [LIST]}], look=f'rings-{ground}')
    [shape] = drawn(slides[0])
    texts = [other for other in slides[0].shapes if other.has_text_frame and other.text_frame.text.strip()]
    assert not any(overlaps(shape, text) for text in texts)
    assert sum(other.name == 'Artwork' for other in slides[0].shapes) == 1


def test_a_cover_whose_figure_is_not_found_keeps_its_artwork(tmp_path):
    slides, _ = build(tmp_path, [{'title': 'Spin', 'cover': {'figure': 'quantum entanglement'}}])
    assert not drawn(slides[0]) and sum(shape.name == 'Artwork' for shape in slides[0].shapes) > 1


def test_figures_are_vector_shapes_that_take_the_theme_colours():
    for name in {entry['file'] for entry in FIGURES}:
        deck = Presentation(ROOT / 'figures' / name)
        entries = [entry for entry in FIGURES if entry['file'] == name]
        assert len(deck.slides) == len(entries)
        for entry in entries:
            tree = deck.slides[entry['slide'] - 1].shapes._spTree
            assert not list(tree.iter(qn('p:pic'))) and not [t for t in tree.iter(qn('a:t')) if (t.text or '').strip()]
            if entry['set'] != 'Agriculture':
                assert len(list(tree.iter(qn('a:schemeClr')))) > len(list(tree.iter(qn('a:srgbClr')))), entry['id']


def test_a_design_drawn_for_one_subject_is_used_only_for_that_subject():
    script = ("const {onTopic}=require('./topics');const all=require('../infographics/manifest.json');"
              "console.log(JSON.stringify([onTopic(all,'How rice crops grow'),onTopic(all,'Hiring steps for new staff')]))")
    crops, hiring = json.loads(subprocess.run(['node', '-e', script], cwd=SCRIPTS, capture_output=True, text=True, check=True).stdout)
    assert crops and not hiring


FARM = ['farmers harvesting rice', 'farmer watering vegetables', 'farmers milking a cow', 'farmer feeding hens', 'farmer driving a tractor', 'farmer flying a drone']


def build_subjects(folder, pages, subjects, **outline):
    entries = [{'title': page['title'], 'subject': subject} for page, subject in zip(pages, subjects)]
    return build(folder, pages, slides=entries, **outline)


def test_a_deck_is_illustrated_from_the_subjects_in_its_outline(tmp_path):
    pages = [{'title': 'Farming in 2027', 'cover': {}}] + [{'title': f'Point {n}', 'flow': [LIST]} for n in range(6)]
    slides, output = build_subjects(tmp_path, pages, ['farm', *FARM])
    where = [n for n, slide in enumerate(slides) if drawn(slide) and n]
    assert len(where) == 3 and all(after - before > 1 for before, after in zip(where, where[1:]))
    assert all(found.startswith('agriculture') for found in ids(slides)) and 'note:' not in output


def test_figures_can_be_turned_off(tmp_path):
    slides, _ = build_subjects(tmp_path, [{'title': f'Point {n}', 'flow': [LIST]} for n in range(6)], FARM, figures=False)
    assert not ids(slides)


@pytest.mark.parametrize('page', [
    {'flow': [{'type': 'bars', 'series': 'Yield', 'items': [{'label': 'A', 'value': 1}, {'label': 'B', 'value': 2}]}]},
    {'flow': [LIST], 'background': 'dark'},
    {'flow': [{'type': 'steps', 'items': [['Plan', 'Agree it'], ['Do', 'Run it'], ['Check', 'Review it'], ['Fix', 'Mend it']]}]},
    {'flow': [{'type': 'cards', 'items': ['One', 'Two', 'Three', 'Four', 'Five', 'Six']}]},
])
def test_a_page_with_its_own_visual_or_plenty_on_it_gets_no_figure(tmp_path, page):
    slides, _ = build_subjects(tmp_path, [{'title': 'Harvest', **page}], ['farmers harvesting rice'])
    assert not ids(slides)


def test_a_figure_nobody_asked_for_needs_a_close_match(tmp_path):
    page = {'title': 'Lamps cost these homes dearly', 'flow': [LIST]}
    slides, _ = build_subjects(tmp_path / 'loose', [page], ['villager buying kerosene and candles at a market'])
    assert not ids(slides)
    slides, _ = build(tmp_path / 'asked', [{**page, 'flow': [LIST, figure('villager buying kerosene and candles at a market')]}])
    assert ids(slides)


def test_a_money_design_goes_only_to_a_page_about_money():
    sys.path.insert(0, str(SCRIPTS))
    from infographic import Area, Library
    library = Library()
    items = [{'head': f'Step {n}', 'body': 'What happens then'} for n in range(4)]
    topical = {design['id'] for design in library.designs if design.get('about') and design['kind'] == 'process' and design['items'] == 4}

    def choose(on_topic):
        return [design['id'] for design in library.choose('process', items, None, Area([0.6, 1.6, 12, 5]), 'seed', set(), tolerance=9, on_topic=on_topic)]
    assert topical and not topical & set(choose(()))
    assert choose(tuple(topical))[0] in topical


def test_a_subject_about_cables_or_connections_gets_a_network_figure():
    for about in ('fibre optic cables in a data centre', 'internet connectivity for campuses'):
        assert choose([[about, 'deck']])[0], about
