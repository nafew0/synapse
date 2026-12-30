"""Checks for in-text citations and the References slides they link to."""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.oxml.ns import qn

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
SOURCES = [
    {'id': 'soil', 'title': 'Saline soils', 'publisher': 'Soil Institute', 'date': '2010', 'url': 'https://example.org/soil'},
    {'id': 'river', 'title': 'River salinity', 'publisher': 'World Bank', 'date': '2014', 'url': 'https://www.example.org/river/'},
    {'id': 'visit', 'title': 'Interview with the extension office', 'date': 'March 2026'},
]
MARK = re.compile(r'\[[\d০-৯]+(?:,[\d০-৯]+)*\]')

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs',
)


def build(folder, pages, references=SOURCES, only=None, **outline):
    (folder / 'pages').mkdir(exist_ok=True)
    titles = [page.setdefault('title', f'Slide {i}') for i, page in enumerate(pages, 1)]
    outline = {'palette': 'harbour', 'figures': False, 'slides': [{'title': title} for title in titles], **outline}
    if references is not None:
        outline['references'] = references
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], **outline}))
    for i, page in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    command = ['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx'), *([str(only)] if only else [])]
    result = subprocess.run(command, capture_output=True, text=True)
    return result, list(Presentation(folder / 'deck.pptx').slides) if result.returncode == 0 else []


def note(text, **page):
    return {'flow': [{'type': 'list', 'items': [['First', text], ['Second', 'Something else']]}], **page}


def runs(slide):
    return [(run, run.findtext(qn('a:t'))) for run in slide.element.iter(qn('a:r'))]


def words(slide):
    return ' '.join(text for _, text in runs(slide))


def target(slide, run):
    """The slide a run jumps to, or the address it opens."""
    click = run.find(f"{qn('a:rPr')}/{qn('a:hlinkClick')}")
    if click is None:
        return None
    relation = slide.part.rels[click.get(qn('r:id'))]
    return relation.target_ref if relation.is_external else relation.target_part


def links(slide):
    return {text: target(slide, run) for run, text in runs(slide) if MARK.fullmatch(text)}


def test_citations_are_numbered_in_order_and_link_to_the_last_slide(tmp_path):
    result, slides = build(tmp_path, [note('Rivers carry salt [@river].'), note('Soil is salty [@soil]; so are ponds [@visit].')])
    assert result.returncode == 0, result.stderr
    assert '3 references cited' in result.stdout
    assert len(slides) == 3
    last = slides[-1]
    assert links(slides[0]) == {'[1]': last.part}
    assert links(slides[1]) == {'[2]': last.part, '[3]': last.part}
    assert '[@' not in ''.join(words(slide) for slide in slides)
    assert 'References' in words(last)
    assert re.search(r'\[1\].*River salinity\. World Bank, 2014.*\[2\].*Saline soils.*\[3\].*Interview', words(last))


def test_the_reference_links_to_its_page_and_back_to_the_first_slide_citing_it(tmp_path):
    _, slides = build(tmp_path, [note('Nothing cited'), note('Rivers [@river]'), note('Again [@river]')], SOURCES[1:2])
    last = slides[-1]
    assert links(last) == {'[1]': slides[1].part}
    assert {text: target(last, run) for run, text in runs(last)}['example.org/river'] == 'https://www.example.org/river/'
    assert 'https://www.example.org/river/' in slides[2].notes_slide.notes_text_frame.text
    assert 'example.org' not in slides[0].notes_slide.notes_text_frame.text


def test_a_citation_is_small_and_keeps_the_colour_of_its_text(tmp_path):
    _, slides = build(tmp_path, [{'flow': [{'type': 'note', 'text': 'Rivers carry salt [@river]'}, {'type': 'text', 'text': 'A line'}]}], SOURCES[1:2])
    run = next(run for run, text in runs(slides[0]) if text == '[1]')
    before = next(run for run, text in runs(slides[0]) if text == 'Rivers carry salt')
    color = lambda r: r.find(f"{qn('a:rPr')}/{qn('a:solidFill')}/{qn('a:srgbClr')}").get('val')  # noqa: E731
    assert run.find(qn('a:rPr')).get('baseline') == '30000'
    assert color(run) == color(before)
    assert 'hlinkClr' in ''.join(element.tag for element in run.iter())


