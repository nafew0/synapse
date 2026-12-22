import JSZip from 'jszip';
import type { TFormatSpec } from 'librechat-data-provider';
import {
  addSheetField,
  addWordField,
  fieldNameFor,
  FieldChangeError,
  removeField,
  retagWordFile,
  updateField,
} from './fields';
import { tagWordFile, wordParagraphs } from './template';

type WordFillSpec = Extract<TFormatSpec, { kind: 'docx-fill' }>;
type SheetSpec = Extract<TFormatSpec, { kind: 'xlsx-cells' }>;

const BODY = `<w:document><w:body>
<w:p><w:r><w:t>Office order</w:t></w:r></w:p>
<w:p><w:r><w:t>Mr Karim is moved to Dhaka office.</w:t></w:r></w:p>
<w:p><w:r><w:t>Old copy one</w:t></w:r></w:p>
<w:p><w:r><w:t>Old copy two</w:t></w:r></w:p>
<w:p><w:r><w:t>By order of the Chairman, by order.</w:t></w:r></w:p>
<w:p><w:r><w:t>Office order</w:t></w:r></w:p>
</w:body></w:document>`;

const wordFile = async () => {
  const zip = new JSZip();
  zip.file('word/document.xml', BODY);
  return zip.generateAsync({ type: 'nodebuffer' });
};

const SPEC: WordFillSpec = {
  kind: 'docx-fill',
  lang: 'en',
  dropImages: [],
  edits: [
    { mode: 'text', paragraph: 1, find: 'Karim', field: 'officer', dateStyle: 'field' },
    { mode: 'list', paragraph: 2, also: [3], field: 'copies' },
  ],
  fields: {
    officer: { label: 'Officer', type: 'text', source: ['user'] },
    copies: { label: 'Copies', type: 'list', source: ['user'] },
  },
};

/** The original, its template, and the template's paragraphs, as the console would see them. */
const setUp = async () => {
  const original = await wordFile();
  const template = (await tagWordFile(original, SPEC)).buffer;
  return { original, template, lines: await wordParagraphs(template) };
};

const select = (lines: string[], index: number, text: string) => ({
  text,
  paragraph: lines[index],
  occurrence: lines.slice(0, index).filter((line) => line === lines[index]).length,
  offset: lines[index].indexOf(text),
});

describe('format fields', () => {
  it('names a field after its label, uniquely, and falls back for labels without Latin letters', () => {
    const taken = new Set(['office', 'field_2']);
    expect(fieldNameFor('Joining date', taken)).toBe('joining_date');
    expect(fieldNameFor('Office', taken)).toBe('office_2');
    expect(fieldNameFor('যোগদানের তারিখ', taken)).toBe('field_3');
  });

  it('turns selected text after a removed paragraph into a field of the uploaded file', async () => {
    const { original, template, lines } = await setUp();
    expect(lines).toHaveLength(5);
    const added = await addWordField({
      original,
      template,
      spec: SPEC,
      selection: select(lines, 3, 'the Chairman'),
      details: { label: 'Approved by', source: ['profile', 'user'] },
    });
    expect(added.field).toBe('approved_by');
    const spec = added.spec as WordFillSpec;
    expect(spec.edits[spec.edits.length - 1]).toMatchObject({ paragraph: 4, find: 'the Chairman' });
    expect(spec.fields.approved_by).toMatchObject({
      label: 'Approved by',
      source: ['profile', 'user'],
      sample: 'the Chairman',
    });
    expect((await wordParagraphs(added.buffer))[3]).toBe('By order of {{approved_by}}, by order.');
  });

  it('picks the right one of identical paragraphs and keeps a blank for the person to type', async () => {
    const { original, template, lines } = await setUp();
    const added = await addWordField({
      original,
      template,
      spec: SPEC,
      selection: select(lines, 4, 'Office order'),
      details: { label: 'Heading', source: ['web'], blank: true },
    });
    const after = await wordParagraphs(added.buffer);
    expect(after[0]).toBe('Office order');
    expect(after[4]).toBe('{{heading}}');
    expect(added.spec.fields.heading).toMatchObject({ blank: true, source: ['user'] });
  });

  it('refuses text that is already a field, repeats earlier in its paragraph, or no longer matches', async () => {
    const { original, template, lines } = await setUp();
    const add = (selection: ReturnType<typeof select>) =>
      addWordField({ original, template, spec: SPEC, selection, details: { label: 'X' } });
    await expect(add({ ...select(lines, 1, 'Mr {{officer}}'), offset: 0 })).rejects.toThrow(
      'already a field',
    );
    await expect(
      add({ ...select(lines, 3, 'order'), offset: lines[3].lastIndexOf('order') }),
    ).rejects.toThrow('appears earlier');
    await expect(
      add({ ...select(lines, 3, 'Chairman'), paragraph: 'Something else' }),
    ).rejects.toThrow('changed since you opened it');
    await expect(add(select(lines, 3, ''))).rejects.toBeInstanceOf(FieldChangeError);
  });

  it('removes a field, putting the uploaded text back, but keeps at least one', async () => {
    const original = await wordFile();
    const spec = removeField(SPEC, 'copies');
    expect(spec.fields).not.toHaveProperty('copies');
    const lines = await wordParagraphs(await retagWordFile(original, spec));
    expect(lines).toContain('Old copy two');
    expect(() => removeField(spec, 'officer')).toThrow('at least one field');
    expect(() => removeField(SPEC, 'missing')).toThrow('not in this template');
  });

  it('changes a label and source without moving the field', () => {
    const spec = updateField(SPEC, 'officer', { label: 'Officer name', source: ['profile'] });
    expect(spec.fields.officer).toMatchObject({
      label: 'Officer name',
      source: ['profile'],
      type: 'text',
    });
    expect(() => updateField(SPEC, 'officer', { label: ' ' })).toThrow('label');
  });

  it('adds a cell of an Excel form, not one in the item table or one already used', () => {
    const sheet: SheetSpec = {
      kind: 'xlsx-cells',
      sheet: 'Form',
      dropSheets: [],
      clear: ['D4', 'B12'],
      fields: { name: { label: 'Name', type: 'text', source: ['profile'], cell: 'B3' } },
      table: {
        label: 'Items',
        rows: '10:14',
        columns: { B: 'item' },
        fields: { item: { label: 'Item', type: 'text', source: ['user'] } },
        keepFormulas: [],
      },
    };
    const added = addSheetField(sheet, 'D4', { label: 'Department' });
    expect(added.spec.fields.department).toMatchObject({ cell: 'D4', label: 'Department' });
    expect((added.spec as SheetSpec).clear).toEqual(['B12']);
    expect(() => addSheetField(sheet, 'B3', { label: 'Again' })).toThrow('already a field');
    expect(() => addSheetField(sheet, 'B12', { label: 'Row' })).toThrow('item table');
    expect(() => addSheetField(sheet, 'nope', { label: 'Bad' })).toThrow('one cell');
  });
});
