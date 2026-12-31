import fs from 'fs';
import path from 'path';
import JSZip from 'jszip';
import { FileMarkRejection } from 'librechat-data-provider';
import { findParagraph, readParagraphs, quoteLabel } from './text';
import { createBlockReader, paragraphsOf } from './read';
import { createLooks, readStyles } from './look';
import { eachBodyNode, openWord } from './open';

/** Shared with tests/skill/docx/test_marked_paragraphs.py, which counts the same files. */
const FIXTURES = path.join(__dirname, '../../../../../../tests/skill/docx/paragraphs');
type Expected = Record<string, Array<{ number: number; text: string }>>;
const EXPECTED: Expected = JSON.parse(
  fs.readFileSync(path.join(FIXTURES, 'paragraphs.json'), 'utf8'),
);
const SAMPLE = fs.readFileSync(path.join(__dirname, '../../documents/sample.docx'));

const numbered = (texts: string[]) => texts.map((text, index) => ({ number: index + 1, text }));

describe('readParagraphs', () => {
  it.each(Object.keys(EXPECTED))('numbers %s as the skill scripts do', async (name) => {
    const read = await readParagraphs(fs.readFileSync(path.join(FIXTURES, name)));
    expect(read.ok && numbered(read.texts)).toEqual(EXPECTED[name]);
  });

  it.each(Object.keys(EXPECTED))('numbers %s the same way for the scope check', async (name) => {
    const tick = () => undefined;
    const { xml } = await openWord(fs.readFileSync(path.join(FIXTURES, name)), tick);
    const reader = createBlockReader({
      tick,
      resolve: () => undefined,
      looks: createLooks(readStyles(undefined), () => ''),
    });
    const found: Expected[string] = [];
    eachBodyNode(
      xml,
      (node) => {
        const blocks = node.name === 'sectPr' ? [] : reader.read(node);
        found.push(...paragraphsOf(blocks).map(({ number, text }) => ({ number, text })));
      },
      tick,
    );
    expect(found).toEqual(EXPECTED[name]);
  });

  it('gives a reason, and never throws, for a file it cannot read', async () => {
    const zip = await JSZip.loadAsync(SAMPLE);
    const save = (xml: string) => {
      zip.file('word/document.xml', xml);
      return zip.generateAsync({ type: 'nodebuffer' });
    };
    const unreadable = { ok: false, reason: 'unreadable' };
    expect(await readParagraphs(Buffer.from('{\\rtf1 hello}'))).toEqual(unreadable);
    expect(await readParagraphs(SAMPLE.subarray(0, 700))).toEqual(unreadable);
    expect(await readParagraphs(await save('<w:document><w:body><w:p><w:r'))).toEqual(unreadable);
    expect(await readParagraphs(await save('<w:document><w:body><w:p>'))).toEqual(unreadable);
    expect(await readParagraphs(await save('<html/>'))).toEqual(unreadable);
    const odt = await new JSZip().file('content.xml', '<a/>').generateAsync({ type: 'nodebuffer' });
    expect(await readParagraphs(odt)).toEqual(unreadable);
    expect(await readParagraphs(SAMPLE, -1)).toEqual({ ok: false, reason: 'timeout' });
  });
});

describe('findParagraph', () => {
  const texts = [
    'Terms',
    'Signed',
    '',
    'Signed',
    'Pay in 30 days. Late fees apply.',
    'Pay in full',
  ];
  const find = (paragraph: string, quote = paragraph, occurrence = 1) =>
    findParagraph(texts, { paragraph, quote, occurrence });
  const missing = { reason: FileMarkRejection.TEXT_NOT_FOUND };

  it('takes the whole text first, by occurrence', () => {
    expect(find('Signed')).toEqual({ number: 2 });
    expect(find('Signed', 'Sign', 2)).toEqual({ number: 4 });
    expect(find('Signed', 'Signed', 3)).toEqual(missing);
  });

  it('takes a part of a paragraph only when one paragraph has it', () => {
    expect(find('Late fees apply.', 'fees')).toEqual({ number: 5 });
    expect(find('Late fees apply.', 'fees', 4)).toEqual({ number: 5 });
    expect(find('Pay in')).toEqual({ reason: FileMarkRejection.TEXT_AMBIGUOUS });
  });

  it('needs the quote in the paragraph, spaces and spelling aside', () => {
    expect(find('Terms', 'Term s')).toEqual(missing);
    expect(find('Pay\u2003in\u00a030 days. Late fees apply.', ' 30\ndays')).toEqual({ number: 5 });
    expect(find('Gone')).toEqual(missing);
    expect(find('\u00a0', '\u200b')).toEqual(missing);
  });
});

describe('quoteLabel', () => {
  it('cuts a long quote at a word and keeps letters whole', () => {
    expect(quoteLabel('within\u00a030 days')).toBe('“within 30 days”');
    expect(quoteLabel('the Supplier shall deliver every item within thirty days')).toBe(
      '“the Supplier shall deliver every item…”',
    );
    expect(quoteLabel('কি'.repeat(60))).toBe(`“${'কি'.repeat(40)}…”`);
  });
});
