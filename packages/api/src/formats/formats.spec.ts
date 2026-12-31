import http from 'http';
import sharp from 'sharp';
import JSZip from 'jszip';
import ExcelJS from 'exceljs';
import { FORMAT_WORD_FILE_HINT } from 'librechat-data-provider';
import type { AddressInfo } from 'net';
import type { TFormatSpec } from 'librechat-data-provider';
import type { IKbFormat, KbFormatUpdate } from '@librechat/data-schemas';
import type { FormatFile, LoadedFormat } from './tool';
import type { KbFileStore } from '~/kb/store';
import {
  formatSlug,
  describeFormat,
  buildFormatFiles,
  createInstitutionFormatTool,
  buildInstitutionFormatInstructions,
} from './tool';
import { getInstitutionFormatCatalog, forgetInstitutionFormats } from './catalog';
import { createFormatDrafter, withNameLine } from './draft';
import { extractJsonObject } from './model';
import { readDocx, readStyles, describeDocx, readDocumentXml } from './docx';
import { toLines } from './pdf';
import { dumpWorkbook } from './dump';
import { tagWordFile, unwrapFillSpots, coverMarkedSpots } from './template';
import { readWorkbookCells, sheetTemplate } from './sheet';

jest.mock('@librechat/data-schemas', () => ({
  ...jest.requireActual('@librechat/data-schemas'),
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const xlsxSpec: TFormatSpec = {
  kind: 'xlsx-cells',
  sheet: 'Form',
  dropSheets: [],
  clear: [],
  fields: {
    ref_no: {
      label: 'Requisition No.',
      type: 'text',
      cell: 'A5',
      sample: 'ICT/2026/117',
      blank: true,
      source: ['user'],
    },
    requester: {
      label: 'Requester',
      type: 'text',
      cell: 'A6',
      sample: 'Md Karim',
      source: ['profile', 'memory'],
      required: true,
    },
    words: {
      label: 'Amount in words',
      type: 'text',
      cell: 'A19',
      computed: 'words_en',
      source: ['user'],
    },
  },
  table: {
    label: 'Items',
    rows: '12:17',
    columns: { A: 'serial', B: 'description', D: 'unit_cost' },
    fields: {
      serial: { label: 'Sl.', type: 'text', source: ['user'] },
      description: { label: 'Description', type: 'text', source: ['user'] },
      unit_cost: { label: 'Unit cost', type: 'number', source: ['user', 'web'], estimate: true },
    },
    serialColumn: 'A',
    keepFormulas: ['E'],
  },
};

const docxSpec: TFormatSpec = {
  kind: 'docx-layout',
  lang: 'bn',
  page: { size: 'A4', marginsMm: [20, 20, 20, 25], sizePt: 12 },
  letterhead: {
    logo: 'logo.png',
    logoAlign: 'left',
    logoWidthMm: 18,
    logoCaption: [],
    lines: [{ text: 'বিশ্ববিদ্যালয়' }],
    ruleBelow: true,
  },
  blocks: [{ kind: 'paragraphs', field: 'body', align: 'justify' }],
  fields: { body: { label: 'বিবরণ', type: 'text', source: ['user'], required: true } },
};

const loaded = (spec: TFormatSpec, name = 'Purchase requisition'): LoadedFormat => ({
  id: '65a1b2c3d4e5f60718293a4b',
  name,
  spec,
  original: spec.kind === 'xlsx-cells' ? { extension: '.xlsx', buffer: Buffer.from('xlsx') } : null,
  assets: spec.kind === 'docx-layout' ? [{ name: 'logo.png', buffer: Buffer.from('png') }] : [],
});

describe('format files for the sandbox', () => {
  it('names files after the format, falling back to its id', () => {
    expect(formatSlug('Purchase requisition', 'abc123456')).toBe('purchase-requisition');
    expect(formatSlug('অফিস আদেশ', '65a1b2c3d4e5f60718293a4b')).toBe('format-293a4b');
  });

  it('bundles an Excel form with its original', () => {
    const files = buildFormatFiles(loaded(xlsxSpec));
    expect(files.map((file) => file.filename)).toEqual([
      'purchase-requisition.format.json',
      'purchase-requisition.xlsx',
    ]);
    const bundle = JSON.parse(files[0].buffer.toString());
    expect(bundle.original).toBe('purchase-requisition.xlsx');
    expect(bundle.spec.sheet).toBe('Form');
  });

  it('renames a Word layout’s logo and points the spec at it', () => {
    const files = buildFormatFiles(loaded(docxSpec, 'UGC office order'));
    expect(files.map((file) => file.filename)).toEqual([
      'ugc-office-order.format.json',
      'ugc-office-order-logo.png',
    ]);
    const bundle = JSON.parse(files[0].buffer.toString());
    expect(bundle.spec.letterhead.logo).toBe('ugc-office-order-logo.png');
    expect(bundle.original).toBeNull();
    expect(docxSpec.kind === 'docx-layout' && docxSpec.letterhead.logo).toBe('logo.png');
  });

  it('tells the model the command, the profile and how to treat each field', () => {
    const format = loaded(xlsxSpec);
    const text = describeFormat(format, buildFormatFiles(format), {
      name: 'Rahim',
      email: 'r@x.test',
    });
    expect(text).toContain('fill_xlsx.py /mnt/data/purchase-requisition.format.json');
    expect(text).toContain('name "Rahim"');
    expect(text).toContain(
      'ref_no: Requisition No. — always left as a placeholder for the user to type in the file',
    );
    expect(text).not.toContain('ICT/2026/117');
    expect(text).not.toContain('Md Karim');
    expect(text).toContain('requester: Requester; text; sources: profile → memory; required');
    expect(text).toContain('words: Amount in words — worked out by the script');
    expect(text).toContain('unit_cost: Unit cost; number; sources: user → web');
    expect(text).not.toMatch(/- serial:/);
  });
});

describe('institution_format tool', () => {
  const catalog = [
    {
      id: 'f1',
      name: 'Purchase requisition',
      category: 'requisition',
      usedFor: 'Buying goods',
      kind: 'xlsx-cells' as const,
    },
    {
      id: 'f2',
      name: 'Conveyance claim',
      category: 'claim',
      usedFor: 'Local trips',
      kind: 'xlsx-cells' as const,
    },
  ];

  it('lists formats with what they are used for in the instructions', () => {
    const text = buildInstitutionFormatInstructions(catalog);
    expect(text).toContain('- f1 · Purchase requisition (requisition, Excel form): Buying goods');
    expect(text).toContain('ask the user which one');
  });

  it('stages files and answers with the fields', async () => {
    const staged: FormatFile[][] = [];
    const tool = createInstitutionFormatTool({
      listFormats: async () => catalog,
      loadFormat: async (id) => (id === 'f1' ? loaded(xlsxSpec) : null),
      stage: (files) => {
        staged.push(files);
        return true;
      },
      profile: { name: 'Rahim' },
    });
    const listed = await tool.invoke({ action: 'list' });
    expect(listed).toContain('f2 · Conveyance claim');
    const unknown = await tool.invoke({ action: 'get', format_id: 'nope' });
    expect(unknown).toContain('No approved format');
    expect(staged).toHaveLength(0);
    const got = await tool.invoke({ action: 'get', format_id: 'f1' });
    expect(got).toContain('/mnt/data/purchase-requisition.xlsx');
    expect(staged[0]).toHaveLength(2);
  });

  it('says so when the agent has no sandbox', async () => {
    const tool = createInstitutionFormatTool({
      listFormats: async () => [],
      loadFormat: async () => loaded(xlsxSpec),
      stage: () => false,
      profile: {},
    });
    expect(await tool.invoke({ action: 'get', format_id: 'f1' })).toContain('no code sandbox');
  });

  it('caches a tenant’s catalog for a minute', async () => {
    const load = jest.fn(async () => catalog);
    forgetInstitutionFormats('t1');
    await getInstitutionFormatCatalog('t1', load, 0);
    await getInstitutionFormatCatalog('t1', load, 59_000);
    await getInstitutionFormatCatalog('t1', load, 61_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(await getInstitutionFormatCatalog(null, load)).toEqual([]);
  });
});

describe('drafting', () => {
  it('reads JSON out of a fenced reply', () => {
    expect(extractJsonObject('Here:\n```json\n{"a": {"b": 1}}\n```')).toEqual({ a: { b: 1 } });
    expect(() => extractJsonObject('no json')).toThrow('JSON object');
  });

  it('lists cells, merges and formulas of every sheet', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Form');
    sheet.getCell('A1').value = 'Name: Sample';
    sheet.getCell('A1').font = { bold: true };
    sheet.getCell('E2').value = { formula: 'C2*D2' } as ExcelJS.CellFormulaValue;
    sheet.mergeCells('A3:C3');
    sheet.getCell('A3').value = 'Remarks';
    workbook.addWorksheet('Copy').getCell('B2').value = 42;
    const listing = await dumpWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(listing).toContain('## Sheet "Form"');
    expect(listing).toContain('A1 [bold]: "Name: Sample"');
    expect(listing).toContain('E2: formula =C2*D2');
    expect(listing).toContain('Merged: A3:C3');
    expect(listing).toContain('## Sheet "Copy"');
    expect(listing).toContain('B2: 42');
  });

  describe('against a model server', () => {
    let server: http.Server;
    let replies: string[];
    let requests: Array<{ model: string; messages: unknown[]; reasoning?: { effort: string } }>;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          requests.push(JSON.parse(body));
          const content = replies.shift() ?? '{}';
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { cost: 0.001 } }));
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    });

    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    beforeEach(() => {
      replies = [];
      requests = [];
    });

    const setup = (status: IKbFormat['status'] = 'drafting') => {
      const updates: KbFormatUpdate[] = [];
      const saved: Buffer[] = [];
      const store: KbFileStore = {
        save: async ({ buffer }) => {
          saved.push(buffer);
          return `kb/t/${saved.length}.png`;
        },
        read: async () => Buffer.alloc(0),
        remove: async () => undefined,
        size: async () => 0,
      };
      const { port } = server.address() as AddressInfo;
      const drafter = createFormatDrafter({
        methods: {
          updateKbFormat: async (_id, update) => {
            updates.push(update);
            return null;
          },
          getKbFormat: async () => ({ name: 'scan', status, assets: [] }) as unknown as IKbFormat,
        },
        store,
        model: {
          apiUrl: `http://127.0.0.1:${port}`,
          apiKey: 'test',
          textModel: 'text-model',
          visionModel: 'vision-model',
          timeoutMs: 5000,
        },
      });
      return { drafter, updates, saved };
    };

    it('drafts a picture, crops its logo and asks again when the spec is invalid', async () => {
      const page = await sharp({
        create: { width: 400, height: 560, channels: 3, background: '#ffffff' },
      })
        .jpeg()
        .toBuffer();
      replies.push(
        JSON.stringify({ name: 'Office order', spec: { kind: 'docx-layout', blocks: [] } }),
        JSON.stringify({
          name: 'Office order',
          category: 'office-order',
          usedFor: 'Postings and transfers of staff',
          logoBox: [0.1, 0.05, 0.2, 0.12],
          spec: { ...docxSpec, letterhead: { ...docxSpec.letterhead, logo: 'logo.png' } },
        }),
      );
      const { drafter, updates, saved } = setup();
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: page,
        mimeType: 'image/jpeg',
        title: 'scan',
      });

      expect(requests.map((request) => request.model)).toEqual(['vision-model', 'vision-model']);
      expect(JSON.stringify(requests[1].messages)).toContain('The spec has these problems');
      expect(requests[0].reasoning).toBeUndefined();
      expect(requests[1].reasoning).toEqual({ effort: 'high' });
      expect(saved).toHaveLength(1);
      const { width } = await sharp(saved[0]).metadata();
      expect(width).toBeGreaterThan(35);
      expect(width).toBeLessThan(50);
      const done = updates[updates.length - 1]!;
      expect(done.status).toBe('draft');
      expect(done.name).toBe('Office order');
      expect(done.category).toBe('office-order');
      expect(done.usedFor).toBe('Postings and transfers of staff');
      expect(done.assets).toEqual([{ name: 'logo.png', fileRef: 'kb/t/1.png' }]);
      expect(done.checks).toEqual([FORMAT_WORD_FILE_HINT]);
    });

    it('fails clearly for unsupported files and when the model never fits the schema', async () => {
      const { drafter, updates } = setup();
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: Buffer.from('old Word'),
        mimeType: 'application/msword',
        title: 'x',
      });
      expect(updates[updates.length - 1]).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('Word files (.docx)'),
      });

      replies.push('{"spec": {}}', '{"spec": {}}');
      const workbook = new ExcelJS.Workbook();
      workbook.addWorksheet('Form').getCell('A1').value = 'Name:';
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        title: 'Form',
      });
      expect(requests.map((request) => request.model)).toEqual(['text-model', 'text-model']);
      expect(updates[updates.length - 1]).toMatchObject({ status: 'failed' });
    });

    const wordFile = async () => {
      const zip = new JSZip();
      zip.file(
        'word/document.xml',
        `<w:document><w:body>
<w:p><w:r><w:t>Ref: ABC/</w:t></w:r><w:r><w:t>17</w:t></w:r></w:p>
<w:p><w:r><w:t>Old body text.</w:t></w:r></w:p>
</w:body></w:document>`,
      );
      return zip.generateAsync({ type: 'nodebuffer' });
    };

    const fillSpec = (find: string) => ({
      name: 'Notice',
      category: 'notice',
      usedFor: 'Notices to staff',
      spec: {
        kind: 'docx-fill',
        edits: [
          { mode: 'text', paragraph: 0, find, field: 'ref' },
          { mode: 'paragraphs', paragraph: 1, field: 'body' },
        ],
        fields: { ref: { label: 'Ref', neverGuess: true }, body: { label: 'Body' } },
      },
    });

    it('keeps a Word file to fill in place, asking again with high effort when a spot is not in it', async () => {
      replies.push(
        JSON.stringify(fillSpec('18')),
        JSON.stringify(fillSpec('17')),
        '{"problems": []}',
      );
      const { drafter, updates, saved } = setup();
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: await wordFile(),
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        title: 'Notice',
      });
      expect(requests.map((request) => request.model)).toEqual([
        'text-model',
        'text-model',
        'text-model',
      ]);
      expect(JSON.stringify(requests[0].messages)).toContain('P0: \\"Ref: ABC/17\\"');
      expect(JSON.stringify(requests[1].messages)).toContain('P0 does not contain');
      expect(requests[1].reasoning).toEqual({ effort: 'high' });
      expect(JSON.stringify(requests[2].messages)).toContain('P0: \\"Ref: ABC/{{ref}}\\"');
      expect(updates[updates.length - 1]).toMatchObject({
        status: 'draft',
        kind: 'docx-fill',
        checks: [],
        assets: [{ name: 'template.docx', fileRef: 'kb/t/1.png' }],
      });
      const xml = await (await JSZip.loadAsync(saved[0]))
        .file('word/document.xml')!
        .async('string');
      expect(xml).toContain(
        '<w:t>Ref: ABC/</w:t></w:r><w:r><w:t xml:space="preserve">{{ref}}</w:t>',
      );
      expect(xml).toContain('{{body}}');
      expect(xml).not.toContain('Old body');
    });

    it('redrafts a Word format when its template still shows the old document, and keeps what is left for the admin', async () => {
      const zip = new JSZip();
      zip.file(
        'word/document.xml',
        `<w:document><w:body>
<w:p><w:r><w:t>To: Karim Uddin</w:t></w:r></w:p>
<w:p><w:r><w:t>Karim Uddin joins on 3 May.</w:t></w:r></w:p>
</w:body></w:document>`,
      );
      const spec = (edits: unknown[]) => ({
        name: 'Letter',
        spec: {
          kind: 'docx-fill',
          edits,
          fields: { name: { label: 'Name' }, body: { label: 'Body' } },
        },
      });
      replies.push(
        JSON.stringify(spec([{ mode: 'text', paragraph: 0, find: 'Karim Uddin', field: 'name' }])),
        '{"problems": []}',
        JSON.stringify(
          spec([
            { mode: 'text', paragraph: 0, find: 'Karim Uddin', field: 'name' },
            { mode: 'paragraphs', paragraph: 1, field: 'body' },
          ]),
        ),
        '{"problems": [{"where": "P0", "text": "To:", "why": "check the label"}]}',
        JSON.stringify(
          spec([
            { mode: 'text', paragraph: 0, find: 'Karim Uddin', field: 'name' },
            { mode: 'paragraphs', paragraph: 1, field: 'body' },
          ]),
        ),
        '{"problems": [{"where": "P0", "text": "To:", "why": "check the label"}]}',
      );
      const { drafter, updates } = setup();
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        title: 'Letter',
      });
      expect(requests.map((request) => request.reasoning?.effort)).toEqual([
        undefined,
        'medium',
        'high',
        'medium',
        'high',
        'medium',
      ]);
      expect(JSON.stringify(requests[2].messages)).toContain(
        'P1 still shows \\"Karim Uddin\\", the sample\'s value of {{name}}, outside a tag',
      );
      expect(updates[updates.length - 1]).toMatchObject({
        status: 'draft',
        checks: ['P0: "To:" (check the label)'],
      });
    });

    it('rebuilds the layout of a Word file that cannot be filled in place', async () => {
      replies.push(
        JSON.stringify(fillSpec('99')),
        JSON.stringify(fillSpec('98')),
        JSON.stringify({ name: 'Notice', spec: docxSpec }),
      );
      const { drafter, updates } = setup();
      await drafter.draft({
        tenantId: 't1',
        formatId: 'f1',
        buffer: await wordFile(),
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        title: 'Notice',
      });
      expect(requests).toHaveLength(3);
      expect(JSON.stringify(requests[2].messages)).toContain('There is no picture');
      expect(updates[updates.length - 1]).toMatchObject({ status: 'draft', kind: 'docx-layout' });
    });
  });
});

