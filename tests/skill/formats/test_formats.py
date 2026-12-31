"""Tests for skill/formats/scripts: computed values, Excel form filling and Word layouts."""
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from docx import Document
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'formats' / 'scripts'
sys.path.insert(0, str(SCRIPTS))

import compute  # noqa: E402


@pytest.mark.parametrize(
    'date, expected',
    [
        ('2026-09-16', '০১ আশ্বিন ১৪৩৩'),
        ('2026-04-14', '০১ বৈশাখ ১৪৩৩'),
        ('2026-04-13', '৩০ চৈত্র ১৪৩২'),
        ('2027-03-14', '২৯ ফাল্গুন ১৪৩৩'),
        ('2028-03-14', '৩০ ফাল্গুন ১৪৩৪'),
        ('2026-12-05', '২০ অগ্রহায়ণ ১৪৩৩'),
    ],
)
def test_bangla_calendar(date, expected):
    assert compute.bangla_date_text(date) == expected


def test_amounts_in_words():
    assert compute.words_en(12700) == 'Twelve Thousand Seven Hundred'
    assert compute.words_en(125000) == 'One Lakh Twenty Five Thousand'
    assert compute.words_en('BDT 1,500.50') == 'One Thousand Five Hundred and Fifty Paisa'
    assert compute.words_bn(150) == 'এক শত পঞ্চাশ'
    assert compute.words_bn('১২৭০০') == 'বারো হাজার সাত শত'


def test_dates_in_a_form_style():
    assert compute.format_date('2026-11-17', 'dd.mm.yyyy') == '17.11.2026'
    assert compute.format_date('17/11/2026', 'dd/mm/yyyy', 'bn') == '১৭/১১/২০২৬'
    assert compute.gregorian_text('2026-09-16', 'bn') == '১৬ সেপ্টেম্বর ২০২৬'


def run(script, *args):
    result = subprocess.run(
        [sys.executable, str(SCRIPTS / script), *map(str, args)],
        capture_output=True, text=True, check=True,
    )
    return json.loads(result.stdout)


def requisition(folder):
    """A blank form with two sample rows, a formula column, a SUM total and remarks below."""
    wb = Workbook()
    ws = wb.active
    ws.title = 'Form'
    ws['A1'] = 'Requester Name : Sample Person'
    ws['A1'].font = Font(bold=True)
    ws['E1'] = 'Date: 01/01/2020'
    for col, head in zip('ABCDE', ['Sl', 'Description', 'Qty', 'Unit', 'Cost']):
        ws[f'{col}3'] = head
    ws['A5'] = 2
    ws['A4'], ws['B4'], ws['C4'], ws['D4'], ws['E4'] = 1, 'Old sample item', 3, 100, '=D4*C4'
    ws['E5'] = '=D5*C5'
    ws['B6'] = 'Total'
    ws['E6'] = '=SUM(E4:E5)'
    ws.merge_cells('A7:E7')
    ws['A7'] = 'Amount in words: Three Hundred Taka Only'
    ws['A8'] = 'Remarks:'
    ws['B8'] = 'Old remarks'
    ws.merge_cells('B8:E8')
    wb.create_sheet('Copy')
    wb.save(folder / 'form.xlsx')
    spec = {
        'kind': 'xlsx-cells', 'sheet': 'Form', 'dropSheets': ['Copy'], 'clear': [],
        'fields': {
            'requester': {'label': 'Requester', 'cell': 'A1', 'template': 'Requester Name : {requester}'},
            'date': {'label': 'Date', 'type': 'date', 'format': 'dd/mm/yyyy', 'cell': 'E1',
                     'template': 'Date: {date}', 'default': 'today'},
            'amount_words': {'label': 'Amount in words', 'cell': 'A7', 'computed': 'words_en',
                             'template': 'Amount in words: {amount_words} Taka Only'},
            'remarks': {'label': 'Remarks', 'cell': 'B8', 'required': True},
            'ref_no': {'label': 'Reference No.', 'cell': 'C1', 'neverGuess': True, 'default': 'X'},
        },
        'table': {
            'rows': '4:5', 'serialColumn': 'A', 'keepFormulas': ['E'], 'totalColumn': 'E',
            'columns': {'A': 'serial', 'B': 'description', 'C': 'quantity', 'D': 'unit_cost'},
            'fields': {'description': {'label': 'Description'},
                       'quantity': {'label': 'Quantity', 'type': 'number'},
                       'unit_cost': {'label': 'Unit cost', 'type': 'number'}},
        },
    }
    (folder / 'form.format.json').write_text(json.dumps({'name': 'Form', 'original': 'form.xlsx', 'spec': spec}))
    return folder / 'form.format.json'


