import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import type { FileMark } from 'librechat-data-provider';
import type { ServerRequest } from '~/types';
import { prepareVersionCheck, settleVersionCheck } from './check';

const workbook = async (value: number): Promise<Buffer> => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('Plan').addRow([value, 1]);
  return Buffer.from(await book.xlsx.writeBuffer());
};

const mark = (file_id: string, range: string): FileMark => ({
  kind: 'cells',
  file_id,
  range,
  sheet: 'Plan',
  note: 'fix',
  filename: 'plan.xlsx',
  label: `Plan!${range}`,
});

const request = (fileMarks: FileMark[] | undefined, isOn = true): ServerRequest =>
  ({ fileMarks, config: { interfaceConfig: { fileMarks: isOn } } }) as ServerRequest;

describe('prepareVersionCheck', () => {
  const current = { version: 2, messageId: 'reply-2' };

  it('is pending first, then holds what changed', async () => {
    const [previous, buffer] = await Promise.all([workbook(1), workbook(2)]);
    const req = request([mark('plan', 'A1'), mark('plan', 'B1')]);
    const check = prepareVersionCheck({
      req,
      file_id: 'plan',
      messageId: 'reply-2',
      current,
      previous,
      buffer,
    });
    const place = { kind: 'cells', sheet: 'Plan', note: 'fix' };
    expect(check?.pending).toEqual({
      ...current,
      marks: [
        { ...place, range: 'A1', label: 'Plan!A1' },
        { ...place, range: 'B1', label: 'Plan!B1' },
      ],
      check: { status: 'pending' },
    });
    const done = await check?.run();
    expect(done).toMatchObject({ ...current, check: { status: 'done' } });
    expect(done?.marks?.map(({ result }) => result)).toEqual(['done', 'unchanged']);
    expect(done?.changes).toMatchObject([{ what: 'value', mark: 1, label: 'Plan!A1' }]);
  });

  it('checks a Word document through its text marks', async () => {
    const letter = (days: number): Promise<Buffer> =>
      new JSZip()
        .file(
          'word/document.xml',
          `<w:document><w:body><w:p><w:r><w:t>Pay in ${days} days</w:t></w:r></w:p></w:body></w:document>`,
        )
        .generateAsync({ type: 'nodebuffer' });
    const place = {
      kind: 'text' as const,
      quote: '30 days',
      paragraph: 'Pay in 30 days',
      occurrence: 1,
      label: '“30 days”',
      note: 'fix',
    };
    const target = { part: 'word/document.xml', paragraph: 1 };
    const check = prepareVersionCheck({
      req: request([{ ...place, file_id: 'letter', filename: 'letter.docx', target }]),
      file_id: 'letter',
      messageId: 'reply-2',
      current,
      previous: await letter(30),
      buffer: await letter(45),
    });

    expect(check?.pending).toEqual({ ...current, marks: [place], check: { status: 'pending' } });
    expect(await check?.run()).toMatchObject({
      marks: [{ ...place, result: 'done' }],
      changes: [{ what: 'text', mark: 1, label: '“Pay in 45 days”', outside: false }],
      check: { status: 'done' },
    });
  });

  it('says that it did not run when the earlier bytes are gone', async () => {
    const check = prepareVersionCheck({
      req: request([mark('plan', 'A1')]),
      file_id: 'plan',
      messageId: 'reply-2',
      current,
      previous: null,
      buffer: await workbook(2),
    });
    expect((await check?.run())?.check).toEqual({ status: 'skipped', reason: 'no_previous' });
  });

  it.each([
    ['no marks', request(undefined), current],
    ['marks on another file', request([mark('other', 'A1')]), current],
    ['file marks off', request([mark('plan', 'A1')], false), current],
    ['no version', request([mark('plan', 'A1')]), undefined],
    ['the same bytes saved again', request([mark('plan', 'A1')]), { version: 1, messageId: 'old' }],
  ])('has nothing to check: %s', (_, req, version) => {
    const params = { req, file_id: 'plan', messageId: 'reply-2', buffer: Buffer.alloc(0) };
    expect(prepareVersionCheck({ ...params, current: version })).toBeNull();
  });
});

describe('settleVersionCheck', () => {
  const version = { version: 2, check: { status: 'pending' as const } };

  it('ends a check that a restart cut short', () => {
    expect(settleVersionCheck(version, true)).toBe(version);
    expect(settleVersionCheck(version, false)?.check).toEqual({
      status: 'skipped',
      reason: 'failed',
    });
  });
});