describe('tagWordFile', () => {
  it('tags spots across runs, keeps list numbers, removes old paragraphs and seals, and keeps a lone cell paragraph', async () => {
    const zip = new JSZip();
    zip.file(
      'word/document.xml',
      `<w:document><w:body>
<w:p><w:r><w:t>স্মারক নং- ৩৭.০১/</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>১২</w:t></w:r><w:r><w:t>৩৪ তারিখ : ২২ অগ্রহায়ণ ১৪৩৩</w:t></w:r></w:p>
<w:p><w:r><w:t>Old &amp; first.</w:t></w:r></w:p>
<w:p><w:r><w:t>Old second.</w:t></w:r><w:r><w:drawing><wp:extent cx="720000" cy="720000"/></w:drawing></w:r></w:p>
<w:p><w:r><w:t>১।	প্রাপক এক</w:t></w:r></w:p>
<w:p><w:r><w:t>২।	প্রাপক দুই</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Handwritten note</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p/>
</w:body></w:document>`,
    );
    const spec: TFormatSpec = {
      kind: 'docx-fill',
      lang: 'bn',
      edits: [
        { mode: 'text', paragraph: 0, find: '১২৩৪', field: 'memo', dateStyle: 'field' },
        {
          mode: 'text',
          paragraph: 0,
          find: '২২ অগ্রহায়ণ ১৪৩৩',
          field: 'date',
          dateStyle: 'bangla_calendar',
        },
        { mode: 'paragraphs', paragraph: 1, also: [2], field: 'body' },
        { mode: 'list', paragraph: 3, also: [4], field: 'copies' },
        { mode: 'remove', paragraph: 5 },
        { mode: 'text', paragraph: 6, field: 'note', dateStyle: 'field' },
      ],
      dropImages: [0],
      fields: {
        memo: { label: 'Memo', type: 'text', source: ['user'] },
        date: { label: 'Date', type: 'date', source: ['user'] },
        body: { label: 'Body', type: 'text', source: ['user'] },
        copies: { label: 'Copies', type: 'list', source: ['user'] },
        note: { label: 'Note', type: 'text', source: ['user'] },
      },
    };
    const template = await tagWordFile(await zip.generateAsync({ type: 'nodebuffer' }), spec);
    const { paragraphs, images } = readDocumentXml(
      await (await JSZip.loadAsync(template.buffer)).file('word/document.xml')!.async('string'),
    );
    expect(paragraphs.map((p) => p.text)).toEqual([
      'স্মারক নং- ৩৭.০১/{{memo}} তারিখ : {{date|bangla_calendar}}',
      '{{body}}',
      '১।\t{{copies}}',
      '',
      '{{note}}',
    ]);
    expect(images).toEqual([]);
    expect(template.problems).toEqual([]);
    expect(template.view).toContain('P2: (removed)');
    expect(template.spots.map((spot) => spot.sample)).toContain('প্রাপক দুই');
  });
});

