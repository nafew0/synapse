"""Flow pages: the page lists its content and flow.js decides the arrangement, sizes and boxes."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.util import Inches

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
sys.path.insert(0, str(SCRIPTS))

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or not shutil.which('fc-match') or subprocess.run(
        ['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True,
    ).returncode != 0,
    reason='requires Node.js, pptxgenjs and fontconfig',
)

HEADS = {
    'en': ['Collect', 'Review the data', 'Publish', 'Measure impact', 'Train staff', 'Improve', 'Archive', 'Report'],
    'bn': ['সংগ্রহ', 'তথ্য যাচাই', 'প্রকাশ', 'প্রভাব পরিমাপ', 'কর্মী প্রশিক্ষণ', 'উন্নয়ন', 'সংরক্ষণ', 'প্রতিবেদন'],
}
SHORT = {'en': 'Two sessions', 'bn': 'দুটি অধিবেশন'}
LONG = {
    'en': 'Department teams gather every source file, check the licence terms and record who owns each dataset before anything is shared',
    'bn': 'বিভাগীয় দল প্রতিটি উৎস নথি সংগ্রহ করে, লাইসেন্সের শর্ত যাচাই করে এবং প্রকাশের আগে কোন তথ্য কার মালিকানায় আছে তা লিখে রাখে',
}
DATES = ['Jan 2026', 'Mar 2026', 'Jun 2026', 'Sep 2026', 'Dec 2026', 'Feb 2027', 'May 2027', 'Aug 2027']


def items(count, lang='en', text=SHORT, heads=None):
    return [[(heads or HEADS[lang])[i], text[lang]] for i in range(count)]


def build(folder, pages, palette='harbour'):
    (folder / 'pages').mkdir(exist_ok=True)
    titles = [page.setdefault('title', f'Slide {i}') for i, page in enumerate(pages, 1)]
    (folder / 'outline.json').write_text(json.dumps({
        'themeFamily': 'research-brief', 'palette': palette, 'design': os.environ['PPTX_TEST_DESIGN'],
        'slides': [{'title': title, 'purpose': 'Inform', 'focus': 'Point'} for title in titles],
    }))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    result = subprocess.run(
        ['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')],
        capture_output=True, text=True,
    )
    return result, folder / 'deck.pptx'


def layout_report(deck):
    return subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(deck)], capture_output=True, text=True).stdout


def shape_with(slide, text):
    return next(shape for shape in slide.shapes if shape.has_text_frame and text in shape.text_frame.text)


def component_pages(lang):
    pages = []
    for kind, low, high in (('cards', 2, 8), ('list', 2, 8), ('steps', 2, 7)):
        for count in (low, 4, high):
            pages.append({'flow': [{'type': kind, 'items': items(count, lang)}]})
        pages.append({'flow': [{'type': kind, 'items': items(5, lang, LONG)}]})
    for count in (2, 5, 8):
        pages.append({'flow': [{'type': 'timeline', 'items': items(count, lang, heads=DATES)}]})
    for count in (1, 2, 4):
        pages.append({'flow': [{'type': 'metrics', 'items': [[value, SHORT[lang]] for value in ['5 TB', '94%', '৳১২ লাখ', '3,400'][:count]]}]})
    side = {'title': HEADS[lang][0], 'points': [LONG[lang], SHORT[lang]]}
    pages.append({'flow': [{'type': 'compare', 'left': side, 'right': side}, {'type': 'note', 'text': SHORT[lang]}]})
    pages.append({'flow': [{'type': 'table', 'header': HEADS[lang][:3], 'rows': [[SHORT[lang], LONG[lang][:40], '3,400']] * 12}]})
    pages.append({'columns': [{'width': 5, 'flow': [{'type': 'metrics', 'items': [['94%', SHORT[lang]]]}, {'type': 'text', 'text': LONG[lang]}]},
                              {'width': 7, 'flow': [{'type': 'cards', 'items': items(3, lang)}]}]})
    return pages


@pytest.mark.parametrize(('lang', 'palette'), [('en', 'harbour'), ('en', 'circuit'), ('bn', 'festival'), ('bn', 'campus')])
def test_every_component_fits_at_its_smallest_and_largest(tmp_path, lang, palette):
    result, deck = build(tmp_path, component_pages(lang), palette)
    assert result.returncode == 0, result.stderr
    assert layout_report(deck).startswith('clean')


def test_cards_grow_with_their_text(tmp_path):
    result, deck = build(tmp_path, [
        {'flow': [{'type': 'cards', 'items': [['Alpha', 'Short'], ['Beta', 'Short'], ['Gamma', 'Short']]}]},
        {'flow': [{'type': 'cards', 'items': [['Alpha', LONG['en'] * 2], ['Beta', 'Short'], ['Gamma', 'Short']]}]},
    ])
    assert result.returncode == 0, result.stderr
    short, long = (shape_with(slide, 'Alpha') for slide in Presentation(deck).slides)
    assert long.height > short.height
    slide = Presentation(deck).slides[1]
    assert shape_with(slide, 'Beta').height == shape_with(slide, 'Alpha').height


def test_a_chart_takes_the_space_the_note_leaves(tmp_path):
    result, deck = build(tmp_path, [{'flow': [
        {'type': 'bars', 'series': 'Sites', 'items': [{'label': 'A', 'value': 3}, {'label': 'B', 'value': 5}]},
        {'type': 'note', 'text': 'B leads.'},
    ]}])
    assert result.returncode == 0, result.stderr
    slide = Presentation(deck).slides[0]
    chart = next(shape for shape in slide.shapes if shape.has_chart)
    note = shape_with(slide, 'B leads.')
    assert chart.height > Inches(3.5)
    assert Inches(6.5) < note.top + note.height <= Inches(6.85)


def test_a_design_with_no_match_is_drawn_natively(tmp_path):
    result, deck = build(tmp_path, [
        {'flow': [{'type': 'infographic', 'kind': 'process', 'items': items(7)}]},
        {'flow': [{'type': 'infographic', 'kind': 'process', 'items': [['Step ' + str(i), LONG['en'] * 2] for i in range(4)]}]},
    ])
    assert result.returncode == 0, result.stderr
    for slide, count in zip(Presentation(deck).slides, (7, 4)):
        text = ' '.join(shape.text_frame.text for shape in slide.shapes if shape.has_text_frame)
        assert text.count('Two sessions' if count == 7 else 'Department teams') >= count


@pytest.mark.parametrize(('page', 'message'), [
    ({'flow': [{'type': 'cards', 'items': [['One', 'only']]}]}, 'cards takes 2–8 items, got 1'),
    ({'flow': [{'type': 'carousel'}]}, 'Unknown flow block "carousel"'),
    ({'flow': [{'type': 'text', 'text': 'A'}], 'elements': []}, 'either flow or elements'),
    ({'flow': [{'type': 'text', 'text': '[insert name]'}]}, 'resolved text'),
])
def test_bad_flow_pages_say_what_to_fix(tmp_path, page, message):
    result, deck = build(tmp_path, [page])
    assert result.returncode == 2
    assert 'Page 1 (pages/01.json)' in result.stderr
    assert message in result.stderr
    assert not deck.exists()


def test_bold_georgia_is_measured_at_bold_width():
    from check_layout import resolve_font, text_width_emu
    text = 'Review the data 3,400'
    assert text_width_emu(text, resolve_font('Georgia', True, False), 20) > 1.1 * text_width_emu(text, resolve_font('Georgia', False, False), 20)


@pytest.mark.skipif(not (shutil.which('soffice') and shutil.which('pdftotext')), reason='needs LibreOffice')
def test_text_never_renders_on_more_lines_than_measured(tmp_path):
    """Renders the paragraphs and compares their line count with the height flow.js reserved."""
    words = LONG['en'].split()
    texts = [' '.join((words * 3)[i:i + 12 + i]) for i in range(0, 18, 2)]
    result, deck = build(tmp_path, [{'flow': [{'type': 'text', 'text': text}]} for text in texts])
    assert result.returncode == 0, result.stderr
    subprocess.run([sys.executable, str(SCRIPTS / 'office' / 'soffice.py'), '--headless', '--convert-to', 'pdf', '--outdir', str(tmp_path), str(deck)], check=True, capture_output=True)
    for number, (slide, text) in enumerate(zip(Presentation(deck).slides, texts), 1):
        page = subprocess.run(['pdftotext', '-layout', '-f', str(number), '-l', str(number), str(tmp_path / 'deck.pdf'), '-'], capture_output=True, text=True).stdout
        rendered = [line for line in page.splitlines() if len(line.split()) > 1 and not line.strip().startswith('Slide')]
        shape = shape_with(slide, text)
        size = shape.text_frame.paragraphs[0].runs[0].font.size.pt
        assert len(rendered) * size * 1.2 <= shape.height / 12700 + 1


def all_text(slide):
    cells = [cell.text for shape in slide.shapes if shape.has_table for row in shape.table.rows for cell in row.cells]
    return '\n'.join([shape.text_frame.text for shape in slide.shapes if shape.has_text_frame] + cells)


def marked(count, words=30):
    return [[f'Head{i}', f'mark{i}x ' + ' '.join(LONG['en'].split() * 3).strip()[:words * 6]] for i in range(count)]


OVERLONG = {
    'cards': {'flow': [{'type': 'cards', 'items': marked(7, 60)}, {'type': 'note', 'text': 'Closing point.'}]},
    'list': {'flow': [{'type': 'list', 'items': marked(12)}]},
    'steps': {'flow': [{'type': 'steps', 'items': marked(7, 60)}]},
    'timeline': {'flow': [{'type': 'timeline', 'items': marked(8, 60)}]},
    'table': {'flow': [{'type': 'table', 'header': ['Name', 'Detail'], 'rows': [[f'Row{i}', f'mark{i}x'] for i in range(20)]}]},
    'columns': {'columns': [{'width': 1, 'flow': [{'type': 'list', 'items': marked(6, 40)}]}, {'width': 1, 'flow': [{'type': 'cards', 'items': [[f'Other{i}', LONG['en']] for i in range(3)]}]}]},
}


@pytest.mark.parametrize('kind', OVERLONG)
def test_a_page_that_does_not_fit_becomes_two_with_nothing_lost(tmp_path, kind):
    page = {**json.loads(json.dumps(OVERLONG[kind])), 'title': 'Everything we plan', 'source': 'Source: plan', 'notes': 'Say hello.'}
    result, deck = build(tmp_path, [{'title': 'Start', 'flow': [{'type': 'text', 'text': 'Hi there.'}]}, page, {'title': 'End', 'flow': [{'type': 'text', 'text': 'Bye now.'}]}])
    assert result.returncode == 0, result.stderr
    assert 'page 2 did not fit one slide and became slides 2 and 3' in result.stdout
    assert layout_report(deck).startswith('clean')
    slides = list(Presentation(deck).slides)
    assert len(slides) == 4
    first, second = all_text(slides[1]), all_text(slides[2])
    assert 'Everything we plan (1/2)' in first and 'Everything we plan (2/2)' in second
    assert 'Source: plan' in first and 'Source: plan' in second
    content = page.get('flow') or page['columns'][0]['flow']
    count = len(content[0].get('items') or content[0]['rows'])
    assert all((first + second).count(f'mark{i}x') == 1 for i in range(count))
    assert slides[1].notes_slide.notes_text_frame.text == 'Say hello.'
    assert not slides[2].notes_slide.notes_text_frame.text
    if kind == 'cards':
        assert 'mark3x' in first and 'mark4x' in second
        assert 'Closing point.' not in first and 'Closing point.' in second
    if kind == 'table':
        assert 'Detail' in first and 'Detail' in second


def test_a_split_list_keeps_counting(tmp_path):
    result, deck = build(tmp_path, [{'flow': [{'type': 'list', 'items': marked(12)}]}])
    assert result.returncode == 0, result.stderr
    numbers = [shape.text_frame.text for shape in Presentation(deck).slides[1].shapes if shape.has_text_frame and shape.text_frame.text.isdigit()]
    assert sorted(numbers, key=int)[:2] == ['7', '8'] and '12' in numbers


def test_a_bangla_split_numbers_its_titles_in_bangla(tmp_path):
    result, deck = build(tmp_path, [{'title': 'কাজের তালিকা', 'flow': [{'type': 'cards', 'items': items(8, 'bn', {'bn': ' '.join([LONG['bn']] * 5)})}]}])
    assert result.returncode == 0, result.stderr
    assert 'কাজের তালিকা (১/২)' in all_text(Presentation(deck).slides[0])


def test_a_fixed_slide_count_is_never_split(tmp_path):
    build(tmp_path, [{'flow': [{'type': 'cards', 'items': marked(7, 60)}]}])
    outline = json.loads((tmp_path / 'outline.json').read_text())
    (tmp_path / 'outline.json').write_text(json.dumps({**outline, 'slideCount': 1}))
    result = subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(tmp_path / 'outline.json'), str(tmp_path / 'fixed.pptx')], capture_output=True, text=True)
    assert result.returncode == 2
    assert 'slideCount' in result.stderr
    assert not (tmp_path / 'fixed.pptx').exists()


def test_content_too_long_even_for_two_slides_says_so(tmp_path):
    result, _ = build(tmp_path, [{'flow': [{'type': 'cards', 'items': [[f'Head{i}', ' '.join([LONG['en']] * 12)] for i in range(8)]}]}])
    assert result.returncode == 2
    assert 'shorten it' in result.stderr


def test_the_first_steps_page_takes_a_library_design_and_later_ones_stay_plain(tmp_path):
    result, deck = build(tmp_path, [{'flow': [{'type': 'steps', 'items': items(4)}]}, {'flow': [{'type': 'steps', 'items': items(4)}]}])
    assert result.returncode == 0, result.stderr
    first, second = Presentation(deck).slides
    assert len(first.shapes) != len(second.shapes)
    assert 'Two sessions' in all_text(second)
    assert layout_report(deck).startswith('clean')

    outline = json.loads((tmp_path / 'outline.json').read_text())
    (tmp_path / 'outline.json').write_text(json.dumps({**outline, 'designs': False}))
    subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(tmp_path / 'outline.json'), str(deck)], check=True, capture_output=True)
    plain = list(Presentation(deck).slides)
    assert len(plain[0].shapes) == len(plain[1].shapes)


def test_a_chart_says_what_it_measures(tmp_path):
    result, deck = build(tmp_path, [{'columns': [
        {'width': 1, 'flow': [{'type': 'bars', 'series': 'Incidents', 'items': [{'label': 'Q1', 'value': 14}, {'label': 'Q2', 'value': 9}]}]},
        {'width': 1, 'flow': [{'type': 'line', 'labels': ['Q1', 'Q2', 'Q3'], 'series': [{'name': 'Hours to restore', 'values': [3.1, 2.4, 1.8]}]}]},
    ]}])
    assert result.returncode == 0, result.stderr
    slide = Presentation(deck).slides[0]
    assert shape_with(slide, 'Incidents').left < shape_with(slide, 'Hours to restore').left


def test_bangla_lists_count_in_bangla_across_columns(tmp_path):
    result, deck = build(tmp_path, [{'flow': [{'type': 'list', 'items': items(8, 'bn')}]}])
    assert result.returncode == 0, result.stderr
    texts = [shape.text_frame.text for shape in Presentation(deck).slides[0].shapes if shape.has_text_frame]
    assert [digit for digit in '১২৩৪৫৬৭৮' if digit not in texts] == []


def test_a_long_chart_caption_gets_the_lines_it_needs(tmp_path):
    caption = 'Assessment exposure score by format (0 to 1; higher means more exposed to AI). Computational audit of Australian higher education assessment'
    chart = {'type': 'bars', 'series': caption, 'items': [{'label': 'Essay', 'value': 1}, {'label': 'Exam', 'value': 0.4}]}
    result, deck = build(tmp_path, [{'flow': [chart]}, {'columns': [{'width': 6, 'flow': [chart]}, {'width': 6, 'flow': [{'type': 'text', 'text': LONG['en']}]}]}])
    assert result.returncode == 0, result.stderr
    assert layout_report(deck).startswith('clean'), layout_report(deck)


def test_an_outline_entry_needs_only_a_title(tmp_path):
    build(tmp_path, [{'flow': [{'type': 'cards', 'items': items(3)}]}])
    outline = json.loads((tmp_path / 'outline.json').read_text())
    title = outline['slides'][0].pop('title')
    command = ['node', str(SCRIPTS / 'compose.js'), str(tmp_path / 'outline.json'), str(tmp_path / 'x.pptx')]
    (tmp_path / 'outline.json').write_text(json.dumps(outline))
    result = subprocess.run(command, capture_output=True, text=True)
    assert result.returncode == 2
    assert 'needs a "title"' in result.stderr
    (tmp_path / 'outline.json').write_text(json.dumps({**outline, 'slides': [{'title': title}]}))
    assert subprocess.run(command, capture_output=True, text=True).returncode == 0


def test_the_same_steps_get_a_different_design_from_deck_to_deck(tmp_path):
    shapes = []
    covers = ['rings-dark', 'ribbons-light', 'tiles-dark', 'facets-light', 'leaves-dark', 'arches-light', 'network-dark', 'hills-light']
    for palette, cover in zip(('harbour', 'campus', 'signal', 'solar', 'copper', 'slate', 'orchid', 'cobalt'), covers):
        folder = tmp_path / palette
        folder.mkdir()
        (folder / 'look.json').write_text(json.dumps([{'titles': ['How it works'], 'palette': palette, 'cover': cover}]))
        result, deck = build(folder, [{'title': 'How it works', 'flow': [{'type': 'steps', 'items': items(4)}, {'type': 'note', 'text': 'Reviewed yearly.'}]}], palette)
        assert result.returncode == 0, result.stderr
        shapes.append(len(Presentation(deck).slides[0].shapes))
    assert len(set(shapes)) >= 4, shapes


def test_a_closing_cover_with_content_keeps_the_content(tmp_path):
    result, deck = build(tmp_path, [{'title': 'Next steps', 'cover': {'subtitle': 'Thank you'}, 'flow': [{'type': 'steps', 'items': items(3)}]}])
    assert result.returncode == 0, result.stderr
    slide = Presentation(deck).slides[0]
    assert 'Collect' in all_text(slide) or HEADS['en'][0] in all_text(slide)
    assert len([s for s in slide.shapes if s.name == 'Artwork']) <= 4  # the small echo every page has, not a cover's artwork


def test_an_unknown_theme_family_is_replaced_and_reported(tmp_path):
    build(tmp_path, [{'flow': [{'type': 'cards', 'items': items(3)}]}])
    outline = json.loads((tmp_path / 'outline.json').read_text())
    (tmp_path / 'outline.json').write_text(json.dumps({**outline, 'themeFamily': 'heritage'}))
    result = subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(tmp_path / 'outline.json'), str(tmp_path / 'x.pptx')], capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    assert 'themeFamily "heritage" is not one of' in result.stdout


def test_a_steps_page_with_a_note_keeps_the_note_under_the_design(tmp_path):
    result, path = build(tmp_path, [{'flow': [{'type': 'steps', 'items': items(4)}, {'type': 'note', 'text': 'Each stage ends with a review.'}]}])
    assert result.returncode == 0, result.stderr
    slide = Presentation(path).slides[0]
    slots = [s for s in slide.shapes if s.name.startswith('slot:')]
    note = shape_with(slide, 'Each stage ends')
    assert slots and all(s.top + s.height <= note.top for s in slots)
    assert layout_report(path).startswith('clean')
