import type { CellBounds } from 'librechat-data-provider';
import type { SettingContext } from './canonical';
import type { SheetContent } from './sheet';
import type { Difference } from './types';
import type { Book } from './book';
import type { XmlNode } from './xml';
import { childOf } from './xml';
import { settingKey } from './canonical';
import { readRange } from './ranges';

/** One setting or object of a sheet or workbook, comparable by `key`. */
export interface Entry {
  what: Difference['what'];
  /** In words, such as `data validation on Sheet1`. */
  label: string;
  key: string;
  /** The cells it applies to, when it names them. */
  bounds?: CellBounds[];
}

/** Elements that are compared elsewhere, or that say nothing about the sheet itself. */
const PASSED = new Set([
  'dimension',
  'sheetFormatPr',
  'sheetCalcPr',
  'customSheetViews',
  'phoneticPr',
  'ignoredErrors',
  'smartTags',
  'drawing',
  'legacyDrawing',
  'legacyDrawingHF',
  'drawingHF',
  'tableParts',
]);

const NAMES: Record<string, string> = {
  sheetPr: 'sheet properties',
  sheetProtection: 'protection',
  protectedRanges: 'protection',
  scenarios: 'scenarios',
  autoFilter: 'filter',
  sortState: 'sorting',
  dataConsolidate: 'data consolidation',
  printOptions: 'page setup',
  pageMargins: 'page setup',
  pageSetup: 'page setup',
  headerFooter: 'page header or footer',
  rowBreaks: 'page breaks',
  colBreaks: 'page breaks',
  cellWatches: 'cell watches',
  picture: 'background picture',
  oleObjects: 'an embedded object',
  controls: 'a form control',
  AlternateContent: 'a form control or embedded object',
  conditionalFormattings: 'conditional formatting',
  dataValidations: 'data validation',
  sparklineGroups: 'sparklines',
  slicerList: 'a slicer',
  timelineRefs: 'a timeline',
};

/** Margins that a sheet without any has; openpyxl writes them out. */
const DEFAULT_MARGINS = '(pageMargins bottom=1 footer=0.5 header=0.5 left=0.75 right=0.75 top=1|)';

/** Where the user last was in a sheet, which every save may move. */
const VIEW_STATE = new Set([
  'tabSelected',
  'topLeftCell',
  'workbookViewId',
  'zoomScale',
  'zoomScaleNormal',
  'zoomScaleSheetLayoutView',
  'zoomScalePageLayoutView',
]);

const rangesOf = (value: string | undefined): string[] =>
  (value ?? '').split(/\s+/).filter(Boolean).sort();

/** Undefined when any range is not a plain block of cells: it then counts as outside the marks. */
function boundsOf(ranges: string[]): CellBounds[] | undefined {
  const bounds = ranges.map(readRange);
  return bounds.length && bounds.every((range): range is CellBounds => range != null)
    ? bounds
    : undefined;
}

const withoutAttrs = (node: XmlNode, dropped: Set<string>): XmlNode => ({
  ...node,
  attrs: new Map([...node.attrs].filter(([name]) => !dropped.has(name))),
});

function viewEntry(node: XmlNode, sheet: string, context: SettingContext): Entry {
  const view = childOf(node, 'sheetView');
  const key = view
    ? settingKey(
        {
          ...withoutAttrs(view, VIEW_STATE),
          children: view.children
            .filter(({ name }) => name === 'pane')
            .map((pane) => withoutAttrs(pane, new Set(['topLeftCell', 'activePane']))),
        },
        context,
      )
    : '';
  return { what: 'setting', label: `frozen panes or gridlines on ${sheet}`, key };
}

type ReadEntries = (node: XmlNode, sheet: string, context: SettingContext) => Entry[];

const readFormatting: ReadEntries = (node, sheet, context) => {
  const ranges = rangesOf(node.attrs.get('sqref'));
  return node.children
    .filter(({ name }) => name === 'cfRule')
    .map((rule) => {
      const shown = { ...rule, children: rule.children.filter(({ name }) => name !== 'extLst') };
      return {
        what: 'setting',
        label: `conditional formatting on ${sheet}`,
        key: `${ranges.join(' ')}${settingKey(shown, context, 'priority')}`,
        bounds: boundsOf(ranges),
      };
    });
};

