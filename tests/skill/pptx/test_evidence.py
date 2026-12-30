"""Checks that a deck's numbers come from its sources and its points say something."""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from pptx import Presentation

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts'
NOTES = 'Say who was counted and why it matters, then ask the room which departments already see this in their own classes.'
SURVEY = {
    'id': 'survey', 'title': 'Student survey 2025', 'publisher': 'Planning Unit', 'date': '2025', 'url': 'https://example.org/survey',
    'quotes': ['Of the 95,513 students asked, 39.7% used the library every week.', 'Two-thirds lived off campus; costs reached Tk 1.36 lakh a year.'],
}

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs',
)


def build(folder, page, references=(SURVEY,), **fields):
    (folder / 'pages').mkdir(exist_ok=True)
    page = {'title': 'Library use', 'notes': NOTES, **page, **fields}
    closing = {'title': 'Next', 'notes': NOTES, 'flow': [{'type': 'list', 'items': [['Open longer', 'Extend evening hours during examinations [@survey]' if references else 'Extend evening hours during examinations'], ['Ask again', 'Repeat the count next autumn']]}]}
    pages = [{'title': 'Cover', 'cover': {}}, page, closing]
    outline = {'palette': 'harbour', 'figures': False, 'slides': [{'title': one['title']} for one in pages], 'references': list(references)}
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], **outline}))
    for i, one in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(one))
    command = ['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')]
    return subprocess.run(command, capture_output=True, text=True, env={**os.environ, 'PPTX_CONTENT_CHECKS': 'on'})


def metrics(*items):
    return {'flow': [{'type': 'metrics', 'items': [list(item) for item in items]}]}


def points(*items):
    return {'flow': [{'type': 'list', 'items': [list(item) for item in items]}]}


@pytest.mark.parametrize('value', ['39.7%', '40%', '৪০%', '95,513', '96 thousand', '৯৫,৫১৩ জন', '1.36 lakh', '136,000', '১ লাখ ৩৬ হাজার'])
def test_a_figure_the_source_gives_is_accepted(tmp_path, value):
    result = build(tmp_path, metrics([value, 'Students or cost in the survey [@survey]']))
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('value', ['6', '45%', '99,000', '১,৯২৯', '2 lakh'])
def test_a_figure_the_source_does_not_give_stops_the_build(tmp_path, value):
    result = build(tmp_path, metrics([value, 'Connected institutions [@survey]']))
    assert result.returncode == 2
    assert 'Page 2' in result.stderr and 'no quote from "survey"' in result.stderr


def test_the_notes_carry_the_talk_the_quote_and_the_address(tmp_path):
    assert build(tmp_path, metrics(['40%', 'Weekly library users [@survey]'])).returncode == 0
    notes = Presentation(tmp_path / 'deck.pptx').slides[1].notes_slide.notes_text_frame.text
    assert NOTES in notes and '39.7% used the library' in notes and 'https://example.org/survey' in notes
    assert 'Two-thirds' not in notes


def test_a_source_without_a_quote_is_refused(tmp_path):
    result = build(tmp_path, points(['Use', 'Most students come weekly [@survey]'], ['Hours', 'Doors close at dusk']), [{**SURVEY, 'quotes': []}])
    assert result.returncode == 2 and 'needs "quotes"' in result.stderr


def test_a_source_that_is_not_online_needs_no_quote(tmp_path):
    visit = {'id': 'survey', 'title': 'Interview with the librarian'}
    assert build(tmp_path, points(['Use', 'Most students come weekly [@survey]'], ['Hours', 'Doors close at dusk']), [visit]).returncode == 0


def test_a_figure_without_a_citation_needs_the_user_to_have_given_it(tmp_path):
    page = metrics(['42', 'Projects supported'])
    result = build(tmp_path, page)
    assert result.returncode == 2 and 'has no citation' in result.stderr
    assert build(tmp_path, page, fromUser=['42 projects']).returncode == 0
    assert build(tmp_path, page, references=()).returncode == 0


def test_a_worked_out_figure_shows_its_working(tmp_path):
    page = metrics(['60.3%', 'Did not visit weekly [@survey]'])
    assert build(tmp_path, page).returncode == 2
    assert build(tmp_path, page, derived='60.3% = 98.4% - 38.1%').returncode == 2
    assert build(tmp_path, page, derived='60.3% = 100% - 39.7%').returncode == 0
    assert build(tmp_path, page, derived='60.3 = 100 - 39.7').returncode == 0
    assert build(tmp_path, page, derived='60.3% = 1 - 39.7%').returncode == 0


def test_chart_values_are_checked(tmp_path):
    chart = {'type': 'bars', 'series': 'Weekly use, % [@survey]', 'items': [{'label': 'Library', 'value': 39.7}, {'label': 'Labs', 'value': 52}]}
    result = build(tmp_path, {'flow': [chart]})
    assert result.returncode == 2 and 'the chart shows 52,' in result.stderr