describe('sheetTemplate', () => {
  it('shows the form as it starts and flags lost words, labels and formulas', async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Form');
    sheet.getCell('A1').value = 'Purchase requisition';
    sheet.getCell('A2').value = 'Name: Md Karim';
    sheet.getCell('A3').value = 'Dept:';
    sheet.getCell('B3').value = 'ICT';
    sheet.getCell('A4').value = 'Phone: 017';
    sheet.getCell('A5').value = 'Requisition No. ';
    sheet.getCell('B12').value = 'Old item';
    sheet.getCell('E12').value = { formula: 'C12*D12' } as ExcelJS.CellFormulaValue;
    sheet.getCell('E18').value = { formula: 'SUM(E12:E17)' } as ExcelJS.CellFormulaValue;
    const cells = await readWorkbookCells(Buffer.from(await workbook.xlsx.writeBuffer()));
    const { view, problems } = sheetTemplate(cells, {
      ...(xlsxSpec as Extract<TFormatSpec, { kind: 'xlsx-cells' }>),
      fields: {
        name: {
          label: 'Name',
          type: 'text',
          source: ['user'],
          cell: 'A2',
          template: 'Name: {name}',
        },
        dept: { label: 'Dept', type: 'text', source: ['user'], cell: 'A3' },
        phone: {
          label: 'Phone',
          type: 'text',
          source: ['user'],
          cell: 'A4',
          template: 'Tel {phone}',
        },
        total: { label: 'Total', type: 'number', source: ['user'], cell: 'E18' },
        ref: {
          label: 'Ref',
          type: 'text',
          source: ['user'],
          cell: 'A5',
          template: 'Requisition No. {ref}',
        },
        who: { label: 'Who', type: 'text', source: ['user'], cell: 'A7', template: 'By {person}' },
      },
    });
    expect(problems).toEqual([
      'A3: field "dept" would write over the label "Dept:"; its value goes in the cell beside it, or give it a "template"',
      'A4: the cell reads "Phone: 017" but the template "Tel {phone}" would print other words; keep every printed word and replace only the values',
      'E18: field "total" would write over a formula',
      'A7: the template of "who" has {person}, which is not a field; add it to "fields" or use an existing field\'s name',
    ]);
    expect(view).toContain('A2: "Name: {{name}}"');
    expect(view).toContain('B3: "ICT"');
    expect(view).toContain('B12: {{items.description}}');
    expect(view).toContain('A12: (row number)');
    expect(view).toContain('Rows 13-17: more item rows like row 12');
  });
});

