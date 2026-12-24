"""Checks for per-page composition and review."""
import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.oxml.ns import qn
from pptx.util import Inches

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'


def write(path, data):
    path.write_text(json.dumps(data))


@pytest.fixture
def composition(tmp_path):
    if not shutil.which('node') or subprocess.run(
        ['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True,
    ).returncode:
        pytest.skip('requires Node.js and pptxgenjs')
    pages = tmp_path / 'pages'
    pages.mkdir()
    names = ['Network overview', 'Traffic comparison', 'Three ways to connect', 'Contact']
    outline = tmp_path / 'outline.json'
    write(outline, {
        'themeFamily': 'research-brief',
        'slides': [{'title': name, 'purpose': 'Inform readers', 'focus': name} for name in names],
    })
    for i, name in enumerate(names, 1):
        elements = [{'type': 'text', 'role': 'body', 'box': [0.65, 2, 9, 0.7], 'text': 'A short explanation.'}]
        if i == 2:
            elements = [{
                'type': 'bars', 'box': [1, 2, 9, 4], 'series': 'Traffic (TB)',
                'items': [{'label': 'Download', 'value': 13308.57}, {'label': 'Upload', 'value': 3297.34}],
            }]
        write(pages / f'{i:02}.json', {
            'title': name, 'heading': {'box': [0.65, 0.5, 12, 1]}, 'elements': elements,
            'urls': ['https://example.org/report'],
        })
    return outline, pages


def build(outline, output, *options):
    return subprocess.run(
        ['node', str(SCRIPTS / 'compose.js'), str(outline), str(output), *options],
        capture_output=True, text=True,
    )


def test_independent_pages_and_review_sheets(composition, tmp_path):
    outline, _ = composition
    deck_path = tmp_path / 'draft.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stderr
    deck = Presentation(deck_path)
    assert len(deck.slides) == 4
    assert deck.core_properties.subject.startswith('Synapse composition: research-brief, palette ')
    chart_shape = next(shape for shape in deck.slides[1].shapes if shape.has_chart)
    assert chart_shape.left == Inches(1)
    assert chart_shape.width == Inches(9)
    assert tuple(chart_shape.chart.series[0].values) == (3297.34, 13308.57)
    assert chart_shape.chart.value_axis.minimum_scale == 0
    assert 'https://example.org/report' in deck.slides[1].notes_slide.notes_text_frame.text

    one_page = tmp_path / 'page.pptx'
    result = build(outline, one_page, '2')
    assert result.returncode == 0, result.stderr
    assert len(Presentation(one_page).slides) == 1

    if shutil.which('soffice') and shutil.which('pdftoppm'):
        prefix = tmp_path / 'visual'
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / 'thumbnail.py'), str(deck_path), str(prefix), '--review'],
            capture_output=True, text=True,
        )
        assert result.returncode == 0, result.stderr
        assert (tmp_path / 'visual-1.jpg').exists()
        assert (tmp_path / 'visual-2.jpg').exists()


@pytest.mark.parametrize(('field','value','diagnostic'), [
    ('title', 'A different title', 'Title differs from the outline'),
    ('heading', {'box': [12, 1, 3, 1]}, 'goes outside'),
])
def test_rejects_invalid_page_without_writing_deck(composition, tmp_path, field, value, diagnostic):
    outline, pages = composition
    page = pages / '02.json'
    data = json.loads(page.read_text())
    data[field] = value
    write(page, data)
    output = tmp_path / 'invalid.pptx'
    result = build(outline, output)
    assert result.returncode == 2
    assert 'Page 2 (pages/02.json)' in result.stderr
    assert diagnostic in result.stderr
    assert not output.exists()


def page_fonts(deck, index):
    return [
        (run.text, run.font.name, run.font.size.pt if run.font.size else None)
        for shape in deck.slides[index].shapes if shape.has_text_frame
        for paragraph in shape.text_frame.paragraphs for run in paragraph.runs
    ]


def set_page(pages, number, **changes):
    page = pages / f'{number:02}.json'
    data = json.loads(page.read_text())
    data.update(changes)
    write(page, data)