def test_names_years_and_dates_are_not_figures(tmp_path):
    page = points(['Varieties', 'BRRI dhan67 and Binadhan-28 passed trials after COVID-19 [@survey]'], ['When', 'Asked on 15 September 2023 in 4 halls [@survey]'])
    result = build(tmp_path, page)
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('item, reason', [
    (['Quality of Service', 'Service quality for member traffic'], 'only repeats its heading'),
    (['Measured impact', 'A study of the adoption impact of two rice varieties in coastal areas'], 'not what it found'),
    (['Extension links', 'A study examines how effective these links are in getting rice adopted'], 'not what it found'),
])
def test_empty_points_stop_the_build(tmp_path, item, reason):
    result = build(tmp_path, points(item, ['Hours', 'Doors close at dusk']))
    assert result.returncode == 2 and reason in result.stderr


@pytest.mark.parametrize('item', [
    ['Extension links', 'A study of 300 farms found that visits doubled adoption within two seasons'],
    ['Data privacy', 'Protects student records when a department buys an outside tool'],
    ['eduroam', 'One login gives eduroam access on every member campus'],
])
def test_points_with_substance_pass(tmp_path, item):
    result = build(tmp_path, points(item, ['Hours', 'Doors close at dusk']))
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize('text', ['[Warning signs: check the guideline and add them]', '[সতর্ক সংকেতের তালিকা: যাচাই করে যোগ করুন]'])
def test_an_unfilled_placeholder_stops_the_build(tmp_path, text):
    page = {'flow': [*points(['Hours', 'Doors close at dusk'], ['Seats', 'Upper floor opens in May'])['flow'], {'type': 'text', 'text': text}]}
    result = build(tmp_path, page)
    assert result.returncode == 2 and 'is a placeholder' in result.stderr


def read(folder, *pages, complete=True, asked=()):
    """The pages as webpage_reader leaves them beside the outline."""
    (folder / 'read').mkdir(exist_ok=True)
    saved = {'complete': complete, 'asked': [*[url for url, _ in pages], *asked], 'pages': [{'urls': [url], 'text': text} for url, text in pages]}
    (folder / 'read' / 'one.json').write_text(json.dumps(saved))


SURVEY_PAGE = """# Student survey 2025
URL: https://www.example.org/survey/

Of the **95,513 students** asked, 39.7% used the [library](https://example.org/library) every week. Two-thirds lived off campus; costs reached Tk 1.36 lakh a year.

105

Total staff

(2025)

Call +88 09612-223736 for help."""


def test_a_number_alone_is_no_quote(tmp_path):
    bare = {**SURVEY, 'quotes': [*SURVEY['quotes'], '105']}
    result = build(tmp_path, metrics(['105', 'Library staff [@survey]']), [bare])
    assert result.returncode == 2 and 'a number alone is not a quote' in result.stderr
    labelled = {**SURVEY, 'quotes': [*SURVEY['quotes'], '105 Total staff']}
    assert build(tmp_path, metrics(['105', 'Library staff [@survey]']), [labelled]).returncode == 0


def test_quotes_are_compared_with_the_page(tmp_path):
    read(tmp_path, (SURVEY['url'], SURVEY_PAGE))
    page = metrics(['39.7%', 'Weekly library users [@survey]'])
    result = build(tmp_path, page)
    assert result.returncode == 0, result.stderr
    altered = {**SURVEY, 'quotes': ['Of the 95,513 students asked, 49.7% used the library every week.']}
    result = build(tmp_path, metrics(['49.7%', 'Weekly library users [@survey]']), [altered])
    assert result.returncode == 2 and 'the page does not say' in result.stderr and '39.7% used the library' in result.stderr
    invented = {**SURVEY, 'quotes': [*SURVEY['quotes'], 'The dean promised twelve new reading rooms by summer.']}
    result = build(tmp_path, page, [invented])
    assert result.returncode == 2 and 'the page does not say' in result.stderr


def test_a_figure_the_page_gives_with_its_label_needs_no_more_quotes(tmp_path):
    read(tmp_path, (SURVEY['url'], SURVEY_PAGE))
    result = build(tmp_path, metrics(['105', 'Total staff in 2025 [@survey]']))
    assert result.returncode == 0, result.stderr
    notes = Presentation(tmp_path / 'deck.pptx').slides[1].notes_slide.notes_text_frame.text
    assert '"105 Total staff' in notes
    assert build(tmp_path, metrics(['105', 'Reading rooms opened [@survey]'])).returncode == 2
    assert build(tmp_path, metrics(['165', 'Total staff in 2025 [@survey]'])).returncode == 2