describe('readDocumentXml', () => {
  it('numbers paragraphs in document order, with table cells, text boxes, entities and pictures', () => {
    const xml = `<?xml version="1.0"?><w:document><w:body>
<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>Title &amp; more</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>a</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl>
<w:p><w:r><w:t xml:space="preserve">Outer </w:t></w:r><w:r><w:drawing><wp:extent cx="720000" cy="360000"/><w:txbxContent><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r><w:r><w:t>end</w:t></w:r></w:p>
</w:body></w:document>`;
    const { paragraphs, images } = readDocumentXml(xml);
    expect(paragraphs.map((p) => p.text)).toEqual(['Title & more', 'a', '', 'Outer end', 'Inner']);
    expect(paragraphs[0]).toMatchObject({ align: 'center', bold: true, sizePt: 16 });
    expect(paragraphs[2].cell).toBe('T0 r0 c1');
    expect(images).toEqual([{ index: 0, paragraph: 3, widthMm: 20, heightMm: 10 }]);
  });
});

const STYLES = `<w:styles>
<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/><w:szCs w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="Strong"><w:rPr><w:b/></w:rPr></w:style>
</w:styles>`;

const MARKED_BODY = `<w:document><w:body>
<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Office order</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Name: </w:t></w:r><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>Rahim Uddin</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">To: </w:t></w:r><w:sdt><w:sdtPr><w:alias w:val="Addressee"/><w:tag w:val="addressee"/><w:dataBinding w:xpath="/a"/></w:sdtPr><w:sdtContent><w:r><w:rPr><w:rStyle w:val="PlaceholderText"/></w:rPr><w:t>Click to enter</w:t></w:r></w:sdtContent></w:sdt></w:p>
<w:p><w:r><w:t xml:space="preserve">Dear </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> MERGEFIELD FirstName \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>«FirstName»</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Phone: </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Phone1"/></w:ffData></w:fldChar></w:r><w:r><w:instrText>FORMTEXT</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>01700</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:fldSimple w:instr=" MERGEFIELD Office "><w:r><w:t>«Office»</w:t></w:r></w:fldSimple></w:p>
<w:p><w:r><w:t>Signature: ____________  Designation: ______</w:t></w:r></w:p>
<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Contents</w:t></w:r></w:p></w:sdtContent></w:sdt>
</w:body></w:document>`;

