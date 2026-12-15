import JSZip from 'jszip';

/** How a run of text looks once its paragraph style, character style and the defaults apply. */
export interface RunFormat {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  sizePt?: number;
  font?: string;
  highlight?: string;
}

export interface DocxRun extends RunFormat {
  text: string;
}

/** A paragraph as the drafting model and `fill_docx.py` number it, within its part. */
export interface DocxParagraph {
  index: number;
  text: string;
  align?: string;
  style?: string;
  /** Every run with text in it is bold. */
  bold: boolean;
  sizePt?: number;
  numbered: boolean;
  /** "T0 r1 c2" for a paragraph in a table cell. */
  cell?: string;
  runs: DocxRun[];
}

export interface DocxImage {
  index: number;
  paragraph: number;
  widthMm: number;
  heightMm: number;
}

export type DocxMarkKind = 'content-control' | 'merge-field' | 'form-field' | 'blank';

/** A spot the file itself marks as one to fill in. */
export interface DocxMark {
  /** "body", "header1", "footer2"… */
  part: string;
  paragraph: number;
  kind: DocxMarkKind;
  /** The control's tag or title, the merge or form field's name, or the label before a blank. */
  name?: string;
  /** What the spot shows now. */
  text: string;
}

export interface DocxPart {
  name: string;
  role: 'header' | 'footer';
  paragraphs: DocxParagraph[];
}

export interface DocxListing {
  /** The body. */
  paragraphs: DocxParagraph[];
  images: DocxImage[];
  /** Headers and footers, each numbered from P0 on its own. */
  parts: DocxPart[];
  marks: DocxMark[];
  /** The first picture of the header, else of the body: the logo for a rebuilt layout. */
  logo: { extension: string; buffer: Buffer } | null;
}

interface Props {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  size?: number;
  sizeCs?: number;
  font?: string;
  fontCs?: string;
  highlight?: string;
  align?: string;
}

interface Style {
  based?: string;
  props: Props;
}

/** The named styles of `word/styles.xml`. */
export interface DocxStyles {
  defaults: Props;
  paragraph: Map<string, Style>;
  character: Map<string, Style>;
  defaultParagraph?: string;
}

export const TOKEN: RegExp = /<(\/?)([A-Za-z][\w.-]*:?[\w.-]*)([^>]*?)(\/?)>|([^<]+)/g;
export const ATTR = (attrs: string, name: string): string | undefined =>
  new RegExp(`${name}="([^"]*)"`).exec(attrs)?.[1];
const EMU_PER_MM = 36000;
const BANGLA = /[ঀ-৿]/;
/** A line to write on: underscores, dots or ellipses. */
const BLANK = /_{3,}|\.{5,}|…{2,}/g;
const MAX_LABEL = 40;
const MAX_STYLE_DEPTH = 12;
/** Merge fields and legacy text form fields: the field codes a template replaces with tags. */
export const FILL_FIELD: RegExp = /^\s*(MERGEFIELD|FORMTEXT)\b\s*"?([^"\s\\]*)/i;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export const decode = (text: string): string =>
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

/** Reads one run property into `props`. */
function readProp(props: Props, tag: string, attrs: string): void {
  switch (tag) {
    case 'w:b':
      props.bold = !isOff(attrs);
      break;
    case 'w:i':
      props.italic = !isOff(attrs);
      break;
    case 'w:u':
      props.underline = (ATTR(attrs, 'w:val') ?? 'single') !== 'none';
      break;
    case 'w:sz':
    case 'w:szCs': {
      const half = Number(ATTR(attrs, 'w:val'));
      if (Number.isFinite(half)) {
        props[tag === 'w:sz' ? 'size' : 'sizeCs'] = half / 2;
      }
      break;
    }
    case 'w:rFonts':
      props.font = ATTR(attrs, 'w:ascii') ?? ATTR(attrs, 'w:hAnsi') ?? props.font;
      props.fontCs = ATTR(attrs, 'w:cs') ?? props.fontCs;
      break;
    case 'w:highlight':
      props.highlight = ATTR(attrs, 'w:val');
      break;
    default:
      break;
  }
}

const NO_STYLES: DocxStyles = { defaults: {}, paragraph: new Map(), character: new Map() };