def test_fill_grows_the_table_and_moves_what_is_below(tmp_path):
    bundle = requisition(tmp_path)
    content = tmp_path / 'content.json'
    content.write_text(json.dumps({
        'requester': 'Rahim Uddin', 'date': '2026-12-05',
        'items': [{'description': 'Monitor', 'quantity': 2, 'unit_cost': 18500},
                  {'description': 'Cable', 'quantity': 2, 'unit_cost': '450'},
                  {'description': 'Arm', 'quantity': 1}],
    }))
    out = tmp_path / 'out.xlsx'
    report = run('fill_xlsx.py', bundle, content, out)

    assert report['table_rows'] == '4:6'
    assert report['table_total'] == 37900
    assert {p['field'] for p in report['placeholders']} == {'items.2.unit_cost', 'remarks', 'ref_no'}
    assert report['missing_required'] == ['remarks']

    wb = load_workbook(out)
    assert wb.sheetnames == ['Form']
    ws = wb['Form']
    assert ws['A1'].value == 'Requester Name : Rahim Uddin'
    assert ws['E1'].value == 'Date: 05/12/2026'
    assert [ws[f'A{r}'].value for r in (4, 5, 6)] == [1, 2, 3]
    assert ws['B4'].value == 'Monitor'
    assert ws['E6'].value == '=D6*C6'
    assert ws['E7'].value == '=SUM(E4:E6)'
    assert ws['A8'].value == 'Amount in words: Thirty Seven Thousand Nine Hundred Taka Only'
    assert 'A8:E8' in {str(rng) for rng in ws.merged_cells.ranges}
    assert ws['B9'].value == '[Remarks]'
    assert ws['B9'].fill.start_color.rgb.endswith('FFFF00')
    assert ws['C1'].value == '[Reference No.]'

    cached = load_workbook(out, data_only=True)['Form']
    assert cached['E7'].value == 37900
    with zipfile.ZipFile(out) as archive:
        assert 'fullCalcOnLoad="1"' in archive.read('xl/workbook.xml').decode()


def test_fill_clears_unused_sample_rows(tmp_path):
    bundle = requisition(tmp_path)
    content = tmp_path / 'content.json'
    content.write_text(json.dumps({'items': [], 'remarks': 'None'}))
    out = tmp_path / 'out.xlsx'
    run('fill_xlsx.py', bundle, content, out)
    ws = load_workbook(out)['Form']
    assert ws['B4'].value is None and ws['E4'].value is None
    assert ws['E6'].value == '=SUM(E4:E5)'


def test_fill_clears_serials_of_unused_rows_when_serial_is_not_a_column(tmp_path):
    bundle = requisition(tmp_path)
    bundle_data = json.loads(bundle.read_text())
    del bundle_data['spec']['table']['columns']['A']
    bundle.write_text(json.dumps(bundle_data))
    content = tmp_path / 'content.json'
    content.write_text(json.dumps({'items': [{'description': 'Pen', 'quantity': 1, 'unit_cost': 5}], 'remarks': 'x'}))
    out = tmp_path / 'out.xlsx'
    run('fill_xlsx.py', bundle, content, out)
    ws = load_workbook(out)['Form']
    assert ws['A4'].value == 1
    assert ws['A5'].value is None


def test_choice_marks_one_option(tmp_path):
    wb = Workbook()
    ws = wb.active
    ws['B2'], ws['D2'] = 'One way', 'Two way'
    wb.save(tmp_path / 'claim.xlsx')
    spec = {'kind': 'xlsx-cells', 'sheet': ws.title, 'fields': {
        'trip': {'label': 'Trip', 'type': 'choice', 'options': {'one_way': 'B2', 'two_way': 'D2'}, 'mark': '✔'}}}
    (tmp_path / 'claim.format.json').write_text(json.dumps({'original': 'claim.xlsx', 'spec': spec}))
    (tmp_path / 'c.json').write_text(json.dumps({'trip': 'two_way'}))
    run('fill_xlsx.py', tmp_path / 'claim.format.json', tmp_path / 'c.json', tmp_path / 'o.xlsx')
    out = load_workbook(tmp_path / 'o.xlsx').active
    assert (out['B2'].value, out['D2'].value) == ('One way', '✔ Two way')


