"""Tests for skill/xlsx/scripts/check.py. Needs LibreOffice: run in the sandbox image."""
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from openpyxl import Workbook, load_workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.styles import Font

SCRIPT = Path(__file__).resolve().parents[3] / 'skill' / 'xlsx' / 'scripts' / 'check.py'
pytestmark = pytest.mark.skipif(not shutil.which('soffice'), reason='needs LibreOffice')


def budget(path):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = 'Budget'
    for row, (name, last, this) in enumerate([('ICT', 210, 260), ('Audit', 45, 50)], 2):
        for column, value in enumerate((name, last, this), 1):
            sheet.cell(row=row, column=column, value=value).font = Font(name='Arial', size=11)
    workbook.save(path)


def add_total(source, target, total='=SUM(B2:B3)'):
    workbook = load_workbook(source)
    workbook['Budget']['B4'] = total
    workbook.save(target)


def check(tmp_path, *flags):
    return subprocess.run(
        [sys.executable, SCRIPT, 'edited.xlsx', '--original', 'budget.xlsx', *flags],
        cwd=tmp_path, capture_output=True, text=True,
    )


def test_a_correct_edit_passes_every_gate(tmp_path):
    budget(tmp_path / 'budget.xlsx')
    add_total(tmp_path / 'budget.xlsx', tmp_path / 'edited.xlsx')

    result = check(tmp_path, '--allow', 'Budget!B4', '--formula', 'Budget!B4', '--expect', 'Budget!B4=255')

    assert result.returncode == 0, result.stdout + result.stderr
    assert 'structure: success' in result.stdout
    assert 'calculations: success' in result.stdout
    assert (tmp_path / 'qa' / 'edited-pages.jpg').exists()


def test_a_hardcoded_total_outside_the_allowed_range_fails(tmp_path):
    budget(tmp_path / 'budget.xlsx')
    add_total(tmp_path / 'budget.xlsx', tmp_path / 'edited.xlsx', total=255)

    result = check(tmp_path, '--allow', 'Budget!C4', '--formula', 'Budget!B4')

    assert result.returncode == 2
    assert 'formulas: FAILED' in result.stdout
    assert 'structure: FAILED' in result.stdout


def costs(path, note='Prices from the quotation.', total='=SUM(C2:C36)', price=100):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = 'Costs'
    sheet.append(['Item', 'Qty', 'Price'])
    for row in range(1, 36):
        sheet.append([f'Item {row}', row, price])
    sheet['C37'] = total
    sheet['A39'] = note
    workbook.save(path)


@pytest.fixture
def starts(tmp_path, monkeypatch):
    """Counts LibreOffice starts through a stand-in `soffice` placed first on PATH."""
    real, folder, log = shutil.which('soffice'), tmp_path / 'bin', tmp_path / 'starts'
    folder.mkdir()
    log.write_text('')
    (folder / 'soffice').write_text(f'#!/bin/sh\necho start >> "{log}"\nexec "{real}" "$@"\n')
    (folder / 'soffice').chmod(0o755)
    monkeypatch.setenv('PATH', str(folder), prepend=':')
    return lambda: len(log.read_text().splitlines())


def check_costs(tmp_path, *flags):
    return subprocess.run([sys.executable, SCRIPT, 'costs.xlsx', *flags], cwd=tmp_path, capture_output=True, text=True)


def total_in(path):
    return load_workbook(path, data_only=True)['Costs']['C37'].value


def test_one_libreoffice_start_computes_and_draws_the_page(tmp_path, starts):
    costs(tmp_path / 'costs.xlsx')
    result = check_costs(tmp_path, '--formula', 'Costs!C37')
    assert result.returncode == 0, result.stdout + result.stderr
    assert starts() == 1
    assert total_in(tmp_path / 'costs.xlsx') == 3500
    assert (tmp_path / 'qa' / 'costs-pages.jpg').exists()


def test_a_mistake_python_can_see_never_starts_libreoffice(tmp_path, starts):
    costs(tmp_path / 'costs.xlsx')
    result = check_costs(tmp_path, '--formula', 'Costs!C39')
    assert result.returncode == 2
    assert 'C37' in result.stdout
    assert starts() == 0