export function readStyles(xml: string): DocxStyles {
  const styles: DocxStyles = { defaults: {}, paragraph: new Map(), character: new Map() };
  let current: Style | null = null;
  let inDefaults = false;
  for (const match of xml.matchAll(TOKEN)) {
    const [, closing, tag, attrs = '', , text] = match;
    if (text !== undefined) {
      continue;
    }
    if (closing) {
      current = tag === 'w:style' ? null : current;
      inDefaults = tag === 'w:docDefaults' ? false : inDefaults;
      continue;
    }
    if (tag === 'w:docDefaults') {
      inDefaults = true;
      continue;
    }
    if (tag === 'w:style') {
      const type = ATTR(attrs, 'w:type');
      const id = ATTR(attrs, 'w:styleId');
      const maps: Record<string, Map<string, Style> | undefined> = {
        paragraph: styles.paragraph,
        character: styles.character,
      };
      const map = type ? maps[type] : undefined;
      current = map && id ? { props: {} } : null;
      if (current && map && id) {
        map.set(id, current);
        styles.defaultParagraph =
          type === 'paragraph' && ATTR(attrs, 'w:default') === '1' ? id : styles.defaultParagraph;
      }
      continue;
    }
    if (current && tag === 'w:basedOn') {
      current.based = ATTR(attrs, 'w:val');
    } else if (current && tag === 'w:jc') {
      current.props.align = ATTR(attrs, 'w:val');
    } else if (current || inDefaults) {
      readProp(current ? current.props : styles.defaults, tag, attrs);
    }
  }
  return styles;
}

/** A style and the styles it is based on, base first. */
function chain(map: Map<string, Style>, id?: string): Props[] {
  const found: Props[] = [];
  let style = id ? map.get(id) : undefined;
  while (style && found.length < MAX_STYLE_DEPTH) {
    found.unshift(style.props);
    style = style.based ? map.get(style.based) : undefined;
  }
  return found;
}

const defined = (props: Props): Props =>
  Object.fromEntries(Object.entries(props).filter(([, value]) => value !== undefined)) as Props;

function resolveRun(
  styles: DocxStyles,
  paragraphStyle: string | undefined,
  characterStyle: string | undefined,
  direct: Props,
  text: string,
): RunFormat {
  const props: Props = Object.assign(
    {},
    styles.defaults,
    ...chain(styles.paragraph, paragraphStyle ?? styles.defaultParagraph).map(defined),
    ...chain(styles.character, characterStyle).map(defined),
    defined(direct),
  );
  const complex = BANGLA.test(text);
  const highlight = props.highlight && props.highlight !== 'none' ? props.highlight : undefined;
  const sizePt = complex ? (props.sizeCs ?? props.size) : props.size;
  const font = complex ? (props.fontCs ?? props.font) : props.font;
  return {
    bold: !!props.bold,
    italic: !!props.italic,
    underline: !!props.underline,
    ...(sizePt ? { sizePt } : {}),
    ...(font ? { font } : {}),
    ...(highlight ? { highlight } : {}),
  };
}

const alignOf = (styles: DocxStyles, style?: string, direct?: string): string | undefined =>
  direct ??
  chain(styles.paragraph, style ?? styles.defaultParagraph).reduce<string | undefined>(
    (align, props) => props.align ?? align,
    undefined,
  );

interface OpenParagraph {
  paragraph: DocxParagraph;
  directAlign?: string;
}

interface OpenRun {
  paragraph: DocxParagraph;
  characterStyle?: string;
  direct: Props;
  text: string;
}

/** A content control or field being read: the text it shows, per paragraph. */
interface OpenSpot {
  name?: string;
  /** Galleries (tables of contents, cover pages) and checkboxes are not values. */
  skip?: boolean;
  instr: string;
  showing: boolean;
  texts: Map<number, string>;
}

const newSpot = (showing: boolean, instr = ''): OpenSpot => ({
  instr,
  showing,
  texts: new Map(),
});

/** Blanks to write on that follow a label ("Name: ______"). */
function findBlanks(paragraph: DocxParagraph): Array<Omit<DocxMark, 'part'>> {
  const found: Array<Omit<DocxMark, 'part'>> = [];
  let from = 0;
  for (const match of paragraph.text.matchAll(BLANK)) {
    const label = paragraph.text
      .slice(from, match.index)
      .trim()
      .slice(-MAX_LABEL)
      .replace(/[\s:：.-]+$/, '')
      .trim();
    from = (match.index ?? 0) + match[0].length;
    if (label) {
      found.push({ paragraph: paragraph.index, kind: 'blank', name: label, text: match[0] });
    }
  }
  return found;
}

/**
 * Walks one part of a Word file (`document.xml`, a header or a footer) once. Paragraphs are
 * numbered in document order over every `w:p`, text boxes included, and a paragraph's text is the
 * `w:t` text whose nearest paragraph it is: the rule `fill_docx.py` and the template use, so the
 * numbers agree. Each run's look is resolved through its styles. Content controls, merge and form
 * fields, and labelled blank lines come back as marks.
 */
