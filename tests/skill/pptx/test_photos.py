"""Checks for the photos find_photos saves: matched to slides by subject, cropped around their subject, and credited."""
import json
import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from PIL import Image
from pptx import Presentation
from pptx.util import Inches

ROOT = Path(__file__).resolve().parents[3] / 'skill' / 'pptx'
SCRIPTS = ROOT / 'scripts'
LIST = {'type': 'list', 'items': ['Farmers get alerts by phone', 'Yields rose by 18 percent [@1]', 'Training reached 1,200 homes']}
CARDS = {'type': 'cards', 'items': [[f'Point {i}', 'A short line about it.'] for i in range(3)]}
RICE = 'farmers harvesting rice'
STREET = 'busy street in Dhaka'
REFERENCES = [{'id': '1', 'title': 'Yearbook of Agricultural Statistics', 'publisher': 'BBS', 'year': '2024', 'url': 'https://bbs.gov.bd/yearbook'}]

pytestmark = pytest.mark.skipif(
    not shutil.which('node') or subprocess.run(['node', '-e', "require('pptxgenjs')"], cwd=SCRIPTS, capture_output=True).returncode != 0,
    reason='requires Node.js and pptxgenjs')


drawn_design = pytest.mark.skipif(os.environ.get('PPTX_TEST_DESIGN', 'classic') == 'classic', reason='the classic design keeps its title across the page')


def save_photo(folder, subject, name=None, size=(1800, 1200), mark='synapse-photo:', **credit):
    folder.mkdir(parents=True, exist_ok=True)
    slug = re.sub(r'\W+', '-', subject.lower())
    credit = {'subject': subject, 'alt': f'Shows {subject}.', 'focus': [0.5, 0.5], 'width': size[0], 'height': size[1], 'title': f'Picture of {slug}',
              'creator': 'Rahim Uddin', 'source': 'Flickr', 'via': 'Openverse', 'url': f'https://www.flickr.com/photos/{slug}', 'license': 'CC BY 2.0',
              'licenseUrl': 'https://creativecommons.org/licenses/by/2.0/', **credit}
    image = Image.new('RGB', size, '#447766')
    exif = image.getexif()
    exif[0x010E] = mark + json.dumps(credit)
    image.save(folder / (name or f'photo-{slug}.jpg'), exif=exif)


def compose(folder, pages, look='rings-light', **outline):
    """`pages` is [(subject, page)]."""
    (folder / 'pages').mkdir(parents=True, exist_ok=True)
    titles = [page['title'] for _, page in pages]
    slides = [{'title': page['title'], 'subject': subject} for subject, page in pages]
    (folder / 'outline.json').write_text(json.dumps({'design': os.environ['PPTX_TEST_DESIGN'], 'palette': 'harbour', 'references': REFERENCES, 'slides': slides, **outline}))
    (folder / 'look.json').write_text(json.dumps([{'titles': titles, 'palette': 'harbour', 'cover': look}]))
    for i, (_, page) in enumerate(pages, 1):
        (folder / 'pages' / f'{i:02}.json').write_text(json.dumps(page))
    return subprocess.run(['node', str(SCRIPTS / 'compose.js'), str(folder / 'outline.json'), str(folder / 'deck.pptx')], capture_output=True, text=True)


def build(folder, pages, **outline):
    done = compose(folder, pages, **outline)
    assert done.returncode == 0, done.stderr
    return Presentation(folder / 'deck.pptx').slides, done.stdout


def named(slide, name):
    return [shape for shape in slide.shapes if shape.name == name]


def text_of(slide):
    return ' '.join(shape.text_frame.text for shape in slide.shapes if shape.has_text_frame)


def links(shape):
    return {run.text: run.hyperlink.address for p in shape.text_frame.paragraphs for run in p.runs if run.hyperlink.address}


def cover(subject='solar panels on a roof'):
    return subject, {'title': 'Farming in a changing climate', 'cover': {'subtitle': 'What the data says'}}


def page(subject, block=LIST, title='Rice farmers gain from early warnings', **extra):
    return subject, {'title': title, 'flow': [block], **extra}


