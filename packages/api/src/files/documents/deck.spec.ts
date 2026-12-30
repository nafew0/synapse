import JSZip from 'jszip';
import { previewDeck, shrinkRaisedText } from './deck';

const RELS = 'ppt/slides/_rels/slide1.xml.rels';
const BACKGROUND = Buffer.from('painted background');
const PHOTO = Buffer.from('photo');

const rels = (...targets: string[]) =>
  `<Relationships>${targets
    .map((target, i) => `<Relationship Id="rId${i + 1}" Target="${target}"/>`)
    .join('')}</Relationships>`;

const deck = async (parts: Record<string, string | Buffer>): Promise<Buffer> => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types/>');
  for (const [name, content] of Object.entries(parts)) {
    zip.file(name, content);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
};

const text = async (zip: JSZip, name: string) => (await zip.file(name)?.async('string')) ?? '';

describe('previewDeck', () => {
  it('renames the backgrounds pptx-preview skips, and points the slide at them', async () => {
    const input = await deck({
      'ppt/slides/slide1.xml': '<p:sld/>',
      'ppt/media/Slide-1-image-1.png': BACKGROUND,
      'ppt/media/image-1-2.jpeg': PHOTO,
      [RELS]: rels(
        '../media/Slide-1-image-1.png',
        '../media/image-1-2.jpeg',
        'https://example.com/media/Slide-1-image-1.jpg',
      ),
    });
    const zip = await JSZip.loadAsync(await previewDeck(input));
    expect(Object.keys(zip.files).filter((name) => /media\/.+/.test(name))).toEqual([
      'ppt/media/image-1-2.jpeg',
      'ppt/media/image-Slide-1-image-1.png',
    ]);
    expect(await zip.file('ppt/media/image-Slide-1-image-1.png')?.async('nodebuffer')).toEqual(
      BACKGROUND,
    );
    expect(await text(zip, RELS)).toBe(
      rels(
        '../media/image-Slide-1-image-1.png',
        '../media/image-1-2.jpeg',
        'https://example.com/media/Slide-1-image-1.jpg',
      ),
    );
  });

  it('follows backgrounds set on layouts and masters', async () => {
    const layout = 'ppt/slideLayouts/_rels/slideLayout1.xml.rels';
    const master = 'ppt/slideMasters/_rels/slideMaster1.xml.rels';
    const input = await deck({
      'ppt/media/cover.png': BACKGROUND,
      [layout]: rels('../media/cover.png'),
      [master]: rels('/ppt/media/cover.png'),
    });
    const zip = await JSZip.loadAsync(await previewDeck(input));
    expect(await text(zip, layout)).toBe(rels('../media/image-cover.png'));
    expect(await text(zip, master)).toBe(rels('/ppt/media/image-cover.png'));
  });

  it('leaves sound and video files where the renderer looks for them', async () => {
    const input = await deck({
      'ppt/media/media1.mp4': PHOTO,
      [RELS]: rels('../media/media1.mp4'),
    });
    expect(await previewDeck(input)).toBe(input);
  });

  it('corrects charts and keeps the rest of the deck', async () => {
    const chart = '<c:chart><c:autoTitleDeleted val="1"/><c:plotArea/></c:chart>';
    const input = await deck({
      'ppt/charts/chart1.xml': chart,
      'ppt/slides/slide1.xml': '<p:sld/>',
    });
    const zip = await JSZip.loadAsync(await previewDeck(input));
    expect(await text(zip, 'ppt/charts/chart1.xml')).toContain('<c:chart><c:title>');
    expect(await text(zip, 'ppt/slides/slide1.xml')).toBe('<p:sld/>');
  });

  it('returns the same buffer when nothing changes', async () => {
    const input = await deck({
      'ppt/slides/slide1.xml': '<p:sld/>',
      'ppt/media/image1.png': PHOTO,
      [RELS]: rels('../media/image1.png'),
    });
    expect(await previewDeck(input)).toBe(input);
  });
});

describe('shrinkRaisedText', () => {
  it('shrinks citation numbers and leaves other text alone', () => {
    const body = '<a:rPr lang="en-US" sz="2000" dirty="0"/>';
    const level = '<a:rPr sz="2000" baseline="0"/>';
    expect(shrinkRaisedText(`${body}<a:rPr sz="2000" dirty="0" baseline="30000">${level}`)).toBe(
      `${body}<a:rPr sz="1320" dirty="0" baseline="30000">${level}`,
    );
  });
});
