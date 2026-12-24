"""Bangla text in a deck is moved to Nikosh when it names a font that cannot draw it."""
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.util import Inches, Pt

SCRIPT = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts' / 'bangla.py'


def make_deck(path, font):
    deck = Presentation()
    slide = deck.slides.add_slide(deck.slide_layouts[6])
    frame = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1)).text_frame
    for text in ('কর্মশালার লক্ষ্য', 'Workshop goals'):
        run = (frame.paragraphs[0] if not frame.paragraphs[0].runs else frame.add_paragraph()).add_run()
        run.text, run.font.name, run.font.size, run.font.bold = text, font, Pt(24), True
    deck.save(path)


def run(*args):
    return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True)


@pytest.fixture
def fonts():
    if not shutil.which('fc-list'):
        pytest.skip('requires fontconfig')


def test_windows_font_moves_to_nikosh_and_keeps_formatting(fonts, tmp_path):
    deck = tmp_path / 'deck.pptx'
    make_deck(deck, 'Nirmala UI')
    check = run(deck, '--check')
    assert check.returncode == 2
    assert 'Nirmala UI' in check.stdout

    fixed = run(deck)
    assert fixed.returncode == 0, fixed.stderr
    runs = [r for p in Presentation(deck).slides[0].shapes[0].text_frame.paragraphs for r in p.runs]
    assert [(r.text, r.font.name, r.font.size.pt, r.font.bold) for r in runs] == [
        ('কর্মশালার লক্ষ্য', 'Nikosh', 24, True),
        ('Workshop goals', 'Nirmala UI', 24, True),
    ]
    with zipfile.ZipFile(deck) as package:
        slide = package.read('ppt/slides/slide1.xml').decode()
    assert 'lang="bn-BD"' in slide
    assert '<a:cs typeface="Nikosh"/>' in slide
    assert run(deck, '--check').stdout.strip() == 'bangla: clean'


def test_installed_bangla_font_is_kept(fonts, tmp_path):
    available = subprocess.run(['fc-list', ':lang=bn', 'family'], capture_output=True, text=True).stdout
    if 'SolaimanLipi' not in available:
        pytest.skip('requires the sandbox Bangla fonts')
    deck = tmp_path / 'deck.pptx'
    make_deck(deck, 'SolaimanLipi')
    run(deck)
    fonts = {r.font.name for p in Presentation(deck).slides[0].shapes[0].text_frame.paragraphs for r in p.runs}
    assert fonts == {'SolaimanLipi'}
    assert run(deck, '--check').stdout.strip() == 'bangla: clean'