def test_deck_style_cards_hero_and_page_numbers(composition, tmp_path):
    outline, pages = composition
    data = json.loads(outline.read_text())
    data['style'] = {
        'colors': {'primary': '0F7C80', 'accent': 'E2A13B', 'surface': 'EFF6F5', 'border': 'C9DEDC'},
        'titleFont': 'Georgia', 'bodyFont': 'Calibri', 'cardRadius': 0.2,
    }
    write(outline, data)
    set_page(pages, 3, elements=[
        {'type': 'card', 'box': [0.65 + i * 4.1, 2.2, 3.85, 3.2], 'label': f'0{i + 1}',
         'heading': f'Option {i + 1}', 'body': 'A short explanation.'}
        for i in range(3)
    ])
    set_page(pages, 1, elements=[{'type': 'text', 'role': 'hero', 'box': [0.65, 2.2, 8, 1.6], 'text': '42'}])
    deck_path = tmp_path / 'styled.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stderr
    assert "with the deck's own style" in result.stdout
    deck = Presentation(deck_path)

    cards = [shape for shape in deck.slides[2].shapes if shape.shape_type == 1 and shape.auto_shape_type == 5]
    assert len(cards) == 3
    assert str(cards[0].fill.fore_color.rgb) == 'EFF6F5'
    assert str(cards[0].line.color.rgb) == 'C9DEDC'
    card_runs = page_fonts(deck, 2)
    assert ('Option 1', 'Georgia', 20) in card_runs
    assert ('A short explanation.', 'Calibri', 15) in card_runs

    assert ('42', 'Georgia', 88) in page_fonts(deck, 0)
    numbers = {i: [text for text, _, size in page_fonts(deck, i) if size == 11 and text.isdigit()] for i in range(4)}
    assert numbers == {0: [], 1: ['2'], 2: ['3'], 3: []}


def test_unreadable_style_falls_back_to_theme(composition, tmp_path):
    outline, _ = composition
    data = json.loads(outline.read_text())
    data['style'] = {'colors': {'ink': 'EEEEEE', 'paper': 'FFFFFF'}, 'titleFont': 'Comic Sans MS'}
    write(outline, data)
    result = build(outline, tmp_path / 'fallback.pptx')
    assert result.returncode == 0, result.stderr
    assert "own style" not in result.stdout
    assert 'palette ' in result.stdout
    assert 'ink on paper' in result.stdout
    assert 'titleFont "Comic Sans MS" ignored' in result.stdout


def test_bangla_text_is_set_in_nikosh(composition, tmp_path):
    outline, pages = composition
    data = json.loads(outline.read_text())
    data['slides'][1]['title'] = 'ক্লাসরুমে এআই'
    write(outline, data)
    set_page(pages, 2, title='ক্লাসরুমে এআই', elements=[
        {'type': 'text', 'role': 'body', 'box': [0.65, 2, 9, 0.9], 'text': 'দায়িত্বশীল ব্যবহারের নিয়ম'},
        {'type': 'card', 'box': [0.65, 3.2, 4, 2.5], 'heading': 'নিয়ম ১', 'body': 'উৎস যাচাই করুন'},
        {'type': 'bars', 'box': [5, 3.2, 7, 3.5], 'series': 'শিক্ষক (জন)',
         'items': [{'label': 'ঢাকা', 'value': 12}, {'label': 'খুলনা', 'value': 8}]},
    ])
    deck_path = tmp_path / 'bangla.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stderr
    deck = Presentation(deck_path)
    runs = page_fonts(deck, 1)
    bangla_runs = [run for run in runs if any('ঀ' <= ch <= '৿' for ch in run[0])]
    assert bangla_runs and all(font == 'Nikosh' for _, font, _ in bangla_runs)
    assert ('দায়িত্বশীল ব্যবহারের নিয়ম', 'Nikosh', 19) in runs
    assert ('A short explanation.', 'Arial', 17) not in runs
    english = page_fonts(deck, 0)
    assert all(font != 'Nikosh' for _, font, _ in english)

    with zipfile.ZipFile(deck_path) as package:
        theme = package.read('ppt/theme/theme1.xml').decode()
        chart = next(package.read(name).decode() for name in package.namelist() if name.startswith('ppt/charts/chart'))
    assert '<a:font script="Beng" typeface="Nikosh"/>' in theme
    assert 'Vrinda' not in theme
    assert 'typeface="Nikosh"' in chart

    check = subprocess.run([sys.executable, str(SCRIPTS / 'bangla.py'), str(deck_path), '--check'],
                           capture_output=True, text=True)
    assert check.returncode == 0, check.stdout