def test_every_kind_of_block_can_cite(tmp_path):
    result, slides = build(tmp_path, [
        {'title': 'Cover', 'cover': {'subtitle': 'All about salt [@soil]'}},
        {'flow': [{'type': 'metrics', 'items': [['26% [@soil]', 'rise'], ['8', 'farms [@visit]']]}]},
        {'flow': [{'type': 'table', 'header': ['Place', 'Salt'], 'rows': [['Khulna [@soil]', '6.1 [@river]'], ['Barisal', '3.2']]}]},
        {'flow': [{'type': 'bars', 'series': 'Salt, dS/m [@river]', 'items': [{'label': 'Khulna', 'value': 6}, {'label': 'Barisal', 'value': 3}]}]},
        {'flow': [{'type': 'line', 'labels': ['1', '2', '3'], 'series': [{'name': 'A [@soil]', 'values': [1, 2, 3]}, {'name': 'B', 'values': [3, 2, 1]}]}]},
        {'flow': [{'type': 'compare', 'left': {'title': 'Now', 'points': ['Salty [@soil]']}, 'right': {'title': 'Then', 'points': ['Fresh [@river]']}}]},
        {'flow': [{'type': 'infographic', 'kind': 'cycle', 'items': [['Plan', 'Agree [@visit]'], ['Collect', 'Record [@soil]'], ['Review', 'Check [@river]']]}]},
        {'flow': [{'type': 'steps', 'items': [['Sow', 'After rain [@visit]'], ['Reap', 'In May [@river]']]}]},
    ])
    assert result.returncode == 0, result.stderr
    last = slides[-1].part
    expected = [{'[1]'}, {'[1]', '[2]'}, {'[1]', '[3]'}, {'[3]'}, {'[1]'}, {'[1]', '[3]'}, {'[1]', '[2]', '[3]'}, {'[2]', '[3]'}]
    assert [set(links(slide)) for slide in slides[:-1]] == expected
    assert all(part is last for slide in slides[:-1] for part in links(slide).values())
    assert '26%' in [text for _, text in runs(slides[1])]
    charts = [shape.chart for slide in slides[3:5] for shape in slide.shapes if shape.has_chart]
    assert [series.name for chart in charts for series in chart.series] == ['Salt, dS/m', 'A', 'B']
    report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(tmp_path / 'deck.pptx')], capture_output=True, text=True).stdout
    assert report.startswith('clean'), report


def test_sources_cited_together_share_one_mark(tmp_path):
    _, slides = build(tmp_path, [note('Both agree [@river; @soil], as staff say [@visit][@river].')])
    assert list(links(slides[0])) == ['[1,2]', '[3,1]']


def test_brackets_that_are_not_citations_stay(tmp_path):
    result, slides = build(tmp_path, [note('An interval of [1, 5] and note [99], as shown [@soil].')], SOURCES[:1])
    assert result.returncode == 0, result.stderr
    assert any('[1, 5] and note [99], as shown' in text for _, text in runs(slides[0]))
    assert list(links(slides[0])) == ['[1]']
    result, slides = build(tmp_path, [note('Item [1] of the act')], None)
    assert len(slides) == 1 and 'Item [1] of the act' in words(slides[0])


def test_a_missing_or_uncited_source_stops_the_build(tmp_path):
    result, _ = build(tmp_path, [note('Salt [@soyl]')])
    assert result.returncode == 2
    assert 'Page 1 cites "soyl"' in result.stderr and '"soil"' in result.stderr
    result, _ = build(tmp_path, [note('Salt [@soil]')])
    assert result.returncode == 2
    assert 'No slide cites "river", "visit"' in result.stderr
    result, _ = build(tmp_path, [note('Salt [@soil]')], None)
    assert result.returncode == 2 and '"soil"' in result.stderr


def test_unfinished_reference_details_are_all_named_at_once(tmp_path):
    drafts = [{**SOURCES[0], 'title': 'Saline soils [full title to check]'}, {**SOURCES[1], 'date': '[exact date not shown]'}]
    result, _ = build(tmp_path, [note('Salt [@soil; @river]')], drafts)
    assert result.returncode == 2
    assert 'Reference "soil": "title" is unfinished' in result.stderr and 'Reference "river": "date" is unfinished' in result.stderr
    result, slides = build(tmp_path, [note('Salt [@soil; @river]')], [{**SOURCES[0], 'title': 'Saline soils [in Bangla]'}, {**SOURCES[1], 'date': 'n.d.'}])
    assert result.returncode == 0, result.stderr
    assert 'Saline soils [in Bangla]' in words(slides[-1]) and 'n.d.' not in words(slides[-1])