def test_docx_layout_builds_editable_text(tmp_path):
    spec = {
        'kind': 'docx-layout', 'lang': 'bn',
        'letterhead': {'lines': [{'text': 'একটি প্রতিষ্ঠান', 'bold': True, 'sizePt': 18}]},
        'blocks': [
            {'kind': 'ref_date', 'refPrefix': 'স্মারক নং- ', 'refField': 'memo', 'dateLabel': 'তারিখ :',
             'dateField': 'date', 'dateStyle': 'bangla_over_gregorian'},
            {'kind': 'title', 'text': 'অফিস আদেশ'},
            {'kind': 'paragraphs', 'field': 'body'},
            {'kind': 'signature', 'field': 'signatory', 'lines': ['name', 'designation']},
            {'kind': 'list', 'field': 'copies', 'numbering': 'bangla', 'heading': 'অনুলিপি:'},
        ],
        'fields': {'memo': {'label': 'স্মারক নম্বর', 'neverGuess': True},
                   'date': {'label': 'তারিখ', 'type': 'date'},
                   'body': {'label': 'বিবরণ', 'required': True},
                   'signatory': {'label': 'স্বাক্ষরকারী', 'type': 'person'},
                   'copies': {'label': 'অনুলিপি', 'type': 'list'}},
    }
    (tmp_path / 'order.format.json').write_text(json.dumps({'spec': spec}))
    (tmp_path / 'c.json').write_text(json.dumps({
        'date': '2026-09-16', 'body': 'প্রথম অনুচ্ছেদ।\n\nদ্বিতীয় অনুচ্ছেদ।',
        'signatory': {'name': 'তাহমিনা রহমান', 'designation': 'যুগ্মসচিব'},
        'copies': ['সচিব, ঢাকা।', {'no': '2-12', 'text': 'পরিচালকবৃন্দ।'}]}))
    out = tmp_path / 'o.docx'
    report = run('build_docx.py', tmp_path / 'order.format.json', tmp_path / 'c.json', out)
    assert [p['field'] for p in report['placeholders']] == ['memo']

    doc = Document(out)
    header = '\n'.join(p.text for p in doc.sections[0].header.paragraphs)
    assert 'একটি প্রতিষ্ঠান' in header
    cells = [cell.text for table in doc.tables for row in table.rows for cell in row.cells]
    assert any('[স্মারক নম্বর]' in text for text in cells)
    assert any('০১ আশ্বিন ১৪৩৩' in text and '১৬ সেপ্টেম্বর ২০২৬' in text for text in cells)
    assert any('তাহমিনা রহমান' in text for text in cells)
    body = [p.text for p in doc.paragraphs]
    assert 'প্রথম অনুচ্ছেদ।' in body and 'দ্বিতীয় অনুচ্ছেদ।' in body
    assert '২-১২।\tপরিচালকবৃন্দ।' in body


def word_original(folder):
    """An institution's Word file: a split-run memo line, a two-paragraph body, a Bangla numbered
    copy list and a seal picture, all left from the previous order."""
    from docx.shared import Mm
    from PIL import Image

    doc = Document()
    doc.sections[0].header.paragraphs[0].text = 'একটি প্রতিষ্ঠান'
    memo = doc.add_paragraph()
    memo.add_run('স্মারক নং- ৩৭.০১/')
    memo.add_run('১২').bold = True
    memo.add_run('৩৪\tতারিখ : ০১.০১.২০২৬')
    doc.add_paragraph('অফিস আদেশ').runs[0].bold = True
    doc.add_paragraph('পুরনো আদেশের প্রথম অনুচ্ছেদ।')
    doc.add_paragraph('পুরনো আদেশের দ্বিতীয় অনুচ্ছেদ।')
    for line in ['১।\tপুরনো প্রাপক এক', '২।\tপুরনো প্রাপক দুই', '৩।\tপুরনো প্রাপক তিন']:
        doc.add_paragraph(line)
    Image.new('RGB', (40, 40), 'blue').save(folder / 'seal.png')
    doc.add_paragraph().add_run().add_picture(str(folder / 'seal.png'), width=Mm(20))
    doc.save(folder / 'order.docx')
    spec = {
        'kind': 'docx-fill', 'lang': 'bn',
        'edits': [
            {'mode': 'text', 'paragraph': 0, 'find': '১২৩৪', 'field': 'memo'},
            {'mode': 'text', 'paragraph': 0, 'find': '০১.০১.২০২৬', 'field': 'date'},
            {'mode': 'paragraphs', 'paragraph': 2, 'also': [3], 'field': 'body'},
            {'mode': 'list', 'paragraph': 4, 'also': [5, 6], 'field': 'copies'},
        ],
        'dropImages': [0],
        'fields': {'memo': {'label': 'স্মারক নম্বর', 'neverGuess': True},
                   'date': {'label': 'তারিখ', 'type': 'date', 'format': 'dd.mm.yyyy'},
                   'body': {'label': 'বিবরণ', 'required': True},
                   'copies': {'label': 'অনুলিপি', 'type': 'list'}},
    }
    bundle = folder / 'order.format.json'
    bundle.write_text(json.dumps({'name': 'Order', 'original': 'order.docx', 'spec': spec}))
    return bundle