PALETTES = json.loads((SCRIPTS / 'palettes.json').read_text())


def subject_palette(path):
    return Presentation(path).core_properties.subject.split('palette ')[1]


@pytest.mark.parametrize('name', sorted(PALETTES))
def test_every_palette_composes_without_notes(composition, tmp_path, name):
    outline, pages = composition
    data = json.loads(outline.read_text())
    data['palette'] = name
    write(outline, data)
    set_page(pages, 1, background='dark', elements=[
        {'type': 'text', 'role': 'hero', 'box': [0.65, 2.2, 8, 1.6], 'text': '42', 'color': 'accent'}])
    set_page(pages, 3, elements=[
        {'type': 'card', 'box': [0.65, 2.2, 5, 3], 'label': 'STEP 1', 'heading': 'Open the form', 'body': 'Short.'}])
    deck_path = tmp_path / f'{name}.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stderr
    assert f'palette {name} (chosen)' in result.stdout
    assert 'note:' not in result.stdout
    deck = Presentation(deck_path)
    assert str(deck.slides[1].background.fill.fore_color.rgb) == PALETTES[name]['colors']['paper']
    hero = next(r for r in (run for shape in deck.slides[0].shapes if shape.has_text_frame
                            for para in shape.text_frame.paragraphs for run in para.runs) if r.text == '42')
    assert str(hero.font.color.rgb) == PALETTES[name]['colors']['accent']
    assert hero.font.name == PALETTES[name]['titleFont']


def test_unnamed_palette_is_picked_from_topic_and_spread(composition, tmp_path):
    outline, _ = composition
    base = json.loads(outline.read_text())
    topics = ['Fisheries co-operatives', 'Campus network review', 'Tea estate wages', 'Cyber incident drill',
              'Museum archive digitisation', 'Solar mini-grids', 'Admissions 2027', 'Hospital hygiene audit',
              'River port logistics', 'Youth music festival', 'Housing for workers', 'Library reading week']
    picked = []
    for i, topic in enumerate(topics):
        data = {**base, 'slides': [{**base['slides'][0], 'title': topic}, *base['slides'][1:]]}
        write(outline, data)
        (outline.parent / 'pages' / '01.json').write_text(json.dumps({
            'title': topic, 'heading': {'box': [0.65, 0.5, 12, 1]},
            'elements': [{'type': 'text', 'box': [0.65, 2, 9, 0.7], 'text': 'A short explanation.'}]}))
        result = build(outline, tmp_path / f'{i}.pptx', '1')
        assert result.returncode == 0, result.stderr
        assert '(picked from the topic)' in result.stdout
        picked.append(subject_palette(tmp_path / f'{i}.pptx'))
    assert len(set(picked)) >= 8, picked
    again = build(outline, tmp_path / 'again.pptx', '1')
    assert again.returncode == 0
    assert subject_palette(tmp_path / 'again.pptx') == picked[-1]


def test_unknown_palette_is_replaced_with_a_note(composition, tmp_path):
    outline, _ = composition
    data = json.loads(outline.read_text())
    data['palette'] = 'midnight-executive'
    write(outline, data)
    result = build(outline, tmp_path / 'unknown.pptx')
    assert result.returncode == 0, result.stderr
    assert 'palette "midnight-executive" is not in the catalogue' in result.stdout
    assert subject_palette(tmp_path / 'unknown.pptx') in PALETTES


def test_skill_lists_every_palette():
    skill = (SCRIPTS.parent / 'SKILL.md').read_text()
    assert all(f'`{name}`' in skill for name in PALETTES)