const DATED_HEADER = `<w:hdr><w:p><w:r><w:t>BDREN</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Memo: 37.01/</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>1234</w:t></w:r></w:p></w:hdr>`;
const PAGED_FOOTER = `<w:ftr><w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`;

async function markedWordFile(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('word/document.xml', MARKED_BODY);
  zip.file('word/styles.xml', STYLES);
  zip.file('word/header1.xml', DATED_HEADER);
  zip.file('word/footer1.xml', PAGED_FOOTER);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('readDocx', () => {
  it('resolves each run through its styles and finds headers, footers and marked spots', async () => {
    const listing = await readDocx(await markedWordFile());
    const [title, name] = listing.paragraphs;
    expect(title).toMatchObject({ style: 'Title', align: 'center', bold: true, sizePt: 16 });
    expect(name.runs).toEqual([
      { text: 'Name: ', bold: false, italic: false, underline: false, sizePt: 12 },
      { text: 'Rahim Uddin', bold: true, italic: false, underline: false, sizePt: 12 },
    ]);
    expect(listing.parts.map((part) => [part.name, part.role])).toEqual([
      ['header1', 'header'],
      ['footer1', 'footer'],
    ]);
    expect(listing.parts[0].paragraphs[1].runs[1]).toMatchObject({ text: '1234', bold: true });
    expect(
      listing.marks.map(({ part, paragraph, kind, name, text }) => [
        part,
        paragraph,
        kind,
        name,
        text,
      ]),
    ).toEqual([
      ['body', 2, 'content-control', 'addressee', 'Click to enter'],
      ['body', 3, 'merge-field', 'FirstName', '«FirstName»'],
      ['body', 4, 'form-field', 'Phone1', '01700'],
      ['body', 5, 'merge-field', 'Office', '«Office»'],
      ['body', 6, 'blank', 'Signature', '____________'],
      ['body', 6, 'blank', 'Designation', '______'],
    ]);
    const described = describeDocx(listing);
    expect(described).toContain('Header part "header1" (its edits give "part": "header1"):');
    expect(described).toContain('runs: "Name: " · bold "Rahim Uddin"');
    expect(described).toContain('- P3 merge field "FirstName": "«FirstName»"');
  });

  it('reads a Bangla run at its complex-script size', () => {
    const { paragraphs } = readDocumentXml(
      '<w:document><w:body><w:p><w:r><w:t>তারিখ</w:t></w:r></w:p></w:body></w:document>',
      readStyles(STYLES),
    );
    expect(paragraphs[0].runs[0].sizePt).toBe(13);
  });
});

describe('unwrapFillSpots', () => {
  it('turns controls and merge or form fields into plain runs and leaves other fields and galleries', () => {
    const plain = unwrapFillSpots(MARKED_BODY);
    expect(plain).not.toMatch(/MERGEFIELD|FORMTEXT|w:dataBinding|PlaceholderText|<w:tag /);
    expect(plain).toContain('w:docPartGallery');
    expect(readDocumentXml(plain).paragraphs.map((p) => p.text)).toEqual(
      readDocumentXml(MARKED_BODY).paragraphs.map((p) => p.text),
    );
    expect(readDocumentXml(plain).marks.filter((mark) => mark.kind !== 'blank')).toEqual([]);
    expect(unwrapFillSpots(PAGED_FOOTER)).toBe(PAGED_FOOTER);
  });
});

describe('tagWordFile in every part', () => {
  it('tags a header value in its own run, covers marked spots the spec missed, and keeps page numbers', async () => {
    const buffer = await markedWordFile();
    const listing = await readDocx(buffer);
    const drafted: Extract<TFormatSpec, { kind: 'docx-fill' }> = {
      kind: 'docx-fill',
      lang: 'en',
      edits: [
        {
          mode: 'text',
          part: 'header1',
          paragraph: 1,
          find: '1234',
          field: 'memo',
          dateStyle: 'field',
        },
        { mode: 'text', paragraph: 1, find: 'Rahim Uddin', field: 'name', dateStyle: 'field' },
        {
          mode: 'text',
          paragraph: 3,
          find: '«FirstName»',
          field: 'first_name',
          dateStyle: 'field',
        },
      ],
      dropImages: [],
      fields: {
        memo: { label: 'Memo', type: 'text', source: ['user'], blank: true },
        name: { label: 'Name', type: 'text', source: ['user'] },
        first_name: { label: 'First name', type: 'text', source: ['user'] },
      },
    };
    const spec = coverMarkedSpots(drafted, listing.marks);
    expect(Object.keys(spec.fields)).toEqual([
      'memo',
      'name',
      'first_name',
      'addressee',
      'phone1',
      'office',
    ]);
    expect(coverMarkedSpots(spec, listing.marks)).toBe(spec);

    const template = await tagWordFile(buffer, spec);
    const zip = await JSZip.loadAsync(template.buffer);
    const header = await zip.file('word/header1.xml')!.async('string');
    expect(header).toContain('<w:rPr><w:b/></w:rPr><w:t xml:space="preserve">{{memo}}</w:t>');
    expect(await zip.file('word/footer1.xml')!.async('string')).toBe(PAGED_FOOTER);
    const body = readDocumentXml(await zip.file('word/document.xml')!.async('string'));
    expect(body.paragraphs.slice(1, 6).map((p) => p.text)).toEqual([
      'Name: {{name}}',
      'To: {{addressee}}',
      'Dear {{first_name}}',
      'Phone: {{phone1}}',
      '{{office}}',
    ]);
    expect(body.marks.filter((mark) => mark.kind !== 'blank')).toEqual([]);
    expect(template.view).toContain(
      'Part "header1" of the template:\nP0: "BDREN"\nP1: "Memo: 37.01/{{memo}}"',
    );
    expect(template.problems).toEqual([]);
  });
});

describe('toLines', () => {
  it('groups a PDF text layer into lines, top to bottom', () => {
    expect(
      toLines([
        { x: 300, y: 700, text: 'তারিখ :' },
        { x: 50, y: 701, text: 'স্মারক নং-' },
        { x: 50, y: 650, text: 'অফিস আদেশ' },
      ]),
    ).toEqual(['স্মারক নং- তারিখ :', 'অফিস আদেশ']);
  });
});

describe('withNameLine', () => {
  it('puts the name first and drops repeated lines in a person block, and leaves other blocks alone', () => {
    expect(
      withNameLine({ kind: 'address', field: 'to', lines: ['designation', 'organisation'] }),
    ).toEqual({ kind: 'address', field: 'to', lines: ['name', 'designation', 'organisation'] });
    const signed = {
      kind: 'signature' as const,
      field: 'by',
      align: 'right' as const,
      lines: ['name' as const, 'designation' as const],
      signSpaceMm: 12,
    };
    expect(withNameLine(signed)).toEqual(signed);
    expect(withNameLine({ ...signed, lines: ['designation', 'designation'] })).toEqual({
      ...signed,
      lines: ['name', 'designation'],
    });
    const title = { kind: 'title' as const, text: 'অফিস আদেশ', bold: true, underline: false };
    expect(withNameLine(title)).toBe(title);
  });
});