def test_fill_docx_changes_only_the_named_spots(tmp_path):
    bundle = word_original(tmp_path)
    (tmp_path / 'c.json').write_text(json.dumps({
        'date': '2026-12-07', 'body': 'নতুন প্রথম অনুচ্ছেদ।\n\nনতুন দ্বিতীয় অনুচ্ছেদ।\n\nনতুন তৃতীয় অনুচ্ছেদ।',
        'copies': ['সচিব', {'no': '2-12', 'text': 'পরিচালকবৃন্দ'}, 'পরিচালক, আইসিটি বিভাগ']}))
    out = tmp_path / 'out.docx'
    report = run('fill_docx.py', bundle, tmp_path / 'c.json', out)
    assert [p['field'] for p in report['placeholders']] == ['memo']
    assert 'not_found' not in report

    doc = Document(out)
    texts = [p.text for p in doc.paragraphs]
    assert texts[0] == 'স্মারক নং- ৩৭.০১/[স্মারক নম্বর]\tতারিখ : ০৭.১২.২০২৬'
    assert texts[1] == 'অফিস আদেশ' and doc.paragraphs[1].runs[0].bold
    assert texts[2:5] == ['নতুন প্রথম অনুচ্ছেদ।', 'নতুন দ্বিতীয় অনুচ্ছেদ।', 'নতুন তৃতীয় অনুচ্ছেদ।']
    assert texts[5:8] == ['১।\tসচিব', '২-১২।\tপরিচালকবৃন্দ', '১৩।\tপরিচালক, আইসিটি বিভাগ']
    assert not any('পুরনো' in text for text in texts)
    assert doc.sections[0].header.paragraphs[0].text == 'একটি প্রতিষ্ঠান'
    assert not doc.inline_shapes
    highlighted = [r for r in doc.paragraphs[0].runs if r.font.highlight_color is not None]
    assert [r.text for r in highlighted] == ['[স্মারক নম্বর]']


def test_fill_docx_finds_a_moved_value_and_reports_a_missing_one(tmp_path):
    bundle = word_original(tmp_path)
    data = json.loads(bundle.read_text())
    data['spec']['edits'][1]['paragraph'] = 5
    data['spec']['edits'].append({'mode': 'text', 'paragraph': 1, 'find': 'নেই এমন লেখা', 'field': 'memo'})
    bundle.write_text(json.dumps(data))
    (tmp_path / 'c.json').write_text(json.dumps({'memo': '৯৯', 'body': 'এক।', 'copies': []}))
    out = tmp_path / 'out.docx'
    report = run('fill_docx.py', bundle, tmp_path / 'c.json', out)
    assert report['not_found'] == [{'field': 'memo', 'find': 'নেই এমন লেখা', 'paragraph': 1}]
    assert Document(out).paragraphs[0].text == 'স্মারক নং- ৩৭.০১/৯৯\tতারিখ : [তারিখ]'


def word_template(folder):
    """The tagged template made from `word_original`: a tag split over two runs, a date written in
    the Bangla calendar, a body tag and a numbered list tag."""
    doc = Document()
    doc.sections[0].header.paragraphs[0].text = 'একটি প্রতিষ্ঠান {{date|bangla_calendar}}'
    memo = doc.add_paragraph()
    memo.add_run('স্মারক নং- ৩৭.০১/{{me')
    memo.add_run('mo}}').bold = True
    memo.add_run('\tতারিখ : {{date}}')
    doc.add_paragraph('অফিস আদেশ').runs[0].bold = True
    doc.add_paragraph('{{body}}')
    doc.add_paragraph('১।\t{{copies}}')
    doc.add_paragraph('{{unknown_one}}')
    doc.save(folder / 'template.docx')
    spec = json.loads(word_original(folder).read_text())['spec']
    bundle = folder / 'tagged.format.json'
    bundle.write_text(json.dumps({'name': 'Order', 'original': 'template.docx', 'spec': spec}))
    return bundle


