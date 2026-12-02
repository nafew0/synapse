import type { GridBook, GridCell, GridColumn, GridRow, GridSheet } from './model';
import { columnName, widthToPixels } from './model';

const HEADER_HEIGHT = 20;
const DEFAULT_ROW_HEIGHT = 20;

/** The grid always reaches at least column Z and row 100, as an empty Excel sheet does. */
const FILL_MIN_COLUMNS = 26;
const FILL_MIN_ROWS = 100;
/** Columns keep coming until the grid is this wide, so a wide screen shows no blank edge. */
const FILL_MIN_WIDTH = 1920;
const FILL_MAX_EXTRA_COLUMNS = 40;
/** Empty rows after the last data row of a longer sheet. */
const FILL_EXTRA_ROWS = 20;
const FILL_COLUMN_WIDTH = widthToPixels(8.43);

const emptyCells = (columns: GridColumn[]): GridCell[] =>
  columns.map((column) => ({ column: column.index, text: '', kind: 'empty', style: -1 }));

/**
 * The sheet with empty columns and rows after its data, so the gridlines, column letters and row
 * numbers run on past the data the way they do in Excel. A cut sheet gets no extra rows.
 */
export function withFiller(sheet: GridSheet): GridSheet {
  const lastColumn = sheet.columns[sheet.columns.length - 1]?.index ?? 0;
  let width = sheet.columns.reduce((total, column) => total + column.width, 0);
  const extraColumns: GridColumn[] = [];
  for (
    let index = lastColumn + 1;
    extraColumns.length < FILL_MAX_EXTRA_COLUMNS &&
    (index <= FILL_MIN_COLUMNS || width < FILL_MIN_WIDTH);
    index++
  ) {
    extraColumns.push({ index, width: FILL_COLUMN_WIDTH });
    width += FILL_COLUMN_WIDTH;
  }
  const columns = [...sheet.columns, ...extraColumns];
  const lastRow = sheet.rows[sheet.rows.length - 1]?.index ?? 0;
  const extraRows = sheet.totalRows ? 0 : Math.max(FILL_EXTRA_ROWS, FILL_MIN_ROWS - lastRow);
  const padding = emptyCells(extraColumns);
  const rows: GridRow[] = [
    ...sheet.rows.map((row) => ({ ...row, cells: [...row.cells, ...padding] })),
    ...Array.from({ length: extraRows }, (_, offset) => ({
      index: lastRow + offset + 1,
      height: DEFAULT_ROW_HEIGHT,
      cells: emptyCells(columns),
    })),
  ];
  return { ...sheet, columns, rows };
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/**
 * The page is self-contained: no network, no external fonts. Scripts and styles are inline and
 * generated here; cell text and sheet names are escaped and cell looks come from checked values.
 */
const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/**
 * Chrome (bar, headers, tabs) follows the reader's light or dark theme. The cells are the
 * workbook's paper: white with the workbook's own colours, as in Excel.
 */
const BASE_CSS = `
:root{color-scheme:light dark;--chrome:#f3f3f3;--chrome-fg:#4b5563;--line:#d4d4d4;--accent:#107c41;--pick:rgba(16,124,65,.14);--cell-font:Calibri,Carlito,"Noto Sans Bengali","Segoe UI",Arial,sans-serif}
@media (prefers-color-scheme:dark){:root{--chrome:#24262b;--chrome-fg:#c4c7cc;--line:#3b3e45;--accent:#3fbf7f}}
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:var(--chrome);color:var(--chrome-fg);font:12px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
.bar{position:fixed;top:0;left:0;right:0;height:30px;display:flex;align-items:center;gap:6px;padding:0 6px;border-bottom:1px solid var(--line)}
#lc-name{width:76px;height:22px;border:1px solid var(--line);border-radius:3px;background:transparent;color:inherit;font:inherit;padding:0 6px}
.fx{font-style:italic;opacity:.7}
#lc-fx{flex:1;min-width:0;height:22px;line-height:20px;border:1px solid var(--line);border-radius:3px;padding:0 6px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-family:var(--cell-font)}
.t{display:none}
.p{display:none}
.sc{position:fixed;top:30px;bottom:30px;left:0;right:0;overflow:auto;background:#fff}
.note{position:sticky;left:0;margin:0;padding:6px 10px;background:#fff8e1;color:#5f4b00;font-size:12px;border-bottom:1px solid #f0d58c}
.empty{margin:0;padding:16px;color:#6b7280;background:#fff}
table{border-collapse:collapse;table-layout:fixed;width:max-content;font:11pt var(--cell-font);color:#000}
tr{height:${DEFAULT_ROW_HEIGHT}px}
td{border:1px solid #dadce0;padding:0 3px;overflow:hidden;white-space:nowrap;vertical-align:bottom;background:#fff;line-height:1.15;cursor:cell}
th{background:var(--chrome);color:var(--chrome-fg);font:11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-weight:400;border:1px solid var(--line);text-align:center;position:sticky;padding:0 2px}
thead th{top:0;z-index:3;height:${HEADER_HEIGHT}px}
tbody th{left:0;z-index:2}
thead th.c{left:0;z-index:4}
.n{text-align:right}
.b,.e{text-align:center}
.f{color:#9aa0a6;font-style:italic}
nav{position:fixed;bottom:0;left:0;right:0;height:30px;display:flex;gap:2px;padding-left:40px;border-top:1px solid var(--line);overflow-x:auto;white-space:nowrap}
nav label{padding:6px 14px;cursor:pointer;border-bottom:2px solid transparent}
nav label:hover{color:var(--accent)}
`;

const SELECTION_CSS = `
td.in{background-image:linear-gradient(var(--pick),var(--pick))}
td.sel{outline:2px solid var(--accent);outline-offset:-2px}
`;

/** View-only: select a cell or range, move with the arrow keys, copy as tab-separated text. */
const SCRIPT = `
(function(){
var nameBox=document.getElementById('lc-name'),fx=document.getElementById('lc-fx');
var layouts=new WeakMap(),active=null,anchor=null,marked=[];
function letters(n){var s='';for(;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s}
function layout(table){var m=layouts.get(table);if(m)return m;
var cols=table.getAttribute('data-cols').split(',').map(Number),rows=table.tBodies[0].rows,taken=[];
for(var r=0;r<rows.length;r++){taken[r]=taken[r]||[];var p=0,cells=rows[r].cells;
for(var i=1;i<cells.length;i++){var td=cells[i];while(taken[r][p])p++;
for(var a=0;a<td.rowSpan;a++){taken[r+a]=taken[r+a]||[];for(var b=0;b<td.colSpan;b++)taken[r+a][p+b]=td}
td._r=r;td._p=p;p+=td.colSpan}}
m={cols:cols,rows:rows,taken:taken};layouts.set(table,m);return m}
function at(m,r,p){return m.taken[r]&&m.taken[r][p]}
function clear(){for(var i=0;i<marked.length;i++)marked[i].classList.remove('in','sel');marked=[]}
function show(m,td){nameBox.value=letters(m.cols[td._p])+m.rows[td._r].cells[0].textContent;
var f=td.getAttribute('data-f');fx.textContent=f||td.textContent;fx.classList.toggle('fx',!!f&&td.classList.contains('f'))}
function select(table,td,extend){var m=layout(table);clear();
if(!extend||!anchor||anchor.table!==table)anchor={table:table,r:td._r,p:td._p};
active={table:table,r:td._r,p:td._p,td:td};
var r1=Math.min(anchor.r,active.r),r2=Math.max(anchor.r,active.r),p1=Math.min(anchor.p,active.p),p2=Math.max(anchor.p,active.p);
if(r1!==r2||p1!==p2){for(var r=r1;r<=r2;r++)for(var p=p1;p<=p2;p++){var c=at(m,r,p);if(c&&marked.indexOf(c)<0){c.classList.add('in');marked.push(c)}}}
td.classList.add('sel');marked.push(td);show(m,td)}
document.addEventListener('click',function(e){var td=e.target.closest&&e.target.closest('td');if(td)select(td.closest('table'),td,e.shiftKey)});
document.addEventListener('keydown',function(e){if(!active)return;
var d={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[e.key];if(!d)return;e.preventDefault();
var m=layout(active.table),r=active.r,p=active.p,next=active.td;
while(next===active.td){r+=d[0];p+=d[1];next=at(m,r,p);if(!next)return}
select(active.table,next,e.shiftKey);next.scrollIntoView({block:'nearest',inline:'nearest'})});
document.addEventListener('copy',function(e){if(!active||!anchor||!e.clipboardData)return;var m=layout(active.table),lines=[];
for(var r=Math.min(anchor.r,active.r);r<=Math.max(anchor.r,active.r);r++){var line=[];
for(var p=Math.min(anchor.p,active.p);p<=Math.max(anchor.p,active.p);p++){var c=at(m,r,p);line.push(c&&c._r===r&&c._p===p&&!c.classList.contains('f')?c.textContent:'')}
lines.push(line.join('\\t'))}
e.clipboardData.setData('text/plain',lines.join('\\n'));e.preventDefault()});
document.addEventListener('change',function(e){if(e.target.name==='lc-sheet'){clear();active=anchor=null;nameBox.value='';fx.textContent=''}});
})();
`;

interface RenderOptions {
  /** False drops the workbook's cell looks to fit the size limit; the grid stays. */
  styled: boolean;
}

function cellHtml(
  cell: GridCell,
  position: number,
  sheet: GridSheet,
  rowFrozen: boolean,
  options: RenderOptions,
): string {
  const classes: string[] = [];
  if (options.styled && cell.style >= 0) {
    classes.push(`s${cell.style}`);
  }
  if (cell.stale) {
    classes.push('f');
  } else if (cell.kind === 'number') {
    classes.push('n');
  } else if (cell.kind === 'bool' || cell.kind === 'error') {
    classes.push(cell.kind === 'bool' ? 'b' : 'e');
  }
  if (position < sheet.frozenColumns) {
    classes.push(rowFrozen ? `k${position} zk` : `k${position}`);
  }
  const attributes = [
    classes.length ? ` class="${classes.join(' ')}"` : '',
    cell.rowSpan ? ` rowspan="${cell.rowSpan}"` : '',
    cell.colSpan ? ` colspan="${cell.colSpan}"` : '',
    cell.formula ? ` data-f="=${escapeHtml(cell.formula)}"` : '',
  ].join('');
  const text = cell.stale && cell.formula ? `=${cell.formula}` : cell.text;
  return `<td${attributes}>${escapeHtml(text)}</td>`;
}

/**
 * Sticky offsets for frozen rows (`.z<n>`) and frozen columns (`.k<n>`). Layers, low to high:
 * scrolling cells, frozen cells, the frozen corner (`.zk`), row numbers, column letters.
 * `scroll-padding` keeps keyboard scrolling from tucking a cell under the frozen area.
 */
function frozenCss(sheet: GridSheet, index: number, gutter: number): string {
  const panel = `#lc-p${index}`;
  const rules: string[] = [];
  let top = HEADER_HEIGHT;
  for (const row of sheet.rows) {
    if (row.index > sheet.frozenRows) {
      break;
    }
    rules.push(
      `${panel} .z${row.index}>td{position:sticky;top:${top}px;z-index:1}${panel} .z${row.index}>th{top:${top}px;z-index:3}`,
    );
    top += row.height;
  }
  let left = gutter;
  sheet.columns.forEach((column, position) => {
    if (position < sheet.frozenColumns) {
      rules.push(`${panel} .k${position}{position:sticky;left:${left}px;z-index:1}`);
      left += column.width;
    }
  });
  rules.push(`${panel} td.zk{z-index:2}${panel} .sc{scroll-padding:${top}px 0 0 ${left}px}`);
  return rules.join('\n');
}

const gutterWidth = (sheet: GridSheet): number =>
  Math.max(40, String(sheet.rows[sheet.rows.length - 1]?.index ?? 1).length * 8 + 16);

function sheetHtml(sheet: GridSheet, options: RenderOptions): string {
  const gutter = gutterWidth(sheet);
  const note = sheet.totalRows
    ? `<p class="note">Showing the first ${sheet.rows[sheet.rows.length - 1].index.toLocaleString('en-US')} of ${sheet.totalRows.toLocaleString('en-US')} rows. Download the file to see the rest.</p>`
    : '';
  const colgroup = `<colgroup><col style="width:${gutter}px">${sheet.columns
    .map((column) => `<col style="width:${column.width}px">`)
    .join('')}</colgroup>`;
  const head = `<thead><tr><th class="c"></th>${sheet.columns
    .map((column) => `<th>${columnName(column.index)}</th>`)
    .join('')}</tr></thead>`;
  const positions = new Map(sheet.columns.map((column, position) => [column.index, position]));
  const body = sheet.rows
    .map((row) => {
      const height = row.height !== DEFAULT_ROW_HEIGHT ? ` style="height:${row.height}px"` : '';
      const frozen = row.index <= sheet.frozenRows ? ` class="z${row.index}"` : '';
      const cells = row.cells
        .map((cell) =>
          cellHtml(
            cell,
            positions.get(cell.column) ?? 0,
            sheet,
            row.index <= sheet.frozenRows,
            options,
          ),
        )
        .join('');
      return `<tr${height}${frozen}><th>${row.index}</th>${cells}</tr>`;
    })
    .join('');
  const columns = sheet.columns.map((column) => column.index).join(',');
  return `${note}<table data-cols="${columns}">${colgroup}${head}<tbody>${body}</tbody></table>`;
}

/** A complete, self-contained HTML page showing the workbook as a read-only grid. */
export function renderGrid(book: GridBook, options: RenderOptions = { styled: true }): string {
  const sheets = book.sheets.map(withFiller);
  const styleCss = options.styled ? book.styles.map((css, id) => `.s${id}{${css}}`).join('\n') : '';
  const tabCss = sheets
    .map(
      (_, i) =>
        `#lc-t${i}:checked~#lc-p${i}{display:block}#lc-t${i}:checked~nav label[for=lc-t${i}]{color:var(--accent);font-weight:600;border-bottom-color:var(--accent)}`,
    )
    .join('\n');
  const frozen = sheets.map((sheet, i) => frozenCss(sheet, i, gutterWidth(sheet))).join('\n');
  const radios = sheets
    .map(
      (_, i) =>
        `<input type="radio" name="lc-sheet" id="lc-t${i}" class="t"${i === 0 ? ' checked' : ''}>`,
    )
    .join('');
  const panels = sheets
    .map(
      (sheet, i) =>
        `<section class="p" id="lc-p${i}"><div class="sc">${sheetHtml(sheet, options)}</div></section>`,
    )
    .join('');
  const tabs = sheets
    .map((sheet, i) => `<label for="lc-t${i}">${escapeHtml(sheet.name)}</label>`)
    .join('');
  const content = sheets.length
    ? `${radios}${panels}<nav aria-label="Sheets">${tabs}</nav>`
    : '<div class="sc"><p class="empty">This workbook has no visible sheets.</p></div>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<title>Preview</title>
<style>${BASE_CSS}
${styleCss}
${SELECTION_CSS}
${frozen}
${tabCss}</style>
</head>
<body>
<div class="bar"><input id="lc-name" aria-label="Selected cell" readonly><div id="lc-fx" role="status" aria-label="Cell contents"></div></div>
${content}
<script>${SCRIPT}</script>
</body>
</html>`;
}