LIBRARY = SCRIPTS.parent / 'infographics'
CYCLE = [['Plan', 'Set intake targets for each campus'], ['Promote', 'Visit schools and run the campaign'],
         ['Admit', 'Publish the merit list in May'], ['Review', 'Compare intake with the targets']]
BANGLA_STEPS = [['পরিকল্পনা', 'প্রতিটি ক্যাম্পাসের লক্ষ্য ঠিক করা'], ['প্রচার', 'স্কুল পরিদর্শন ও প্রচার'],
                ['ভর্তি', 'মে মাসে মেধাতালিকা প্রকাশ'], ['পর্যালোচনা', 'লক্ষ্যের সাথে ভর্তি মেলানো']]


def slot_texts(slide):
    texts = {}
    for shape in slide.shapes._spTree.iter(qn('p:sp')):
        name = shape.find(qn('p:nvSpPr') + '/' + qn('p:cNvPr')).get('name', '')
        if name.startswith('slot:'):
            texts[name] = ''.join(t.text or '' for t in shape.iter(qn('a:t')))
    return texts


def with_palette(outline, name):
    data = json.loads(outline.read_text())
    data['palette'] = name
    write(outline, data)


def test_library_files_match_the_manifest():
    designs = json.loads((LIBRARY / 'manifest.json').read_text(encoding='utf8'))
    assert len(designs) > 100
    for design in designs:
        assert (LIBRARY / design['file']).exists(), design['id']


def test_infographic_is_filled_in_order_and_takes_the_palette(composition, tmp_path):
    outline, pages = composition
    with_palette(outline, 'harbour')
    set_page(pages, 2, elements=[{'type': 'infographic', 'kind': 'cycle', 'box': [0.65, 1.9, 12, 4.8], 'items': CYCLE}])
    deck_path = tmp_path / 'cycle.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stdout + result.stderr
    texts = slot_texts(Presentation(deck_path).slides[1])
    assert texts['slot:item1.head'].startswith('Plan') or texts.get('slot:item1.text', '').startswith('Plan')
    assert any('Review' in text for text in texts.values())
    with zipfile.ZipFile(deck_path) as package:
        theme = package.read('ppt/theme/theme1.xml').decode()
    assert f'<a:accent1><a:srgbClr val="{PALETTES["harbour"]["colors"]["primary"]}"/></a:accent1>' in theme
    assert f'<a:dk1><a:srgbClr val="{PALETTES["harbour"]["colors"]["ink"]}"/></a:dk1>' in theme
    assert not list(tmp_path.glob('*.infographics.json'))


def test_bangla_infographic_is_set_in_nikosh(composition, tmp_path):
    outline, pages = composition
    set_page(pages, 2, elements=[{'type': 'infographic', 'kind': 'process', 'box': [0.65, 1.9, 12, 4.8], 'items': BANGLA_STEPS}])
    deck_path = tmp_path / 'bangla-steps.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stdout + result.stderr
    slide = Presentation(deck_path).slides[1]
    runs = [r for shape in slide.shapes._spTree.iter(qn('p:sp')) for r in shape.iter(qn('a:r'))]
    bangla = [r for r in runs if any('ঀ' <= ch <= '৿' for ch in ''.join(t.text or '' for t in r.iter(qn('a:t'))))]
    assert bangla
    for run in bangla:
        rpr = run.find(qn('a:rPr'))
        assert rpr.get('lang') == 'bn-BD'
        assert rpr.find(qn('a:cs')).get('typeface') == 'Nikosh'


@pytest.mark.parametrize(('element', 'background', 'diagnostic'), [
    ({'kind': 'cycle', 'items': CYCLE}, 'dark', 'light backgrounds'),
    ({'kind': 'spiral', 'items': CYCLE}, 'paper', 'Unknown infographic kind'),
    ({'kind': 'swot', 'items': CYCLE[:3]}, 'paper', 'A swot takes 4 items'),
    ({'kind': 'cycle', 'items': CYCLE, 'box': [0.65, 2, 5, 3]}, 'paper', 'at least 8 x 4'),
    ({'kind': 'cycle', 'items': [[head, ' '.join(['word'] * 60)] for head, _ in CYCLE]}, 'paper', 'shorten the headings'),
])
def test_infographic_problems_name_the_fix_and_write_nothing(composition, tmp_path, element, background, diagnostic):
    outline, pages = composition
    set_page(pages, 2, background=background,
             elements=[{'type': 'infographic', 'box': [0.65, 1.9, 12, 4.8], **element}])
    output = tmp_path / 'bad.pptx'
    result = build(outline, output)
    assert result.returncode == 2
    assert diagnostic in result.stderr
    assert not output.exists()