def test_fill_docx_replaces_tags_in_a_template(tmp_path):
    bundle = word_template(tmp_path)
    (tmp_path / 'c.json').write_text(json.dumps({
        'memo': '৪১২', 'date': '2026-12-07', 'body': 'প্রথম।\n\nদ্বিতীয়।',
        'copies': ['সচিব', 'পরিচালক']}))
    out = tmp_path / 'out.docx'
    report = run('fill_docx.py', bundle, tmp_path / 'c.json', out)
    assert report['placeholders'] == [{'field': 'unknown_one', 'label': 'unknown_one'}]
    assert report['unknown_tags'] == ['unknown_one']

    doc = Document(out)
    texts = [p.text for p in doc.paragraphs]
    assert texts[0] == 'স্মারক নং- ৩৭.০১/৪১২\tতারিখ : ০৭.১২.২০২৬'
    assert texts[2:4] == ['প্রথম।', 'দ্বিতীয়।']
    assert texts[4:6] == ['১।\tসচিব', '২।\tপরিচালক']
    assert not any('{{' in text for text in texts)
    assert doc.sections[0].header.paragraphs[0].text == 'একটি প্রতিষ্ঠান ২২ অগ্রহায়ণ ১৪৩৩'


def test_fill_docx_fills_tags_that_are_only_in_a_footer(tmp_path):
    doc = Document()
    doc.add_paragraph('অফিস আদেশ')
    footer = doc.sections[0].footer.paragraphs[0]
    footer.add_run('Memo: ')
    footer.add_run('{{memo}}').bold = True
    doc.save(tmp_path / 'template.docx')
    spec = {'kind': 'docx-fill', 'lang': 'bn', 'dropImages': [],
            'edits': [{'mode': 'text', 'part': 'footer1', 'paragraph': 0, 'find': '12', 'field': 'memo'}],
            'fields': {'memo': {'label': 'Memo', 'type': 'text', 'source': ['user']}}}
    bundle = tmp_path / 'f.format.json'
    bundle.write_text(json.dumps({'name': 'Order', 'original': 'template.docx', 'spec': spec}))
    (tmp_path / 'c.json').write_text(json.dumps({'memo': '৪১২'}))
    out = tmp_path / 'out.docx'
    report = run('fill_docx.py', bundle, tmp_path / 'c.json', out)
    assert 'not_found' not in report
    runs = Document(out).sections[0].footer.paragraphs[0].runs
    assert [(r.text, bool(r.bold)) for r in runs] == [('Memo: ', False), ('৪১২', True)]


def test_dates_with_month_names():
    assert compute.parse_date('১৬ সেপ্টেম্বর ২০২৬') == compute.dt.date(2026, 9, 16)
    assert compute.parse_date('7 December 2026') == compute.dt.date(2026, 12, 7)
    assert compute.parse_date('7 Dec, 2026') == compute.dt.date(2026, 12, 7)
    assert compute.parse_date('২৯ অক্টোবর ২০২৬ খ্রিস্টাব্দ') == compute.dt.date(2026, 10, 29)
    assert compute.bangla_date_text('next week') == 'next week'


def test_a_person_value_prints_as_the_name():
    from common import Values
    values = Values({'who': {'label': 'Name', 'type': 'person'}}, {'who': {'name': 'Rahim', 'designation': 'Officer'}})
    assert values.fill_template('Name : {who}') == ('Name : Rahim', False)


def test_a_blank_field_stays_a_placeholder_even_when_given(tmp_path):
    bundle = word_template(tmp_path)
    data = json.loads(bundle.read_text())
    data['spec']['fields']['memo'] = {'label': 'স্মারক নম্বর', 'blank': True, 'required': True}
    bundle.write_text(json.dumps(data))
    (tmp_path / 'c.json').write_text(json.dumps({'memo': '৪১২', 'date': '2026-12-07', 'body': 'এক।', 'copies': ['সচিব']}))
    out = tmp_path / 'out.docx'
    report = run('fill_docx.py', bundle, tmp_path / 'c.json', out)
    assert {'field': 'memo', 'label': 'স্মারক নম্বর'} in report['placeholders']
    assert report['missing_required'] == []
    first = Document(out).paragraphs[0]
    assert first.text == 'স্মারক নং- ৩৭.০১/[স্মারক নম্বর]\tতারিখ : ০৭.১২.২০২৬'
    assert [r.text for r in first.runs if r.font.highlight_color is not None] == ['[স্মারক নম্বর]']