export function readDocumentXml(
  xml: string,
  styles: DocxStyles = NO_STYLES,
): {
  paragraphs: DocxParagraph[];
  images: DocxImage[];
  marks: Array<Omit<DocxMark, 'part'>>;
} {
  const paragraphs: DocxParagraph[] = [];
  const images: DocxImage[] = [];
  const marks: Array<Omit<DocxMark, 'part'>> = [];
  const open: OpenParagraph[] = [];
  const runs: OpenRun[] = [];
  const tables: Array<{ id: number; row: number; cell: number }> = [];
  const controls: OpenSpot[] = [];
  const fields: OpenSpot[] = [];
  let tableCount = 0;
  let inText = false;
  let inInstr = false;
  let pPrDepth = 0;
  let sdtPrDepth = 0;
  let runProps = false;
  let pendingImage: DocxImage | null = null;

  const emit = (kind: DocxMarkKind, spot: OpenSpot) => {
    if (spot.skip) {
      return;
    }
    for (const [paragraph, text] of spot.texts) {
      marks.push({ paragraph, kind, ...(spot.name ? { name: spot.name } : {}), text });
    }
  };
  const endField = (field: OpenSpot | undefined) => {
    const known = field && FILL_FIELD.exec(field.instr);
    if (!field || !known) {
      return;
    }
    const kind = known[1].toUpperCase() === 'MERGEFIELD' ? 'merge-field' : 'form-field';
    emit(kind, { ...field, name: field.name ?? (known[2] || undefined) });
  };
  const closeParagraph = () => {
    const done = open.pop();
    if (!done) {
      return;
    }
    const { paragraph } = done;
    const written = paragraph.runs.filter((run) => run.text.trim());
    paragraph.align = alignOf(styles, paragraph.style, done.directAlign);
    paragraph.bold = written.length > 0 && written.every((run) => run.bold);
    paragraph.sizePt = written[0]?.sizePt;
    marks.push(...findBlanks(paragraph));
  };
  const closeRun = () => {
    const run = runs.pop();
    if (run?.text) {
      run.paragraph.runs.push({
        text: run.text,
        ...resolveRun(styles, run.paragraph.style, run.characterStyle, run.direct, run.text),
      });
    }
  };

  for (const match of xml.matchAll(TOKEN)) {
    const [, closing, tag, attrs = '', selfClosing, text] = match;
    const top = open[open.length - 1];
    if (text !== undefined) {
      const value = decode(text);
      if (inInstr && fields.length) {
        fields[fields.length - 1].instr += value;
      }
      if (!inText || !top) {
        continue;
      }
      top.paragraph.text += value;
      if (runs.length) {
        runs[runs.length - 1].text += value;
      }
      for (const spot of [...controls, ...fields]) {
        if (spot.showing) {
          spot.texts.set(top.paragraph.index, (spot.texts.get(top.paragraph.index) ?? '') + value);
        }
      }
      continue;
    }
    if (closing) {
      switch (tag) {
        case 'w:p':
          closeParagraph();
          break;
        case 'w:r':
          closeRun();
          break;
        case 'w:t':
          inText = false;
          break;
        case 'w:instrText':
          inInstr = false;
          break;
        case 'w:pPr':
          pPrDepth = Math.max(0, pPrDepth - 1);
          break;
        case 'w:rPr':
          runProps = false;
          break;
        case 'w:sdtPr':
          sdtPrDepth = Math.max(0, sdtPrDepth - 1);
          break;
        case 'w:sdtContent':
          if (controls.length) {
            controls[controls.length - 1].showing = false;
          }
          break;
        case 'w:sdt': {
          const control = controls.pop();
          if (control) {
            emit('content-control', control);
          }
          break;
        }
        case 'w:fldSimple':
          endField(fields.pop());
          break;
        case 'w:tbl':
          tables.pop();
          break;
        case 'w:drawing':
          if (pendingImage) {
            images.push(pendingImage);
            pendingImage = null;
          }
          break;
        default:
          break;
      }
      continue;
    }
    switch (tag) {
      case 'w:p': {
        const table = tables[tables.length - 1];
        const paragraph: DocxParagraph = {
          index: paragraphs.length,
          text: '',
          bold: false,
          numbered: false,
          ...(table ? { cell: `T${table.id} r${table.row} c${table.cell}` } : {}),
          runs: [],
        };
        paragraphs.push(paragraph);
        if (!selfClosing) {
          open.push({ paragraph });
        } else {
          paragraph.align = alignOf(styles);
        }
        break;
      }
      case 'w:r':
        if (top && !selfClosing) {
          runs.push({ paragraph: top.paragraph, direct: {}, text: '' });
        }
        break;
      case 'w:pPr':
        pPrDepth += selfClosing ? 0 : 1;
        break;
      case 'w:rPr':
        runProps = !selfClosing && runs.length > 0 && pPrDepth === 0 && sdtPrDepth === 0;
        break;
      case 'w:pStyle':
        if (top && pPrDepth) {
          top.paragraph.style = ATTR(attrs, 'w:val');
        }
        break;
      case 'w:rStyle':
        if (runProps) {
          runs[runs.length - 1].characterStyle = ATTR(attrs, 'w:val');
        }
        break;
      case 'w:jc':
        if (top && pPrDepth && !top.directAlign) {
          top.directAlign = ATTR(attrs, 'w:val');
        }
        break;
      case 'w:numPr':
        if (top) {
          top.paragraph.numbered = true;
        }
        break;
      case 'w:t':
        inText = !selfClosing;
        break;
      case 'w:instrText':
        inInstr = !selfClosing;
        break;
      case 'w:sdt':
        if (!selfClosing) {
          controls.push(newSpot(false));
        }
        break;
      case 'w:sdtPr':
        sdtPrDepth += selfClosing ? 0 : 1;
        break;
      case 'w:tag':
      case 'w:alias': {
        const control = sdtPrDepth ? controls[controls.length - 1] : undefined;
        const value = ATTR(attrs, 'w:val');
        if (control && value && (tag === 'w:tag' || !control.name)) {
          control.name = value;
        }
        break;
      }
      case 'w:docPartObj':
      case 'w14:checkbox':
        if (sdtPrDepth && controls.length) {
          controls[controls.length - 1].skip = true;
        }
        break;
      case 'w:sdtContent':
        if (controls.length && !selfClosing) {
          controls[controls.length - 1].showing = true;
        }
        break;
      case 'w:fldSimple':
        if (!selfClosing) {
          fields.push(newSpot(true, decode(ATTR(attrs, 'w:instr') ?? '')));
        }
        break;
      case 'w:fldChar': {
        const type = ATTR(attrs, 'w:fldCharType');
        if (type === 'begin') {
          fields.push(newSpot(false));
        } else if (type === 'separate' && fields.length) {
          fields[fields.length - 1].showing = true;
        } else if (type === 'end') {
          endField(fields.pop());
        }
        break;
      }
      case 'w:name': {
        const field = fields[fields.length - 1];
        if (field && !field.showing) {
          field.name = ATTR(attrs, 'w:val');
        }
        break;
      }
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
      case 'w:drawing':
        pendingImage = {
          index: images.length,
          paragraph: top?.paragraph.index ?? -1,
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
        if (runProps) {
          readProp(runs[runs.length - 1].direct, tag, attrs);
        }
        break;
    }
  }
  return { paragraphs, images, marks };
}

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

export const BODY: string = 'body';
const PART_FILE = /^word\/((header|footer)(\d*))\.xml$/;

/** The XML file of a part: `body` is `word/document.xml`, `header1` is `word/header1.xml`. */
export const partFile = (part: string): string =>
  part === BODY ? 'word/document.xml' : `word/${part}.xml`;

/** The headers, then the footers, of a Word file, in number order. */
export const headerFooterParts = (zip: JSZip): Array<{ name: string; role: DocxPart['role'] }> =>
  Object.keys(zip.files)
    .map((file) => PART_FILE.exec(file))
    .filter((match): match is RegExpExecArray => !!match)
    .sort((a, b) => a[2].localeCompare(b[2]) * -1 || Number(a[3] || 0) - Number(b[3] || 0))
    .map((match) => ({ name: match[1], role: match[2] as DocxPart['role'] }));

/**
 * Reads a Word file for drafting: every paragraph of the body, headers and footers with each
 * run's resolved look, the body's pictures, the spots the file marks as fields, and the logo.
 */
export async function readDocx(buffer: Buffer): Promise<DocxListing> {
  const zip = await JSZip.loadAsync(buffer);
  const documentXml = await zip.file('word/document.xml')?.async('string');
  if (!documentXml) {
    throw new Error('Not a Word document: word/document.xml is missing');
  }
  const stylesXml = await zip.file('word/styles.xml')?.async('string');
  const styles = stylesXml ? readStyles(stylesXml) : NO_STYLES;
  const body = readDocumentXml(documentXml, styles);
  const marks: DocxMark[] = body.marks.map((mark) => ({ part: BODY, ...mark }));
  const parts: DocxPart[] = [];
  let logo: DocxListing['logo'] = null;
  for (const { name, role } of headerFooterParts(zip)) {
    const read = readDocumentXml((await zip.file(partFile(name))?.async('string')) ?? '', styles);
    parts.push({ name, role, paragraphs: read.paragraphs });
    marks.push(...read.marks.map((mark) => ({ part: name, ...mark })));
    if (role === 'header') {
      logo ??= await firstPicture(zip, `word/_rels/${name}.xml.rels`);
    }
  }
  logo ??= await firstPicture(zip, 'word/_rels/document.xml.rels');
  return { paragraphs: body.paragraphs, images: body.images, parts, marks, logo };
}

const MAX_TEXT = 700;
const MAX_PIECES = 12;

const clip = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;

const lookOf = (run: RunFormat, paragraph: DocxParagraph): string =>
  [
    run.bold ? 'bold' : '',
    run.italic ? 'italic' : '',
    run.underline ? 'underline' : '',
    run.sizePt && run.sizePt !== paragraph.sizePt ? `${run.sizePt}pt` : '',
    run.highlight ? `highlight ${run.highlight}` : '',
  ]
    .filter(Boolean)
    .join(' ');

/** A "runs:" line for a paragraph whose text does not all look the same. */
function runsLine(paragraph: DocxParagraph): string {
  const pieces = paragraph.runs.reduce<Array<{ look: string; text: string }>>((all, run) => {
    const look = lookOf(run, paragraph);
    const last = all[all.length - 1];
    if (last && last.look === look) {
      last.text += run.text;
      return all;
    }
    return [...all, { look, text: run.text }];
  }, []);
  if (pieces.length < 2) {
    return '';
  }
  const shown = pieces
    .slice(0, MAX_PIECES)
    .map((piece) => `${piece.look ? `${piece.look} ` : ''}${JSON.stringify(clip(piece.text))}`);
  return `\n    runs: ${shown.join(' · ')}${pieces.length > MAX_PIECES ? ' · …' : ''}`;
}

const paragraphLine = (paragraph: DocxParagraph): string => {
  const marks = [
    paragraph.align,
    paragraph.style && paragraph.style !== 'Normal' ? `style ${paragraph.style}` : '',
    paragraph.bold ? 'bold' : '',
    paragraph.sizePt ? `${paragraph.sizePt}pt` : '',
    paragraph.numbered ? 'numbered' : '',
    paragraph.cell ?? '',
  ].filter(Boolean);
  return `P${paragraph.index}${marks.length ? ` [${marks.join(' ')}]` : ''}: ${JSON.stringify(clip(paragraph.text))}${runsLine(paragraph)}`;
};

const KIND_LABELS: Readonly<Record<DocxMarkKind, string>> = {
  'content-control': 'content control',
  'merge-field': 'merge field',
  'form-field': 'form field',
  blank: 'blank after',
};

export const placeOf = (part: string, paragraph: number): string =>
  part === BODY ? `P${paragraph}` : `${part} P${paragraph}`;

export const describeMark = (mark: DocxMark): string =>
  `${placeOf(mark.part, mark.paragraph)} ${KIND_LABELS[mark.kind]}${mark.name ? ` ${JSON.stringify(mark.name)}` : ''}: ${JSON.stringify(mark.text)}`;

/** The listing the drafting model reads: every part, one line per paragraph, then pictures and marks. */
export function describeDocx(listing: DocxListing): string {
  const sections = listing.parts
    .filter((part) => part.paragraphs.some((paragraph) => paragraph.text.trim()))
    .map((part) => {
      const lines = part.paragraphs.filter((paragraph) => paragraph.text.trim()).map(paragraphLine);
      const title = part.role === 'header' ? 'Header' : 'Footer';
      return `${title} part "${part.name}" (its edits give "part": "${part.name}"):\n${lines.join('\n')}`;
    });
  const pictures = listing.images.map(
    (image) => `IMG${image.index} in P${image.paragraph}: ${image.widthMm}×${image.heightMm} mm`,
  );
  return [
    ...sections,
    `Body paragraphs:\n${listing.paragraphs.map(paragraphLine).join('\n')}`,
    pictures.length ? `Pictures in the body:\n${pictures.join('\n')}` : '',
    listing.marks.length
      ? `Spots the file itself marks to fill in:\n${listing.marks.map((mark) => `- ${describeMark(mark)}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}
