"""Tests for skill/xlsx/scripts/formulas.py and reuse.py: the checks that need no LibreOffice."""
import sys
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.styles import Font

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'skill' / 'xlsx' / 'scripts'))
from formulas import inspect  # noqa: E402
from reuse import Results, snapshot  # noqa: E402


def book(**cells):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = 'Costs'
    for row, (name, quantity, price) in enumerate([('Item', 'Qty', 'Price'), ('Pen', 10, 5), ('Paper', 2, 400)], 1):
        for column, value in enumerate((name, quantity, price), 1):
            sheet.cell(row=row, column=column, value=value)
    for ref, value in cells.items():
        sheet[ref] = value
    return workbook


def problems(workbook, *args, **kwargs):
    return inspect(workbook, *args, **kwargs)[0]


def test_a_total_looked_for_in_the_wrong_cell_names_the_right_one():
    found = problems(book(C4='=SUM(C2:C3)', C5='Note'), ['Costs!C5'])
    assert len(found) == 1
    assert 'not a formula' in found[0] and 'C4' in found[0]


@pytest.mark.parametrize('formula, reason', [
    ("=SUM(Missing!A1:A3)", 'does not exist'),
    ('=XLOOKUP(A2,A2:A3,C2:C3)', 'XLOOKUP'),
    ('=TEXTJOIN(",",TRUE,A2:A3)', '_xlfn.TEXTJOIN'),
    ('=B2*A2', 'text'),
    ('=C2/D9', 'zero or a blank'),
    ('=SUM(C2:C4)', 'own cell'),
    ('=#REF!+1', '#REF!'),
])
def test_certain_mistakes_are_named(formula, reason):
    found = problems(book(C4=formula))
    assert len(found) == 1 and reason in found[0], found


@pytest.mark.parametrize('formula', [
    '=SUM(C2:C3)', '=SUM(B2*C2,C3)*(1+15%)', '=-C2^2', '=IF(D2="","",B2/D2)', '=IFERROR(C2/D9,0)',
    '=_xlfn.TEXTJOIN(",",TRUE,A2:A3)', '=VAT*2', '=SUMIFS(C2:C3,A2:A3,"Pen")', '=A2&" x"',
])
def test_good_or_undecidable_formulas_pass(formula):
    assert problems(book(D4=formula)) == []


def test_expected_values_are_compared_when_python_can_work_them_out():
    workbook = book(D2='=B2*C2', D3='=B3*C3', D4='=SUM(D2:D3)')
    assert problems(workbook, [], ['Costs!D4=850']) == []
    assert 'works out to 850' in problems(workbook, [], ['Costs!D4=900'])[0]


def test_a_range_written_backwards_covers_the_same_cells():
    assert problems(book(D4='=SUM(C3:B2)'), [], ['Costs!D4=417']) == []
    assert problems(book(D4='=SUM(C3:B2)'), [], ['Costs!D4=0']) != []


def test_a_sum_over_true_or_false_is_left_to_libreoffice():
    assert problems(book(C4=True, D4='=SUM(C2:C4)'), [], ['Costs!D4=1']) == []


def test_one_mistake_is_reported_once_and_not_for_every_cell_that_uses_it():
    found = problems(book(D2='=A2*2', D3='=B3*C3', D4='=SUM(D2:D3)', D5='=D4*2'))
    assert len(found) == 1 and 'Costs!D2' in found[0]


def test_a_formula_the_user_already_had_is_not_judged():
    original = book(D2='=A2*2')
    assert problems(book(D2='=A2*2'), original=original) == []


def test_a_sum_that_misses_the_last_row_is_pointed_out_without_failing():
    failed, notes = inspect(book(C5='=SUM(C2:C2)', C6='=SUM(C1:C2)'))
    assert failed == []
    assert any('C3' in note for note in notes)


def saved(tmp_path, workbook, name='costs.xlsx'):
    path = tmp_path / name
    workbook.save(path)
    return path, snapshot(path, load_workbook(path))


def match(tmp_path, before, after):
    path, first = saved(tmp_path, before)
    results = Results(tmp_path, 'costs')
    results.save(first, path)
    return results.match(saved(tmp_path, after)[1])


def test_wording_no_formula_reads_reuses_the_results(tmp_path):
    before = book(C4='=SUM(C2:C3)', A6='Prices from the quotation.')
    after = book(C4='=SUM(C2:C3)', A6='Prices from the tender.')
    after['Costs']['A2'].comment = Comment('Checked', 'Office')
    before['Costs']['A2'].comment = Comment('Check', 'Office')
    assert match(tmp_path, before, after) == 'same'


def test_much_longer_wording_asks_for_a_new_look(tmp_path):
    assert match(tmp_path, book(A6='Note'), book(A6='Note ' * 20)) == 'longer'


@pytest.mark.parametrize('before, after', [
    ({'C2': 5}, {'C2': 6}),
    ({'D4': '=C2'}, {'D4': '=C3'}),
    ({'D4': '=COUNTIF(A2:A3,"Pen")', 'A3': 'Pad'}, {'D4': '=COUNTIF(A2:A3,"Pen")', 'A3': 'Pen'}),
    ({'D4': '=TODAY()'}, {'D4': '=TODAY()'}),
    ({'D4': '=VAT'}, {'D4': '=VAT'}),
    ({'D4': None}, {'D4': 'New text'}),
])
def test_anything_that_could_change_a_result_or_the_page_runs_again(tmp_path, before, after):
    assert match(tmp_path, book(**before), book(**after)) != 'same'


def test_a_style_width_or_page_header_change_runs_again(tmp_path):
    styled, wide, headed = book(), book(), book()
    headed['Costs'].oddHeader.center.text = 'Draft'
    styled['Costs']['A2'].font = Font(bold=True)
    wide['Costs'].column_dimensions['A'].width = 40
    assert match(tmp_path, book(), styled) is None
    assert match(tmp_path, book(), wide) is None
    assert match(tmp_path, book(), headed) is None