def test_new_wording_puts_the_saved_results_back(tmp_path, starts):
    costs(tmp_path / 'costs.xlsx')
    check_costs(tmp_path)
    costs(tmp_path / 'costs.xlsx', note='Prices from the tender.')
    result = check_costs(tmp_path, '--formula', 'Costs!C37', '--expect', 'Costs!C37=3500')
    assert result.returncode == 0, result.stdout + result.stderr
    assert starts() == 1
    assert total_in(tmp_path / 'costs.xlsx') == 3500
    assert load_workbook(tmp_path / 'costs.xlsx')['Costs']['A39'].value == 'Prices from the tender.'


def test_a_new_number_is_computed_again(tmp_path, starts):
    costs(tmp_path / 'costs.xlsx')
    check_costs(tmp_path)
    costs(tmp_path / 'costs.xlsx', price=200)
    assert check_costs(tmp_path).returncode == 0
    assert starts() == 2
    assert total_in(tmp_path / 'costs.xlsx') == 7000


def test_an_error_only_libreoffice_can_see_still_fails(tmp_path):
    costs(tmp_path / 'costs.xlsx', total='=INDEX(C2:C36,MATCH("Nothing",A2:A36,0))')
    result = check_costs(tmp_path)
    assert result.returncode == 2
    assert '#N/A' in result.stdout


def test_the_ready_made_profile_needs_no_second_start(tmp_path, starts):
    costs(tmp_path / 'costs.xlsx')
    result = subprocess.run([sys.executable, SCRIPT.parent / 'recalc.py', 'costs.xlsx'], cwd=tmp_path, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    assert starts() == 1


def test_a_failed_first_start_falls_back_to_a_profile_libreoffice_makes(tmp_path, monkeypatch):
    sys.path.insert(0, str(SCRIPT.parent))
    import recalc
    seed = recalc.seed_profile
    monkeypatch.setattr(recalc, 'seed_profile', lambda folder, macro: seed(folder, macro.replace('ThisComponent.store()', '')))
    costs(tmp_path / 'costs.xlsx')
    result = recalc.recalc(str(tmp_path / 'costs.xlsx'), timeout=60)
    assert result['status'] == 'success', result
    assert total_in(tmp_path / 'costs.xlsx') == 3500


def plain(width=30):
    """A list with nothing to compute."""
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = 'List'
    sheet.append(['Name', 'Number'])
    sheet.append(['Md. Shahidul Islam', 9666110228])
    sheet.column_dimensions['A'].width = width
    sheet.column_dimensions['B'].width = width
    return workbook


def test_a_sheet_without_formulas_never_starts_libreoffice(tmp_path, starts):
    plain().save(tmp_path / 'costs.xlsx')
    before = (tmp_path / 'costs.xlsx').read_bytes()
    result = check_costs(tmp_path)
    assert result.returncode == 0, result.stdout + result.stderr
    assert starts() == 0
    assert (tmp_path / 'costs.xlsx').read_bytes() == before
    assert result.stdout.strip().endswith('without another command.')


def test_a_sheet_without_formulas_still_says_what_does_not_fit(tmp_path):
    plain(width=6).save(tmp_path / 'costs.xlsx')
    result = check_costs(tmp_path)
    assert 'List!B2' in result.stdout and '####' in result.stdout
    assert 'Write your reply now' not in result.stdout


def test_a_chart_or_render_flag_still_draws_the_page(tmp_path, starts):
    plain().save(tmp_path / 'costs.xlsx')
    assert check_costs(tmp_path, '--render').returncode == 0
    assert starts() == 1
    workbook = plain()
    chart = BarChart()
    chart.add_data(Reference(workbook['List'], min_col=2, min_row=1, max_row=2), titles_from_data=True)
    workbook['List'].add_chart(chart, 'D2')
    workbook.save(tmp_path / 'costs.xlsx')
    assert 'Read the image once' in check_costs(tmp_path).stdout
    assert starts() == 2


def test_an_edit_without_formulas_still_passes_the_structure_gate(tmp_path, starts):
    plain().save(tmp_path / 'source.xlsx')
    workbook = plain()
    workbook['List']['A2'] = 'Alam Ahmed'
    workbook.save(tmp_path / 'costs.xlsx')
    assert check_costs(tmp_path, '--original', 'source.xlsx', '--allow', 'List!A2').returncode == 0
    refused = check_costs(tmp_path, '--original', 'source.xlsx', '--allow', 'List!B2')
    assert refused.returncode == 2 and 'structure: FAILED' in refused.stdout
    assert starts() == 0