const readValidation: ReadEntries = (node, sheet, context) =>
  node.children.map((rule) => {
    const ranges = rangesOf(rule.attrs.get('sqref'));
    return {
      what: 'setting',
      label: `data validation on ${sheet}`,
      key: `${ranges.join(' ')}${settingKey(rule, context, 'sqref')}`,
      bounds: boundsOf(ranges),
    };
  });

const readLinks: ReadEntries = (node, sheet, context) =>
  node.children.map((link) => ({
    what: 'value',
    label: `a link on ${sheet}`,
    key: settingKey(link, context, 'display'),
    bounds: boundsOf([link.attrs.get('ref') ?? '']),
  }));

const readExtensions: ReadEntries = (node, sheet, context) =>
  node.children.flatMap(({ children }) =>
    children.map((extension) => ({
      what: 'setting',
      label: `${NAMES[extension.name] ?? 'an Excel feature'} on ${sheet}`,
      key: settingKey(extension, context),
    })),
  );

const READERS: Record<string, ReadEntries> = {
  sheetViews: (node, sheet, context) => [viewEntry(node, sheet, context)],
  conditionalFormatting: readFormatting,
  dataValidations: readValidation,
  hyperlinks: readLinks,
  extLst: readExtensions,
};

/** The settings of a sheet; `sheet` is the name used in labels. */
export function sheetEntries(
  { settings }: SheetContent,
  sheet: string,
  context: SettingContext,
): Entry[] {
  return settings.flatMap((node): Entry[] => {
    if (PASSED.has(node.name)) {
      return [];
    }
    const read = READERS[node.name];
    if (read) {
      return read(node, sheet, context);
    }
    const key = settingKey(node, context);
    const label = `${NAMES[node.name] ?? 'a setting'} on ${sheet}`;
    return [{ what: 'setting', label, key: key === DEFAULT_MARGINS ? '' : key }];
  });
}

const PRINT_NAMES: Record<string, string> = {
  '_xlnm.Print_Area': 'print area',
  '_xlnm.Print_Titles': 'print titles',
};
/** Excel's own record of a filter, which is compared as the filter itself. */
const FILTER_NAME = '_xlnm._FilterDatabase';

/** Settings of the workbook as a whole. */
export function bookEntries({ root, sheets, date1904 }: Book): Entry[] {
  const context: SettingContext = { palette: [], dxfs: [], resolve: () => undefined };
  const entries: Entry[] = [
    { what: 'setting', label: 'the date system', key: date1904 ? '1904' : '' },
  ];
  const protection = childOf(root, 'workbookProtection');
  if (protection) {
    entries.push({
      what: 'setting',
      label: 'workbook protection',
      key: settingKey(protection, context),
    });
  }
  for (const node of childOf(root, 'definedNames')?.children ?? []) {
    const name = node.attrs.get('name') ?? '';
    if (name === FILTER_NAME) {
      continue;
    }
    const sheet = sheets[Number(node.attrs.get('localSheetId') ?? -1)]?.name;
    const label = PRINT_NAMES[name] ?? `the name “${name}”`;
    entries.push({
      what: 'setting',
      label: sheet ? `${label} on ${sheet}` : label,
      key: `${name}=${node.text.trim()}`,
    });
  }
  return entries;
}

/** Entries only one side has, one difference for each label and set of cells. */
export function compareEntries(before: Entry[], after: Entry[]): Entry[] {
  const counts = new Map<string, { entry: Entry; count: number }>();
  const add = (entry: Entry, by: number): void => {
    if (!entry.key) {
      return;
    }
    const id = `${entry.label}\n${entry.key}`;
    const known = counts.get(id);
    counts.set(id, { entry, count: (known?.count ?? 0) + by });
  };
  before.forEach((entry) => add(entry, -1));
  after.forEach((entry) => add(entry, 1));

  const changed = new Map<string, Entry>();
  for (const { entry, count } of counts.values()) {
    if (count !== 0) {
      changed.set(`${entry.label}\n${JSON.stringify(entry.bounds ?? null)}`, entry);
    }
  }
  return [...changed.values()];
}
