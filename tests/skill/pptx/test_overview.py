"""Integration check for the short-brief layout builder."""
import json
import shutil
import subprocess
from pathlib import Path
from zipfile import ZipFile

import pytest
from PIL import Image
from pptx import Presentation
from pptx.enum.text import PP_ALIGN

SCRIPT = Path(__file__).resolve().parents[3] / 'skill' / 'pptx' / 'scripts' / 'overview.js'


def has_pptxgenjs():
    return shutil.which('node') and subprocess.run(
        ['node', '-e', "require('pptxgenjs')"],
        cwd=SCRIPT.parent,
        capture_output=True,
        check=False,
    ).returncode == 0


@pytest.mark.skipif(not has_pptxgenjs(), reason='needs Node.js and pptxgenjs')
def test_overview_embeds_a_cropped_photo_editable_chart_and_sources(tmp_path):
    image = tmp_path / 'wide.jpg'
    Image.new('RGB', (1600, 800), '#006c65').save(image)
    plan = tmp_path / 'plan.json'
    plan.write_text(json.dumps({'slides': [
        {
            'kind': 'cover',
            'title': 'Network services',
            'photo': {
                'path': 'wide.jpg',
                'width': 1600,
                'height': 800,
                'credit': 'Photo: publisher',
                'url': 'https://example.org/photo',
            },
        },
        {
            'kind': 'bars',
            'title': 'Downloads were four times uploads',
            'subtitle': 'September traffic (TB)',
            'items': [{'label': 'Download', 'value': 13308.57}, {'label': 'Upload', 'value': 3297.34}],
            'source': 'Source: monthly report',
            'urls': ['https://example.org/monthly-report'],
        },
    ]}))
    result = tmp_path / 'overview.pptx'
    subprocess.run(['node', str(SCRIPT), str(plan), str(result)], check=True)

    deck = Presentation(result)
    cover, evidence = deck.slides
    picture = next(shape for shape in cover.shapes if hasattr(shape, 'crop_left'))
    assert picture.crop_left > 0
    assert picture.crop_right == picture.crop_left
    assert picture.image.blob == image.read_bytes()
    assert 'https://example.org/photo' in cover.notes_slide.notes_text_frame.text

    chart = next(shape.chart for shape in evidence.shapes if shape.has_chart)
    assert chart.value_axis.minimum_scale == 0
    assert tuple(chart.series[0].values) == (3297.34, 13308.57)
    assert 'https://example.org/monthly-report' in evidence.notes_slide.notes_text_frame.text
    with ZipFile(result) as package:
        assert any(name.startswith('ppt/embeddings/') and name.endswith('.xlsx') for name in package.namelist())
        assert b'<Company>Synapse</Company>' in package.read('docProps/app.xml')


@pytest.mark.skipif(not has_pptxgenjs(), reason='needs Node.js and pptxgenjs')
@pytest.mark.parametrize(
    ('family', 'cover', 'first_rows', 'next_rows'),
    [
        ('research-brief', 'split', 'index', 'table'),
        ('technical-report', 'type', 'table', 'index'),
        ('public-guide', 'centered', 'index', 'table'),
    ],
)
def test_theme_picks_compatible_layouts(
    tmp_path, family, cover, first_rows, next_rows,
):
    plan = tmp_path / 'plan.json'
    rows = {
        'kind': 'rows',
        'title': 'Services',
        'items': [
            {'label': 'Networking', 'detail': 'Connect a campus.'},
            {'label': 'Compute', 'detail': 'Run research workloads.'},
        ],
    }
    categories = [
        {'label': f'Category {index}', 'value': index * 10.25}
        for index in range(1, 9)
    ]
    plan.write_text(json.dumps({'themeFamily': family, 'slides': [
        {'kind': 'cover', 'title': 'Network services', 'subtitle': 'A service overview'},
        rows,
        rows,
        {
            'kind': 'bars', 'layout': 'callout', 'title': 'Traffic comparison',
            'subtitle': 'September traffic (TB)', 'takeaway': 'Category 8 had the most traffic.',
            'items': categories,
        },
    ]}))
    output = tmp_path / 'themed.pptx'
    run = subprocess.run(['node', str(SCRIPT), str(plan), str(output)], check=True, capture_output=True, text=True)
    assert f'Theme: {family} | Layouts: {cover}, {first_rows}, {next_rows}, callout' in run.stdout
    deck = Presentation(output)
    assert deck.core_properties.subject == f'Synapse theme: {family}'
    cover_slide = deck.slides[0]
    title = next(shape for shape in cover_slide.shapes
                 if shape.has_text_frame and shape.text == 'Network services')
    assert (title.text_frame.paragraphs[0].alignment == PP_ALIGN.CENTER) == (cover == 'centered')
    if family == 'research-brief':
        assert len(cover_slide.shapes) > 2
        assert str(deck.slides[1].background.fill.fore_color.rgb) == 'E0EFE6'
        assert str(deck.slides[2].background.fill.fore_color.rgb) == 'EDF5EC'
    else:
        assert len(cover_slide.shapes) == (3 if cover == 'type' else 2)
    service_titles = [
        next(shape for shape in slide.shapes if shape.has_text_frame and shape.text == 'Services')
        for slide in (deck.slides[1], deck.slides[2])
    ]
    assert service_titles[0].width != service_titles[1].width
    chart = next(shape.chart for shape in deck.slides[3].shapes if shape.has_chart)
    assert tuple(chart.series[0].values) == tuple(item['value'] for item in reversed(categories))


@pytest.mark.skipif(not has_pptxgenjs(), reason='needs Node.js and pptxgenjs')
def test_photo_layout_requires_an_asset(tmp_path):
    plan = tmp_path / 'plan.json'
    plan.write_text(json.dumps({'themeFamily': 'research-brief', 'slides': [
        {'kind': 'cover', 'title': 'Network services'},
        {'kind': 'metrics', 'layout': 'photo', 'title': 'Uptime'},
    ]}))
    output = tmp_path / 'themed.pptx'
    run = subprocess.run(['node', str(SCRIPT), str(plan), str(output)], check=False, capture_output=True, text=True)
    assert run.returncode == 2
    assert 'Use a compatible metrics layout: spotlight, hero' in run.stderr
    assert not output.exists()


@pytest.mark.skipif(not has_pptxgenjs(), reason='needs Node.js and pptxgenjs')
def test_themed_deck_with_unresolved_copy_is_not_written(tmp_path):
    plan = tmp_path / 'plan.json'
    plan.write_text(json.dumps({'themeFamily': 'research-brief', 'slides': [
        {'kind': 'cover', 'title': 'Network services'},
        {
            'kind': 'contact', 'title': 'Contact',
            'items': [{'label': 'Address', 'detail': '[confirm postal address]'}],
        },
    ]}))
    output = tmp_path / 'themed.pptx'
    run = subprocess.run(
        ['node', str(SCRIPT), str(plan), str(output)], check=False, capture_output=True, text=True,
    )
    assert run.returncode == 2
    assert 'Slide 2: Resolve or omit placeholder copy' in run.stderr
    assert not output.exists()