def test_a_photo_goes_on_the_slide_with_its_subject_with_a_linked_credit(tmp_path):
    save_photo(tmp_path, RICE)
    slides, out = build(tmp_path, [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')])
    [photo], [credit] = named(slides[1], 'Photo'), named(slides[1], 'Photo credit')
    assert not named(slides[0], 'Photo') and not named(slides[2], 'Photo')
    assert photo._element.nvPicPr.cNvPr.get('descr') == f'Shows {RICE}.'
    assert credit.text_frame.text == 'Photo: Rahim Uddin / Flickr, CC BY 2.0'
    assert list(links(credit).values()) == ['https://www.flickr.com/photos/farmers-harvesting-rice']
    assert '1 photo placed and credited, on slide 2.' in out
    assert 'cropped' in slides[1].notes_slide.notes_text_frame.text


@drawn_design
def test_the_photo_fills_one_side_and_the_text_stays_beside_it(tmp_path):
    save_photo(tmp_path, RICE)
    slides, _ = build(tmp_path, [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')])
    [photo] = named(slides[1], 'Photo')
    assert photo.top == 0 and photo.height == pytest.approx(Inches(7.5), abs=20)
    [left, right] = [photo.left, photo.left + photo.width]
    for shape in slides[1].shapes:
        if shape.has_text_frame and shape.text_frame.text.strip() and shape.name != 'Photo credit':
            assert shape.left + shape.width <= left + 9144 or shape.left >= right - 9144, shape.text_frame.text


def shown_dpi(photo, size):
    return size[0] * (1 - photo.crop_left - photo.crop_right) / (photo.width / 914400)


@pytest.mark.parametrize('size', [(1024, 683), (1024, 638), (1000, 600)])
def test_a_small_photo_is_shown_smaller_so_that_it_stays_sharp(tmp_path, size):
    save_photo(tmp_path, RICE, size=size)
    save_photo(tmp_path, STREET, size=size)
    slides, _ = build(tmp_path, [cover(STREET), page(RICE), page('office meeting', CARDS, 'Next steps')])
    for slide in (slides[0], slides[1]):
        [photo], [credit] = named(slide, 'Photo'), named(slide, 'Photo credit')
        assert shown_dpi(photo, size) >= 129
        assert photo.left >= Inches(0.59) and photo.left + photo.width <= Inches(12.75)
        assert photo.top >= Inches(0.59) and photo.top + photo.height <= Inches(6.91)
        assert credit.left >= photo.left and credit.left + credit.width <= photo.left + photo.width


@pytest.mark.parametrize('focus, side', [([0.05, 0.5], 'left'), ([0.95, 0.5], 'right'), ([0.5, 0.5], None)])
def test_the_crop_follows_the_focus_and_never_stretches(tmp_path, focus, side):
    save_photo(tmp_path, RICE, focus=focus)
    slides, _ = build(tmp_path, [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')])
    [photo] = named(slides[1], 'Photo')
    shown = (1 - photo.crop_left - photo.crop_right) * 1800 / ((1 - photo.crop_top - photo.crop_bottom) * 1200)
    assert shown == pytest.approx(photo.width / photo.height, rel=0.01)
    assert min(photo.crop_left, photo.crop_right, photo.crop_top, photo.crop_bottom) >= -1e-4
    if side:
        assert (photo.crop_left if side == 'left' else photo.crop_right) == pytest.approx(0, abs=1e-3)
    else:
        assert photo.crop_left == pytest.approx(photo.crop_right, abs=1e-3)


@pytest.mark.parametrize('look', ['rings-light', 'rings-dark', 'waves-dark'])
def test_the_cover_takes_a_photo_on_its_right_side(tmp_path, look):
    save_photo(tmp_path, STREET)
    slides, _ = build(tmp_path, [cover(STREET), page(RICE), page('office meeting', CARDS, 'Next steps')], look=look)
    [photo] = named(slides[0], 'Photo')
    assert photo.left == pytest.approx(Inches(7.75), abs=9144)
    assert not named(slides[0], 'Figure')


def test_the_references_slide_lists_the_photos_that_were_placed(tmp_path):
    save_photo(tmp_path, RICE, title='Harvest [2] time')
    save_photo(tmp_path, STREET, title='', creator='Sadia', source='Pexels', via='', license='', licenseUrl='', url='https://www.pexels.com/photo/1/')
    slides, _ = build(tmp_path, [cover(STREET), page(RICE), page('office meeting', CARDS, 'Next steps')])
    [credits] = named(slides[3], 'Photo credits')
    assert credits.text_frame.text == 'Photos (cropped): slide 1: Sadia / Pexels; slide 2: “Harvest (2) time”, Rahim Uddin / Flickr, CC BY 2.0. Found through Openverse.'
    assert set(links(credits).values()) == {'https://www.pexels.com/photo/1/', 'https://www.flickr.com/photos/farmers-harvesting-rice', 'https://creativecommons.org/licenses/by/2.0/'}
    assert credits.top + credits.height <= Inches(6.9)


def test_a_bangla_deck_credits_in_bangla(tmp_path):
    save_photo(tmp_path, RICE)
    slides, _ = build(tmp_path, [(STREET, {'title': 'কৃষি ও জলবায়ু', 'cover': {'subtitle': 'তথ্য কী বলে'}}), page(RICE, {'type': 'list', 'items': ['কৃষক ফোনে সতর্কবার্তা পান [@1]', 'ফলন বেড়েছে']}, 'কৃষকের লাভ')])
    assert named(slides[1], 'Photo credit')[0].text_frame.text.startswith('ছবি: Rahim Uddin / Flickr')
    assert named(slides[2], 'Photo credits')[0].text_frame.text.startswith('ছবি (আংশিক দেখানো): স্লাইড ২: ')


def test_a_subject_that_was_reworded_a_little_still_matches_and_another_does_not(tmp_path):
    save_photo(tmp_path, 'farmers harvesting a rice field')
    save_photo(tmp_path, 'students in a library')
    slides, out = build(tmp_path, [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')])
    assert named(slides[1], 'Photo')
    assert sum(len(named(slide, 'Photo')) for slide in slides) == 1
    assert 'photo-students-in-a-library.jpg is on no slide' in out


def test_a_photo_replaces_the_drawing_a_page_asked_for(tmp_path):
    save_photo(tmp_path, RICE)
    title = 'Rice farmers gain from early warnings'
    slides, _ = build(tmp_path, [cover(), (RICE, {'title': title, 'columns': [{'flow': [{'type': 'figure', 'about': RICE}]}, {'flow': [LIST]}]}), page('office meeting', CARDS, 'Next steps')])
    assert named(slides[1], 'Photo') and not named(slides[1], 'Figure')


def test_a_table_keeps_the_whole_slide(tmp_path):
    save_photo(tmp_path, RICE)
    table = {'type': 'table', 'header': ['Year', 'Yield'], 'rows': [['2023', '4.1'], ['2024', '4.6']]}
    save_photo(tmp_path, STREET)
    slides, out = build(tmp_path, [cover(STREET), page(RICE, table), page('office meeting', LIST, 'Next steps')])
    assert named(slides[0], 'Photo') and not named(slides[1], 'Photo')
    assert 'page 2: its photo was left out' in out
    assert '1 photo placed and credited, on slide 1.' in out


@drawn_design
def test_long_text_goes_without_the_photo_and_is_not_credited(tmp_path):
    save_photo(tmp_path, RICE)
    long = {'type': 'list', 'items': [f'Item {i}: ' + 'farmers in the northern districts report steady gains in yield and income ' * 3 for i in range(8)]}
    subject, front = cover()
    front['cover']['figure'] = False
    slides, out = build(tmp_path, [(subject, front), page(RICE, long), page('office meeting', LIST, 'Next steps')])
    assert not any(named(slide, 'Photo') or named(slide, 'Photo credits') for slide in slides)
    assert 'placed and credited' not in out
    assert f'the photo for "{RICE}" was left out: the text needs the whole slide' in out


def test_a_photo_without_room_on_its_slide_goes_on_a_cover_that_has_none(tmp_path):
    save_photo(tmp_path, RICE)
    table = {'type': 'table', 'header': ['Year', 'Yield'], 'rows': [['2023', '4.1 [@1]'], ['2024', '4.6']]}
    slides, out = build(tmp_path, [cover(), page(RICE, table), page('office meeting', LIST, 'Next steps')])
    assert named(slides[0], 'Photo') and not named(slides[0], 'Figure') and not named(slides[1], 'Photo')
    assert 'so it is on the cover' in out and 'left out' not in out
    assert 'slide 1: ' in named(slides[3], 'Photo credits')[0].text_frame.text


@drawn_design
def test_a_fuller_slide_keeps_its_photo_in_a_narrower_strip(tmp_path):
    save_photo(tmp_path, RICE)
    save_photo(tmp_path, STREET)
    items = [[f'Reason number {i}', 'Farmers in the northern districts report steady gains in yield and income'] for i in range(5)]
    slides, _ = build(tmp_path, [cover(STREET), page(RICE, {'type': 'list', 'items': items}), page('office meeting', LIST, 'Next steps')])
    [photo] = named(slides[1], 'Photo')
    assert Inches(3.6) - 20 <= photo.width <= Inches(4.3) + 20 and photo.height == pytest.approx(Inches(7.5), abs=20)


@pytest.mark.parametrize('broken', [{'mark': 'someone-else:'}, {'width': 0}, {'subject': ''}])
def test_files_find_photos_did_not_save_are_left_alone(tmp_path, broken):
    credit = {key: value for key, value in broken.items() if key != 'subject'}
    save_photo(tmp_path, broken.get('subject', RICE), name='photo-mine.jpg', **credit)
    slides, _ = build(tmp_path, [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')])
    assert not any(named(slide, 'Photo') for slide in slides)


def test_photos_can_be_turned_off_and_are_found_one_folder_up(tmp_path):
    save_photo(tmp_path, RICE)
    pages = [cover(), page(RICE), page('office meeting', CARDS, 'Next steps')]
    slides, _ = build(tmp_path / 'qa', pages)
    assert named(slides[1], 'Photo')
    slides, _ = build(tmp_path / 'off', pages, photos=False)
    assert not named(slides[1], 'Photo')


def test_the_finished_deck_passes_the_checks(tmp_path):
    Image.new('RGB', (900, 600), '#884422').save(tmp_path / 'given.jpg')
    given = {'type': 'image', 'path': 'given.jpg', 'width': 900, 'height': 600, 'alt': 'A picture the user gave'}
    save_photo(tmp_path, RICE)
    save_photo(tmp_path, STREET)
    build(tmp_path, [cover(STREET), page(RICE), page('office meeting', given, 'Next steps')])
    done = subprocess.run(['python3', str(SCRIPTS / 'check.py'), str(tmp_path / 'deck.pptx')], capture_output=True, text=True)
    assert done.returncode == 0, done.stdout + done.stderr


@drawn_design
def test_a_long_credit_gets_a_second_line_inside_a_narrow_photo(tmp_path):
    save_photo(tmp_path, RICE, size=(1800, 3000), creator='Department of Foreign Affairs and Trade', source='Wikimedia Commons')
    full = {'type': 'cards', 'items': [[f'Season {i}', 'Growers check the forecast before they cut and dry the crop, and lose less of it to rain [@1].'] for i in range(1, 7)]}
    slides, _ = build(tmp_path, [cover(), page(RICE, full), page('office meeting', CARDS, 'Next steps')])
    [photo], [credit] = named(slides[1], 'Photo'), named(slides[1], 'Photo credit')
    text = credit.text_frame.text
    lines = -(-len(text) * 9 * 0.54 / 72 // (credit.width / 914400))
    assert credit.height >= Inches(0.15) * lines and credit.top + credit.height <= photo.top + photo.height + 20
