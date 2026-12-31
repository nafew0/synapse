"""Tests for editing and reading one numbered paragraph, the way a marked edit addresses it."""
import json
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from docx import Document
from docx.oxml.ns import qn
from lxml import etree

SCRIPTS = Path(__file__).resolve().parents[3] / 'skill' / 'docx' / 'scripts'
FIXTURES = Path(__file__).resolve().parent / 'paragraphs'
EXPECTED = json.loads((FIXTURES / 'paragraphs.json').read_text(encoding='utf-8'))
sys.path.insert(0, str(SCRIPTS))

from paragraphs import BODY, body_paragraphs, paragraph_text  # noqa: E402


def run(script, *args, cwd):
    return subprocess.run([sys.executable, SCRIPTS / script, *map(str, args)], cwd=cwd, capture_output=True, text=True)


def texts(path):
    with zipfile.ZipFile(path) as archive:
        root = etree.fromstring(archive.read(BODY))
    return [paragraph_text(paragraph) for paragraph in body_paragraphs(root)]


def contract(path, *paragraphs):
    document = Document()
    document.settings.element.find(qn('w:zoom')).set(qn('w:percent'), '100')
    for text in paragraphs:
        document.add_paragraph(text)
    document.sections[0].footer.paragraphs[0].text = 'Pay in 30 days'
    document.save(path)


@pytest.mark.parametrize('name', sorted(EXPECTED))
def test_paragraphs_are_numbered_and_read_as_the_server_does(name):
    found = [{'number': number, 'text': text} for number, text in enumerate(texts(FIXTURES / name), 1)]

    assert found == EXPECTED[name]


def test_replace_changes_only_the_numbered_paragraph(tmp_path):
    contract(tmp_path / 'a.docx', 'Pay in 30 days', 'Notice', 'Pay in 30 days')

    result = run('replace.py', 'a.docx', 'b.docx', '30 days', '45 days', '--paragraph', '3', '--expect', '1', cwd=tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert texts(tmp_path / 'b.docx') == ['Pay in 30 days', 'Notice', 'Pay in 45 days']
    assert Document(tmp_path / 'b.docx').sections[0].footer.paragraphs[0].text == 'Pay in 30 days'


def test_replace_reaches_a_paragraph_inside_a_nested_table(tmp_path):
    result = run('replace.py', FIXTURES / 'tables.docx', 'b.docx', 'Inner', 'Deep', '--paragraph', '5', cwd=tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert texts(tmp_path / 'b.docx')[3:6] == ['Paper', 'Deep', '']


def test_replace_takes_several_paragraphs(tmp_path):
    contract(tmp_path / 'a.docx', 'one x', 'two x', 'three x')

    result = run('replace.py', 'a.docx', 'b.docx', 'x', 'y', '--paragraph', 1, '--paragraph', 3, '--expect', 2, cwd=tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert texts(tmp_path / 'b.docx') == ['one y', 'two x', 'three y']


@pytest.mark.parametrize(
    'args, message',
    [
        (['Notice', 'x', '--paragraph', '1'], 'NOT MATCHED'),
        (['30', '45', '--paragraph', '1', '--expect', '2'], 'WRONG COUNT'),
        (['30', '45', '--paragraph', '9'], 'the body has 2 paragraphs'),
        (['30', '45', '--paragraph', '0'], 'the body has 2 paragraphs'),
    ],
)
def test_replace_writes_nothing_when_the_paragraph_does_not_have_the_phrase(tmp_path, args, message):
    contract(tmp_path / 'a.docx', 'Pay in 30 days', 'Notice')

    result = run('replace.py', 'a.docx', 'b.docx', *args, cwd=tmp_path)

    assert result.returncode == 2 and message in result.stdout
    assert not (tmp_path / 'b.docx').exists()


def test_replace_says_what_the_paragraph_reads_when_nothing_matched(tmp_path):
    contract(tmp_path / 'a.docx', 'Pay in 30 days')

    result = run('replace.py', 'a.docx', 'b.docx', '60', '45', '--paragraph', '1', cwd=tmp_path)

    assert "paragraph 1 reads: 'Pay in 30 days'" in result.stdout


@pytest.mark.parametrize(
    'written, asked, new, expected',
    [
        ('সম\u09dfসীমা ৩০ দিন', 'সম\u09af\u09bcসীমা ৩০', 'মেয়াদ ৪৫', 'মেয়াদ ৪৫ দিন'),
        ('within\u00a030  days of', 'within 30 days', 'in 45 days', 'in 45 days of'),
        ('ব্\u200dযাংক হিসাব', 'ব্যাংক', 'তহবিল', 'তহবিল হিসাব'),
    ],
)
def test_a_marks_text_matches_when_only_its_spelling_in_unicode_differs(tmp_path, written, asked, new, expected):
    contract(tmp_path / 'a.docx', written)

    result = run('replace.py', 'a.docx', 'b.docx', asked, new, '--paragraph', '1', '--expect', '1', cwd=tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert Document(tmp_path / 'b.docx').paragraphs[0].text == expected


def test_a_loose_match_never_cuts_a_letter_from_its_vowel_sign(tmp_path):
    contract(tmp_path / 'a.docx', 'কা\u00a0খ')

    result = run('replace.py', 'a.docx', 'b.docx', 'ক খ', 'x', '--paragraph', '1', cwd=tmp_path)

    assert result.returncode == 2 and 'NOT MATCHED' in result.stdout


def test_without_a_paragraph_the_phrase_must_match_letter_for_letter(tmp_path):
    contract(tmp_path / 'a.docx', 'within\u00a030 days')

    result = run('replace.py', 'a.docx', 'b.docx', 'within 30 days', 'x', cwd=tmp_path)

    assert result.returncode == 2


def test_outline_prints_the_numbered_paragraph_and_its_neighbours(tmp_path):
    alone = run('outline.py', FIXTURES / 'tables.docx', '--paragraph', '5', cwd=tmp_path)
    around = run('outline.py', FIXTURES / 'tables.docx', '--paragraph', '5', '--context', '1', cwd=tmp_path)
    outside = run('outline.py', FIXTURES / 'tables.docx', '--paragraph', '12', cwd=tmp_path)

    assert alone.stdout == '> 5 [Normal] in a table Inner\n', alone.stderr
    assert [line.split(' [')[0] for line in around.stdout.splitlines()] == ['  4', '> 5', '  6']
    assert '(empty)' in around.stdout
    assert outside.returncode == 2 and 'the body has 11 paragraphs' in outside.stdout
