import JSZip from 'jszip';

/** A paragraph of the body as the drafting model and `fill_docx.py` number it. */
export interface DocxParagraph {
  index: number;
  text: string;
  align?: string;
  bold: boolean;
  sizePt?: number;
  numbered: boolean;
  /** "T0 r1 c2" for a paragraph in a table cell. */
  cell?: string;
}

export interface DocxImage {
  index: number;
  paragraph: number;
  widthMm: number;
  heightMm: number;
}

export interface DocxListing {
  paragraphs: DocxParagraph[];
  images: DocxImage[];
  /** Text of the page header (the letterhead), kept as it is. */
  header: string[];
  /** The first picture of the header, else of the body: the logo for a rebuilt layout. */
  logo: { extension: string; buffer: Buffer } | null;
}

const TOKEN = /<(\/?)([A-Za-z][\w.-]*:?[\w.-]*)([^>]*?)(\/?)>|([^<]+)/g;
const ATTR = (attrs: string, name: string): string | undefined =>
  new RegExp(`${name}="([^"]*)"`).exec(attrs)?.[1];
const EMU_PER_MM = 36000;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

const decode = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, entity: string) => {
    if (entity[0] !== '#') {
      return ENTITIES[entity] ?? whole;
    }
    const code =
      entity[1] === 'x' || entity[1] === 'X'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
    return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
  });

const isOff = (attrs: string): boolean => /w:val="(0|false|off)"/.test(attrs);

interface TableState {
  id: number;
  row: number;
  cell: number;
}

/**
 * Walks `word/document.xml` once. Paragraphs are numbered in document order over every `w:p`
 * (nested ones in text boxes included) and a paragraph's text is the `w:t` text whose nearest
 * paragraph it is — the same rule `fill_docx.py` uses with lxml, so the numbers agree.
 */
export function readDocumentXml(xml: string): Pick<DocxListing, 'paragraphs' | 'images'> {
  const paragraphs: DocxParagraph[] = [];
  const images: DocxImage[] = [];
  const open: DocxParagraph[] = [];
  const tables: TableState[] = [];
  let tableCount = 0;
  let inText = false;
  let pendingImage: DocxImage | null = null;

  const newParagraph = (): DocxParagraph => {
    const table = tables[tables.length - 1];
    const paragraph: DocxParagraph = {
      index: paragraphs.length,
      text: '',
      bold: false,
      numbered: false,
      cell: table ? `T${table.id} r${table.row} c${table.cell}` : undefined,
    };
    paragraphs.push(paragraph);
    return paragraph;
  };

  for (const match of xml.matchAll(TOKEN)) {
    const [, closing, tag, attrs = '', selfClosing, text] = match;
    const current = open[open.length - 1];
    if (text !== undefined) {
      if (inText && current) {
        current.text += decode(text);
      }
      continue;
    }
    if (closing) {
      if (tag === 'w:p') {
        open.pop();
      } else if (tag === 'w:t') {
        inText = false;
      } else if (tag === 'w:tbl') {
        tables.pop();
      } else if (tag === 'w:drawing' && pendingImage) {
        images.push(pendingImage);
        pendingImage = null;
      }
      continue;
    }
    switch (tag) {
      case 'w:p': {
        const paragraph = newParagraph();
        if (!selfClosing) {
          open.push(paragraph);
        }
        break;
      }
      case 'w:t':
        inText = !selfClosing;
        break;
      case 'w:tbl':
        tables.push({ id: tableCount++, row: -1, cell: -1 });
        break;
      case 'w:tr':
        if (tables.length) {
          tables[tables.length - 1].row += 1;
          tables[tables.length - 1].cell = -1;
        }
        break;
      case 'w:tc':
        if (tables.length) {
          tables[tables.length - 1].cell += 1;
        }
        break;
      case 'w:jc':
        if (current && !current.align) {
          current.align = ATTR(attrs, 'w:val');
        }
        break;
      case 'w:b':
        if (current && !isOff(attrs)) {
          current.bold = true;
        }
        break;
      case 'w:sz':
      case 'w:szCs': {
        const half = Number(ATTR(attrs, 'w:val'));
        if (current && !current.sizePt && Number.isFinite(half)) {
          current.sizePt = half / 2;
        }
        break;
      }
      case 'w:numPr':
        if (current) {
          current.numbered = true;
        }
        break;
      case 'w:drawing':
        pendingImage = {
          index: images.length,
          paragraph: current?.index ?? -1,
          widthMm: 0,
          heightMm: 0,
        };
        break;
      case 'wp:extent':
        if (pendingImage && !pendingImage.widthMm) {
          pendingImage.widthMm = Math.round(Number(ATTR(attrs, 'cx')) / EMU_PER_MM);
          pendingImage.heightMm = Math.round(Number(ATTR(attrs, 'cy')) / EMU_PER_MM);
        }
        break;
      default:
        break;
    }
  }
  return { paragraphs, images };
}