def test_page_addresses_and_photos_join_the_list_without_being_listed_twice(tmp_path):
    result, slides = build(tmp_path, [
        note('Soil [@soil]', urls=['http://example.org/soil#top', 'https://example.org/other']),
        note('Plain', source='Illustrative figures.', urls=['https://example.org/other']),
    ], SOURCES[:1])
    assert result.returncode == 0, result.stderr
    assert 'Source: [2]' in ''.join(text for _, text in runs(slides[0]))
    assert 'Illustrative figures.[2]' in ''.join(text for _, text in runs(slides[1]))
    assert words(slides[-1]).count('example.org/soil') == 1


def test_the_models_own_references_page_is_replaced(tmp_path):
    pages = [note('Soil [@soil]'), {'title': 'References', 'flow': [{'type': 'list', 'items': ['Saline soils', 'Another']}]}]
    result, slides = build(tmp_path, pages, SOURCES[:1])
    assert result.returncode == 0, result.stderr
    assert len(slides) == 2 and 'page 2 of the outline was left out' in result.stdout
    result, _ = build(tmp_path, [note('Nothing'), pages[1]], None)
    assert result.returncode == 2 and 'makes the References slide itself' in result.stderr


def test_a_title_never_carries_a_number(tmp_path):
    _, slides = build(tmp_path, [note('Plain', title='Salt is spreading [@soil]')], SOURCES[:1])
    assert 'Salt is spreading' in [text for _, text in runs(slides[0])]
    assert list(links(slides[0])) == ['[1]']


def test_bangla_decks_use_bangla_numbers_and_heading(tmp_path):
    _, slides = build(tmp_path, [note('লবণাক্ততা বাড়ছে [@soil]।', title='লবণাক্ততা')], [{**SOURCES[0], 'title': 'মাটির লবণাক্ততা'}])
    assert links(slides[0]) == {'[১]': slides[1].part}
    assert 'তথ্যসূত্র' in words(slides[1])


def test_many_references_run_over_more_slides_and_link_to_the_right_one(tmp_path):
    many = [{'id': f's{i}', 'title': f'Study {i} of coastal farming households and the water they use all year', 'publisher': 'Journal of Coastal Research', 'url': f'https://example.org/{i}'} for i in range(1, 25)]
    pages = [{'flow': [{'type': 'list', 'items': [[f'Point {i}', f'Found [@s{i}]'] for i in range(start, start + 6)]}]} for start in (1, 7, 13, 19)]
    pages[3]['flow'].append({'type': 'note', 'text': 'Two far apart [@s1; @s24]'})
    result, slides = build(tmp_path, pages, many)
    assert result.returncode == 0, result.stderr
    assert len(slides) == 6
    first, second = slides[4:]
    assert 'References (1/2)' in words(first) and 'References (2/2)' in words(second)
    for slide in slides[:4]:
        for mark, part in links(slide).items():
            assert mark in links(first if part is first.part else second)
    assert (links(slides[3])['[1]'], links(slides[3])['[24]']) == (first.part, second.part)
    assert [sum(bool(re.fullmatch(r'\[\d+\]', text)) for _, text in runs(slide)) for slide in (first, second)] == [12, 12]
    report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(tmp_path / 'deck.pptx')], capture_output=True, text=True).stdout
    assert report.startswith('clean'), report


def test_one_page_builds_without_the_references_slide(tmp_path):
    result, slides = build(tmp_path, [note('Soil [@soil]'), note('River [@river] and [@visit]')], only=2)
    assert result.returncode == 0, result.stderr
    assert len(slides) == 1 and '[1]' in words(slides[0])


@pytest.mark.parametrize('design', ['blocks', 'glow', 'editorial', 'midnight'])
def test_a_few_references_fill_the_slide_beside_a_panel(tmp_path, design):
    result, slides = build(tmp_path, [note('Salt cuts yields [@soil]'), note('The river is saltier [@river; @visit]')], design=design)
    assert result.returncode == 0, result.stderr
    last = slides[-1]
    title = next(shape for shape in last.shapes if shape.has_text_frame and shape.text_frame.text == 'References')
    entries = [shape for shape in last.shapes if shape.has_text_frame and any(source['title'] in shape.text_frame.text for source in SOURCES)]
    assert len(entries) == 3 and all(entry.left > title.left + title.width for entry in entries)
    report = subprocess.run([sys.executable, str(SCRIPTS / 'check_layout.py'), str(tmp_path / 'deck.pptx')], capture_output=True, text=True).stdout
    assert report.startswith('clean'), report
