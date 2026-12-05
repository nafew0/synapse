import path from 'path';
import { tool } from '@librechat/agents/langchain/tools';
import type { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { KbFormatCatalogEntry } from '@librechat/data-schemas';
import type { TFormatField, TFormatSpec } from 'librechat-data-provider';
import type { ExtendedJsonSchema } from '~/tools/registry/schema';

export const INSTITUTION_FORMAT_TOOL_NAME = 'institution_format';

const MAX_LISTED = 30;
/** Longer samples (a body) say nothing about a value's form. */
const MAX_SAMPLE_SHOWN = 60;
const SANDBOX = '/mnt/data';
const SCRIPTS = '/mnt/data/skills/formats/scripts';

const institutionFormatSchema: ExtendedJsonSchema = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['list', 'get'],
      description:
        '"list" names the approved formats; "get" copies one into /mnt/data and lists its fields.',
    },
    format_id: {
      type: 'string',
      description: 'For "get": the id of the format, from the list.',
    },
  },
  required: ['action'],
};

export const institutionFormatToolDefinition: {
  name: string;
  description: string;
  schema: ExtendedJsonSchema;
} = {
  name: INSTITUTION_FORMAT_TOOL_NAME,
  description:
    "Gives the user's institution's own approved formats for letters, office orders, notices, minutes and forms (requisitions, claims). Use \"get\" with a format id before preparing a document of that kind: it copies the format into /mnt/data for the formats skill's scripts and lists the fields to fill, with where each value may come from.",
  schema: institutionFormatSchema,
};

const KIND_NAMES: Readonly<Record<string, string>> = {
  'xlsx-cells': 'Excel form',
  'docx-fill': 'Word file',
  'docx-layout': 'Word layout',
};
const kindName = (kind: string): string => KIND_NAMES[kind] ?? 'Word layout';

const SCRIPTS_BY_KIND: Readonly<Record<string, string>> = {
  'xlsx-cells': 'fill_xlsx.py',
  'docx-fill': 'fill_docx.py',
  'docx-layout': 'build_docx.py',
};

const flatten = (text: string, max: number): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, max);

const listLine = ({ id, name, category, usedFor, kind }: KbFormatCatalogEntry): string =>
  `- ${id} · ${flatten(name, 80)} (${category || 'other'}, ${kindName(kind)}): ${flatten(usedFor, 300)}`;

/** System prompt addition when the member's institution has approved formats. */
export function buildInstitutionFormatInstructions(catalog: KbFormatCatalogEntry[]): string {
  const listed = catalog.slice(0, MAX_LISTED).map(listLine).join('\n');
  const more =
    catalog.length > MAX_LISTED
      ? `\n- …and ${catalog.length - MAX_LISTED} more: call \`${INSTITUTION_FORMAT_TOOL_NAME}\` with "list"`
      : '';
  return `## Institution formats
The user's institution has approved its own formats. When the user asks for a document or form of one of these kinds, prepare it in that format: load the \`formats\` skill and follow it, then call \`${INSTITUTION_FORMAT_TOOL_NAME}\` with "get". Choose by what each format is used for. If more than one could fit the request, ask the user which one, naming them, before doing anything else. If none fits, work as usual.
${listed}${more}`;
}

/** A file name safe for the sandbox, from the format's name, falling back to its id. */
export function formatSlug(name: string, id: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug.length >= 3 ? slug : `format-${id.slice(-6)}`;
}

export interface FormatFile {
  filename: string;
  buffer: Buffer;
  mimeType: string;
}

export interface LoadedFormat {
  id: string;
  name: string;
  spec: TFormatSpec;
  /** The uploaded original, for Excel forms and Word files filled in place. */
  original: { extension: string; buffer: Buffer } | null;
  assets: Array<{ name: string; buffer: Buffer }>;
}

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json',
};

/** The files `get` puts in the sandbox: `<slug>.format.json`, the original and any assets. */
export function buildFormatFiles(format: LoadedFormat): FormatFile[] {
  const slug = formatSlug(format.name, format.id);
  const renamed = new Map(format.assets.map((asset) => [asset.name, `${slug}-${asset.name}`]));
  const spec: TFormatSpec = structuredClone(format.spec);
  if (spec.kind === 'docx-layout' && spec.letterhead.logo) {
    spec.letterhead.logo = renamed.get(spec.letterhead.logo) ?? spec.letterhead.logo;
  }
  const original = format.original ? `${slug}${format.original.extension}` : null;
  const bundle = { name: format.name, original, assets: [...renamed.values()], spec };
  const files: FormatFile[] = [
    {
      filename: `${slug}.format.json`,
      buffer: Buffer.from(JSON.stringify(bundle, null, 1)),
      mimeType: 'application/json',
    },
  ];
  if (format.original && original) {
    files.push({
      filename: original,
      buffer: format.original.buffer,
      mimeType: MIME_BY_EXTENSION[format.original.extension] ?? 'application/octet-stream',
    });
  }
  for (const asset of format.assets) {
    files.push({
      filename: renamed.get(asset.name)!,
      buffer: asset.buffer,
      mimeType: MIME_BY_EXTENSION[path.extname(asset.name)] ?? 'application/octet-stream',
    });
  }
  return files;
}