const textOf = (xml: string): string[] =>
  readDocumentXml(xml)
    .paragraphs.map((paragraph) => paragraph.text.trim())
    .filter(Boolean);

/** The first picture a part's relationships point to. */
async function firstPicture(zip: JSZip, relsPath: string) {
  const rels = await zip.file(relsPath)?.async('string');
  const target =
    rels &&
    /Type="[^"]*\/image"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Type="[^"]*\/image"/.exec(rels);
  const name = target?.[1] ?? target?.[2];
  if (!name) {
    return null;
  }
  const file = zip.file(`word/${name.replace(/^\/?word\//, '').replace(/^\.\//, '')}`);
  if (!file) {
    return null;
  }
  const extension = (/\.\w+$/.exec(name)?.[0] ?? '.png').toLowerCase();
  return { extension, buffer: await file.async('nodebuffer') };
}

/** Reads a Word file for drafting: the body's paragraphs and pictures, the header and the logo. */
export async function readDocx(buffer: Buffer): Promise<DocxListing> {
  const zip = await JSZip.loadAsync(buffer);
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) {
    throw new Error('Not a Word document: word/document.xml is missing');
  }
  const { paragraphs, images } = readDocumentXml(documentXml);
  const headerNames = Object.keys(zip.files)
    .filter((name) => /^word\/header\d*\.xml$/.test(name))
    .sort();
  const header: string[] = [];
  let logo: DocxListing['logo'] = null;
  for (const name of headerNames) {
    header.push(...textOf((await zip.file(name)!.async('string')) ?? ''));
    logo ??= await firstPicture(zip, name.replace('word/', 'word/_rels/') + '.rels');
  }
  logo ??= await firstPicture(zip, 'word/_rels/document.xml.rels');
  return { paragraphs, images, header, logo };
}

const MAX_TEXT = 700;

/** The listing the drafting model reads: one line per paragraph and picture. */
export function describeDocx(listing: DocxListing): string {
  const lines = listing.paragraphs.map((paragraph) => {
    const marks = [
      paragraph.align,
      paragraph.bold ? 'bold' : '',
      paragraph.sizePt ? `${paragraph.sizePt}pt` : '',
      paragraph.numbered ? 'numbered' : '',
      paragraph.cell ?? '',
    ].filter(Boolean);
    const text =
      paragraph.text.length > MAX_TEXT ? `${paragraph.text.slice(0, MAX_TEXT)}…` : paragraph.text;
    return `P${paragraph.index}${marks.length ? ` [${marks.join(' ')}]` : ''}: ${JSON.stringify(text)}`;
  });
  const pictures = listing.images.map(
    (image) => `IMG${image.index} in P${image.paragraph}: ${image.widthMm}×${image.heightMm} mm`,
  );
  return [
    listing.header.length
      ? `Header (letterhead, kept as it is):\n${listing.header.join('\n')}`
      : '',
    `Body paragraphs:\n${lines.join('\n')}`,
    pictures.length ? `Pictures in the body:\n${pictures.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