def test_same_outline_picks_same_designs_and_a_deck_does_not_repeat_one(composition, tmp_path):
    outline, pages = composition
    for number in (2, 3):
        set_page(pages, number, elements=[{'type': 'infographic', 'kind': 'cycle', 'box': [0.65, 1.9, 12, 4.8], 'items': CYCLE}])
    shapes = []
    for name in ('one.pptx', 'two.pptx'):
        assert build(outline, tmp_path / name).returncode == 0
        deck = Presentation(tmp_path / name)
        shapes.append([len(list(deck.slides[i].shapes._spTree.iter(qn('p:sp')))) for i in (1, 2)])
    assert shapes[0] == shapes[1]


def test_table_and_line_chart(composition, tmp_path):
    outline, pages = composition
    set_page(pages, 2, elements=[{'type': 'table', 'box': [0.65, 2, 12, 3], 'header': ['Phase', 'Cost'],
                                  'rows': [['Survey', 'USD 20,000'], ['Scan', 'USD 60,000']]}])
    set_page(pages, 3, elements=[{'type': 'line', 'box': [0.65, 2, 12, 4.6], 'labels': ['Q1', 'Q2', 'Q3'],
                                  'series': [{'name': 'Households', 'values': [120, 340, 610]}]}])
    deck_path = tmp_path / 'table.pptx'
    result = build(outline, deck_path)
    assert result.returncode == 0, result.stderr
    deck = Presentation(deck_path)
    table = next(shape for shape in deck.slides[1].shapes if shape.has_table).table
    assert [cell.text for cell in table.rows[0].cells] == ['Phase', 'Cost']
    assert table.cell(2, 1).text == 'USD 60,000'
    chart = next(shape for shape in deck.slides[2].shapes if shape.has_chart).chart
    assert chart.chart_type == 65  # LINE_MARKERS
    assert tuple(chart.series[0].values) == (120, 340, 610)


@pytest.mark.parametrize(('name', 'rounded', 'shadow'), [('signal', False, False), ('classroom', True, True)])
def test_card_shape_follows_the_palette(composition, tmp_path, name, rounded, shadow):
    outline, pages = composition
    with_palette(outline, name)
    set_page(pages, 2, elements=[{'type': 'card', 'box': [0.65, 2, 4, 2.5], 'heading': 'One', 'body': 'Short.'}])
    deck_path = tmp_path / f'{name}-card.pptx'
    assert build(outline, deck_path).returncode == 0
    with zipfile.ZipFile(deck_path) as package:
        slide = package.read('ppt/slides/slide2.xml').decode()
    assert ('prstGeom prst="roundRect"' in slide) == rounded
    assert ('outerShdw' in slide) == shadow


def test_different_decks_get_different_designs_of_one_kind(composition, tmp_path):
    outline, pages = composition
    base = json.loads(outline.read_text())
    seen = set()
    for i, topic in enumerate(['Fisheries co-operatives', 'Research data service', 'Solar mini-grids',
                               'Photo archive', 'Teacher workshop', 'Phishing drill']):
        write(outline, {**base, 'slides': [{**base['slides'][0], 'title': topic}, *base['slides'][1:]]})
        set_page(pages, 1, title=topic, elements=[{'type': 'infographic', 'kind': 'process', 'box': [0.65, 1.9, 12, 4.8],
                                                    'items': CYCLE}])
        assert build(outline, tmp_path / f'{i}.pptx', '1').returncode == 0
        slide = Presentation(tmp_path / f'{i}.pptx').slides[0]
        seen.add(len(list(slide.shapes._spTree.iter(qn('p:sp')))))
    assert len(seen) >= 2, seen