/**
 * A reference number's or date's sample shows how to write a new one. Other samples are the
 * previous person's details and are never shown to members.
 */
const showsForm = (field: TFormatField): boolean =>
  typeof field.sample === 'string' &&
  field.sample.length <= MAX_SAMPLE_SHOWN &&
  (field.type === 'date' || field.type === 'number');

const describeField = (name: string, field: TFormatField): string => {
  const parts = [`${name}: ${field.label}`, field.type ?? 'text'];
  if (field.computed) {
    return `- ${name}: ${field.label} — worked out by the script; do not write it`;
  }
  if (field.blank) {
    return `- ${name}: ${field.label} — always left as a placeholder for the user to type in the file; do not write it, even when the user gives it`;
  }
  if (field.neverGuess) {
    parts.push("NEVER GUESS: only from the user's own words, otherwise leave it out");
  } else {
    parts.push(`sources: ${(field.source ?? ['user']).join(' → ')}`);
  }
  if (field.required) {
    parts.push('required');
  }
  if (field.type === 'choice' && field.options) {
    parts.push(`one of: ${Object.keys(field.options).join(', ')}`);
  }
  if (field.default !== undefined) {
    parts.push(
      Array.isArray(field.default)
        ? `default list: ${field.default.length} usual items (leave out to keep them)`
        : `default: ${field.default}`,
    );
  }
  if (field.hint) {
    parts.push(`web: ${field.hint}`);
  }
  if (showsForm(field)) {
    parts.push(
      `written like the sample ${JSON.stringify(field.sample)} (copy its form, never its value)`,
    );
  }
  if (field.estimate) {
    parts.push('a web price is an estimate: say so and give the source');
  }
  return `- ${parts.join('; ')}`;
};

/** What the model needs to fill a format: where its files are, the command and the fields. */
export function describeFormat(
  format: LoadedFormat,
  files: FormatFile[],
  profile: { name?: string; email?: string },
): string {
  const { spec } = format;
  const bundle = `${SANDBOX}/${files[0].filename}`;
  const script = SCRIPTS_BY_KIND[spec.kind];
  const extension = spec.kind === 'xlsx-cells' ? 'xlsx' : 'docx';
  const lines = [
    `Format "${format.name}" (${kindName(spec.kind)}) is copied to ${SANDBOX} for your next code call:`,
    ...files.map((file) => `- ${SANDBOX}/${file.filename}`),
    '',
    `Build: cd ${SCRIPTS} && python3 ${script} ${bundle} ${SANDBOX}/qa/content.json "${SANDBOX}/<File name>.${extension}"`,
    '',
    `The user's profile: name "${profile.name ?? 'unknown'}", email "${profile.email ?? 'unknown'}".`,
    `Language of the document: ${spec.kind !== 'xlsx-cells' && spec.lang === 'bn' ? 'Bangla' : 'as the form'}.`,
    '',
    'Fields for content.json:',
    ...Object.entries(spec.fields).map(([name, field]) => describeField(name, field)),
  ];
  if (spec.kind === 'xlsx-cells' && spec.table) {
    const { table } = spec;
    const serial = table.serialColumn ? table.columns[table.serialColumn] : undefined;
    lines.push(
      '',
      `Table "${table.label}": content.json "items" is a list with one object per row, keys:`,
      ...Object.entries(table.fields)
        .filter(([name]) => name !== serial)
        .map(([name, field]) => describeField(name, field)),
      'Row numbers and totals are worked out by the script.',
    );
  }
  return lines.join('\n');
}

export interface InstitutionFormatToolOptions {
  listFormats(): Promise<KbFormatCatalogEntry[]>;
  /** Null when the id is not an approved format of the user's institution. */
  loadFormat(formatId: string): Promise<LoadedFormat | null>;
  /** Puts files in the sandbox for the next code call; false when this agent has no sandbox. */
  stage(files: FormatFile[]): boolean;
  profile: { name?: string; email?: string };
}

interface ToolInput {
  action: 'list' | 'get';
  format_id?: string;
}

export function createInstitutionFormatTool(
  options: InstitutionFormatToolOptions,
): DynamicStructuredTool {
  return tool(async ({ action, format_id }: ToolInput) => {
    if (action === 'list' || !format_id) {
      const catalog = await options.listFormats();
      return catalog.length
        ? catalog.map(listLine).join('\n')
        : 'The institution has no approved formats.';
    }
    const format = await options.loadFormat(format_id.trim());
    if (!format) {
      return `No approved format has the id "${format_id}". Call with "list" to see them.`;
    }
    const files = buildFormatFiles(format);
    if (!options.stage(files)) {
      return 'This assistant has no code sandbox, so it cannot build files from a format.';
    }
    return describeFormat(format, files, options.profile);
  }, institutionFormatToolDefinition) as DynamicStructuredTool;
}