def test_a_wrong_telephone_number_stops_the_build(tmp_path):
    read(tmp_path, (SURVEY['url'], SURVEY_PAGE))
    lines = [points(['Helpdesk', f'Call +88 {number} for help [@survey]'], ['Hours', 'Doors close at dusk']) for number in ('09612-223736', '09666-223736')]
    assert [build(tmp_path, page).returncode for page in lines] == [0, 2]


@pytest.mark.parametrize('complete, asked, passes', [(True, (), False), (True, (SURVEY['url'],), True), (False, (), True)])
def test_a_source_nobody_opened_is_refused(tmp_path, complete, asked, passes):
    """A page that was asked for and failed, or that an earlier turn may have read, is given the benefit of the doubt."""
    read(tmp_path, ('https://example.org/other', 'Another page about campuses.'), complete=complete, asked=asked)
    result = build(tmp_path, metrics(['39.7%', 'Weekly library users [@survey]']))
    assert (result.returncode == 0) is passes, result.stderr
    assert passes or 'was never opened' in result.stderr


def test_a_bangla_page_is_compared_in_either_script(tmp_path):
    bangla = {**SURVEY, 'quotes': ['মোট ৯৫,৫১৩ জন শিক্ষার্থী এই জরিপে অংশ নেন।']}
    read(tmp_path, (SURVEY['url'], 'জরিপ ২০২৫\n\nমোট **৯৫,৫১৩ জন** শিক্ষার্থী এই\nজরিপে অংশ নেন।'))
    page = metrics(['95,513', 'Students asked [@survey]'])
    assert build(tmp_path, page, [bangla]).returncode == 0
    changed = {**SURVEY, 'quotes': ['মোট ৯৬,৫১৩ জন শিক্ষার্থী এই জরিপে অংশ নেন।']}
    assert build(tmp_path, metrics(['96,513', 'Students asked [@survey]']), [changed]).returncode == 2


def test_every_problem_is_listed_at_once(tmp_path):
    result = build(tmp_path, metrics(['7,777', 'Books [@survey]'], ['88%', 'Seats [@survey]']), notes='Short.')
    assert result.returncode == 2
    assert all(part in result.stderr for part in ('7,777', '88%', 'needs "notes"'))


DATES = [['2009', 'The project began with 20 staff'], ['2019', 'A trust took over the work'], ['Backbone', 'Two fibre cores leased from the grid company']]


def test_a_timeline_among_dates_takes_only_points_in_time(tmp_path):
    result = build(tmp_path, {'flow': [{'type': 'timeline', 'items': DATES}]}, references=())
    assert result.returncode == 2 and '"Backbone" is not a date' in result.stderr and '"2009"' not in result.stderr


@pytest.mark.parametrize('label', ['Today', 'Phase two', 'March', 'Next year', 'বর্তমান', 'জুন ২০২৬', 'আগামী বছর'])
def test_a_time_in_words_stands_on_a_timeline(tmp_path, label):
    result = build(tmp_path, {'flow': [{'type': 'timeline', 'items': [*DATES[:2], [label, 'Every college is connected']]}]}, references=())
    assert result.returncode == 0, result.stderr


def test_named_stages_need_no_dates(tmp_path):
    stages = [['Plan', 'Agree the questions with staff'], ['Build', 'Lay the cable in ten districts'], ['Handover', 'Train the campus teams']]
    result = build(tmp_path, {'flow': [{'type': 'timeline', 'items': stages}]}, references=())
    assert result.returncode == 0, result.stderr


def check_sources(count, pages=3, reason=None, url='https://example.org/{}'):
    references = [{'id': f's{i}', 'title': f'Report {i}', **({'url': url.format(i)} if url else {}), 'quotes': ['The network links every public university.']} for i in range(count)]
    content = [{'number': i + 2, 'page': {'notes': NOTES, 'flow': [{'type': 'list', 'items': ['One point here', 'Another point']}]}} for i in range(pages)]
    script = ("const {checkContent}=require('./evidence');const [pages,refs,fewSources]=JSON.parse(process.argv[1]);"
              "try{checkContent([{number:1,page:{cover:{}}},...pages],refs,{fewSources});console.log('')}catch(e){console.log(e.message)}")
    done = subprocess.run(['node', '-e', script, json.dumps([content, references, reason])], cwd=SCRIPTS, capture_output=True, text=True, check=True)
    return done.stdout.strip()


def test_a_researched_deck_needs_more_than_a_couple_of_pages():
    assert 'rests on 2 web pages' in check_sources(2) and 'rests on 1 web page.' in check_sources(1)
    assert not check_sources(4)


def test_few_sources_are_fine_for_a_short_deck_the_users_files_or_a_stated_reason():
    assert not check_sources(2, pages=2)
    assert not check_sources(1, url=None)
    assert not check_sources(2, reason='The user asked for these two pages only')
    assert check_sources(2, reason='yes')
