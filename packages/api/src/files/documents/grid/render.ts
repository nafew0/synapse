import { MARK_LIMITS } from 'librechat-data-provider';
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
:root{color-scheme:light dark;--chrome:#f3f3f3;--chrome-fg:#4b5563;--line:#d4d4d4;--accent:#107c41;--mark:#b45309;--changed:#1d4ed8;--pick:rgba(16,124,65,.14);--cell-font:Calibri,Carlito,"Noto Sans Bengali","Segoe UI",Arial,sans-serif}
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

/**
 * Waiting comments (`mk`) get a solid line around their range and changed cells (`hl`) a dashed
 * box each, both with their numbers. Drawn on the cells themselves, so they follow merges,
 * frozen panes and scrolling; the numbers are generated content, so copied text leaves them out.
 */
const MARK_CSS = `
td.hl{outline:2px dashed var(--changed);outline-offset:-2px}
td.sel{outline:2px solid var(--accent)}
td.mk{box-shadow:inset 0 var(--mt,0px) 0 var(--mark),inset 0 var(--mb,0px) 0 var(--mark),inset var(--ml,0px) 0 0 var(--mark),inset var(--mr,0px) 0 0 var(--mark)}
.mk-t{--mt:2px}.mk-b{--mb:-2px}.mk-l{--ml:2px}.mk-r{--mr:-2px}
td[data-mk]::before,td[data-hl]::after{display:inline-block;margin:0 3px;padding:0 4px;border:1px solid #fff;color:#fff;font:700 10px/12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;vertical-align:middle}
td[data-mk]::before{content:attr(data-mk);background:var(--mark);border-radius:8px}
td[data-hl]::after{content:attr(data-hl);background:var(--changed);border-radius:2px}
label.mk::before{content:"\\25CF";margin-right:4px}
label.hl::after{content:"\\25A1";margin-left:4px}
`;

/** The button beside the selected cells. It sits in the sheet's scroller, over every other layer. */
const COMMENT_CSS = `
.ask{position:absolute;top:0;left:0;z-index:5;display:inline-flex;align-items:center;gap:5px;height:26px;max-width:220px;padding:0 9px;border:1px solid #fff;border-radius:13px;background:var(--mark);color:#fff;font:600 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.35);cursor:pointer;user-select:none;-webkit-user-select:none}
.ask[hidden]{display:none}
.ask:hover{filter:brightness(.88)}
.ask:focus-visible{outline:2px solid var(--mark);outline-offset:2px}
.ask svg{flex:none}
.ask span{overflow:hidden;text-overflow:ellipsis;line-height:1.4}
.ask span:empty{display:none}
.drag{user-select:none;-webkit-user-select:none}
`;

const COMMENT_BUTTON =
  '<button type="button" id="lc-comment" class="ask" aria-label="Comment" aria-keyshortcuts="Enter" hidden><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM12 7v6M9 10h6"/></svg><span></span></button>';

/**
 * View-only: select a cell, or a range by dragging, Shift-click or Shift and the arrow keys; copy
 * as tab-separated text.
 *
 * The app that shows this page can turn marking on (`mode`), have waiting comments (`pins`) and
 * changed cells (`highlight`) outlined, and scroll to one (`focus`). While marking is on, the page
 * reports what is selected and, once the selection has settled, shows a Comment button beside it.
 * That button, or Enter, asks the app for a comment box (`commit`); the app says which part has
 * one open (`draft`), and the button stays away from it.
 * Message types: `librechat-data-provider`, `marks.ts`.
 *
 * `place` puts the button at the bottom right corner of the visible part of the selection, outside
 * it. Each axis flips to the other side when there is no room, and only a selection that fills the
 * view has the button inside it. Room ends at the headers and, for cells that scroll, at the frozen
 * rows and columns. It runs on scroll too, because frozen cells do not move with the scroller.
 */
const SCRIPT = `
(function(){
var nameBox=document.getElementById('lc-name'),fx=document.getElementById('lc-fx');
var layouts=new WeakMap(),active=null,anchor=null,marked=[],marking=false,moved=false;
var ask=document.getElementById('lc-comment'),draft='',settled=false,dragging=false;
var DRAW={pins:['mk','data-mk'],highlight:['hl','data-hl']},spots={pins:{},highlight:{}};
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
function address(m,r,p){return letters(m.cols[p])+m.rows[r].cells[0].textContent}
function post(message){message.source='lc-mark';message.version=1;parent.postMessage(message,'*')}
function picked(){var m=layout(active.table);
var from=address(m,Math.min(anchor.r,active.r),Math.min(anchor.p,active.p)),to=address(m,Math.max(anchor.r,active.r),Math.max(anchor.p,active.p));
var tab=document.querySelector('label[for=lc-t'+active.table.closest('section').id.slice(4)+']');
return {kind:'cells',sheet:tab.textContent,range:from===to?from:from+':'+to}}
function key(mark){return mark?mark.sheet+'!'+mark.range:''}
function report(commit){moved=false;if(!marking||!active)return;var message={type:'selection',mark:picked()};if(commit)message.commit=true;post(message)}
function place(){ask.hidden=!marking||!settled||!active||key(picked())===draft;if(ask.hidden)return;
var m=layout(active.table),sc=active.table.parentNode,gap=4;if(ask.parentNode!==sc)sc.appendChild(ask);
var first=at(m,Math.min(anchor.r,active.r),Math.min(anchor.p,active.p))||active.td,last=at(m,Math.max(anchor.r,active.r),Math.max(anchor.p,active.p))||active.td;
var o=sc.getBoundingClientRect(),a=first.getBoundingClientRect(),b=last.getBoundingClientRect(),css=getComputedStyle(sc);
var headW=m.rows[0].cells[0].offsetWidth,headH=active.table.tHead.offsetHeight;
var minX=o.left+(/\\bk\\d/.test(first.className)?headW:parseFloat(css.scrollPaddingLeft)||headW),maxX=o.left+sc.clientWidth;
var minY=o.top+(/\\bz\\d/.test(first.parentNode.className)?headH:parseFloat(css.scrollPaddingTop)||headH),maxY=o.top+sc.clientHeight;
var left=Math.max(a.left,minX),right=Math.min(Math.max(a.right,b.right),maxX),top=Math.max(a.top,minY),bottom=Math.min(Math.max(a.bottom,b.bottom),maxY);
if(right<left||bottom<top){ask.hidden=true;return}
var w=ask.offsetWidth,h=ask.offsetHeight;
var x=right+gap+w<=maxX?right+gap:left-gap-w>=minX?left-gap-w:Math.max(minX,right-gap-w);
var y=bottom+gap+h<=maxY?bottom+gap:top-gap-h>=minY?top-gap-h:Math.max(minY,bottom-gap-h);
ask.style.left=x-o.left+sc.scrollLeft+'px';ask.style.top=y-o.top+sc.scrollTop+'px'}
function settle(){settled=true;report();place()}
function unsettle(){settled=false;place()}
function name(labels){var text=labels&&typeof labels.comment==='string'?labels.comment.trim().slice(0,${MARK_LIMITS.label}):'';if(!text)return;
ask.lastChild.textContent=text;ask.removeAttribute('aria-label')}
function leave(){clear();active=anchor=null;nameBox.value='';fx.textContent='';unsettle();if(marking)post({type:'cleared'})}
function column(s){var n=0;for(var i=0;i<s.length;i++)n=n*26+s.charCodeAt(i)-64;return n}
function area(table,range){var q=/^([A-Z]+)(\\d+)(?::([A-Z]+)(\\d+))?$/.exec(range),rows=[],cols=[];if(!q)return null;
var m=layout(table),left=column(q[1]),right=column(q[3]||q[1]),top=+q[2],bottom=+(q[4]||q[2]);
for(var p=0;p<m.cols.length;p++)if(m.cols[p]>=left&&m.cols[p]<=right)cols.push(p);
for(var r=0;r<m.rows.length;r++){var n=+m.rows[r].cells[0].textContent;if(n>bottom)break;if(n>=top)rows.push(r)}
return rows.length&&cols.length?{m:m,r1:rows[0],r2:rows[rows.length-1],p1:cols[0],p2:cols[cols.length-1]}:null}
function outline(a){var seen=new Set();
function edge(r,p){var td=at(a.m,r,p);if(!td||seen.has(td))return;seen.add(td);td.classList.add('mk');
if(td._r<=a.r1)td.classList.add('mk-t');if(td._r+td.rowSpan-1>=a.r2)td.classList.add('mk-b');
if(td._p<=a.p1)td.classList.add('mk-l');if(td._p+td.colSpan-1>=a.p2)td.classList.add('mk-r')}
for(var p=a.p1;p<=a.p2;p++){edge(a.r1,p);edge(a.r2,p)}for(var r=a.r1;r<=a.r2;r++){edge(r,a.p1);edge(r,a.p2)}}
function fill(a){for(var r=a.r1;r<=a.r2;r++)for(var p=a.p1;p<=a.p2;p++){var td=at(a.m,r,p);if(td)td.classList.add('hl')}}
function draw(type,items){var name=DRAW[type][0],attr=DRAW[type][1],old=document.querySelectorAll('.'+name),tabs=document.querySelectorAll('nav label');
for(var i=0;i<old.length;i++){old[i].classList.remove(name);if(name==='mk')old[i].classList.remove('mk-t','mk-b','mk-l','mk-r');old[i].removeAttribute(attr)}
spots[type]={};
items.forEach(function(item){var mark=item.mark;if(mark.kind!=='cells')return;
for(var i=0;i<tabs.length;i++)if(tabs[i].textContent===mark.sheet)break;if(i===tabs.length)return;tabs[i].classList.add(name);
var a=area(document.querySelector('#lc-p'+i+' table'),mark.range);if(!a)return;if(type==='pins')outline(a);else fill(a);
if(!item.number)return;var td=at(a.m,a.r1,a.p1),had=td.getAttribute(attr);td.setAttribute(attr,had?had+', '+item.number:item.number);
if(!spots[type][item.number])spots[type][item.number]={sheet:i,td:td}})}
function go(number){var spot=spots.pins[number]||spots.highlight[number];if(!spot)return;
var tab=document.getElementById('lc-t'+spot.sheet);if(!tab.checked){tab.checked=true;leave()}
spot.td.scrollIntoView({block:'center',inline:'center'})}
function show(m,td){nameBox.value=address(m,td._r,td._p);
var f=td.getAttribute('data-f');fx.textContent=f||td.textContent;fx.classList.toggle('fx',!!f&&td.classList.contains('f'))}
function select(table,td,extend){var m=layout(table);clear();
if(!extend||!anchor||anchor.table!==table)anchor={table:table,r:td._r,p:td._p};
active={table:table,r:td._r,p:td._p,td:td};
var r1=Math.min(anchor.r,active.r),r2=Math.max(anchor.r,active.r),p1=Math.min(anchor.p,active.p),p2=Math.max(anchor.p,active.p);
if(r1!==r2||p1!==p2){for(var r=r1;r<=r2;r++)for(var p=p1;p<=p2;p++){var c=at(m,r,p);if(c&&!c.classList.contains('in')){c.classList.add('in');marked.push(c)}}}
td.classList.add('sel');marked.push(td);show(m,td)}
function cellOf(e){return e.target.closest&&e.target.closest('td')}
function drop(){dragging=false;document.body.classList.remove('drag');settle()}
document.addEventListener('mousedown',function(e){var td=e.button===0&&cellOf(e);if(!td)return;dragging=true;select(td.closest('table'),td,e.shiftKey);unsettle()});
document.addEventListener('mouseover',function(e){if(!dragging)return;if(!(e.buttons&1)){drop();return}
var td=cellOf(e);if(!td||td===active.td||td.closest('table')!==active.table)return;
document.body.classList.add('drag');getSelection().removeAllRanges();select(active.table,td,true)});
document.addEventListener('mouseup',function(e){if(dragging&&e.button===0)drop()});
document.addEventListener('click',function(e){var td=!e.detail&&cellOf(e);if(td){select(td.closest('table'),td,e.shiftKey);settle()}});
ask.addEventListener('click',function(){report(true)});
document.addEventListener('scroll',place,true);
window.addEventListener('resize',place);
document.addEventListener('keydown',function(e){
if(marking&&active&&e.key==='Enter'&&e.target!==ask){e.preventDefault();if(!e.repeat)report(true);return}
if(marking&&active&&e.key==='Escape'){if(!e.repeat)leave();return}
var d={ArrowUp:[-1,0],ArrowDown:[1,0],ArrowLeft:[0,-1],ArrowRight:[0,1]}[e.key];if(!d||!active&&!marking)return;e.preventDefault();moved=true;unsettle();
if(!active){var first=document.querySelector('#lc-p'+document.querySelector('.t:checked').id.slice(4)+' tbody td');layout(first.closest('table'));select(first.closest('table'),first,false);return}
var m=layout(active.table),r=active.r,p=active.p,next=active.td;
while(next===active.td){r+=d[0];p+=d[1];next=at(m,r,p);if(!next)return}
select(active.table,next,e.shiftKey);next.scrollIntoView({block:'nearest',inline:'nearest'})});
document.addEventListener('keyup',function(e){if(moved&&!e.shiftKey)settle()});
document.addEventListener('copy',function(e){if(!active||!anchor||!e.clipboardData)return;var m=layout(active.table),lines=[];
for(var r=Math.min(anchor.r,active.r);r<=Math.max(anchor.r,active.r);r++){var line=[];
for(var p=Math.min(anchor.p,active.p);p<=Math.max(anchor.p,active.p);p++){var c=at(m,r,p);line.push(c&&c._r===r&&c._p===p&&!c.classList.contains('f')?c.textContent:'')}
lines.push(line.join('\\t'))}
e.clipboardData.setData('text/plain',lines.join('\\n'));e.preventDefault()});
document.addEventListener('change',function(e){if(e.target.name==='lc-sheet')leave()});
window.addEventListener('message',function(e){var message=e.data;
if(e.source!==parent||!message||message.source!=='lc-mark'||message.version!==1)return;
if(message.type==='mode'){marking=message.on===true;name(message.labels);if(active&&!dragging)settle();else place()}
else if(message.type==='draft'){draft=key(message.mark);place()}
else if(message.type==='focus')go(message.number);
else if((message.type==='pins'||message.type==='highlight')&&Array.isArray(message.items)){draw(message.type,message.items);place()}});
post({type:'ready',kinds:['cells']});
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
${MARK_CSS}
${COMMENT_CSS}
${frozen}
${tabCss}</style>
</head>
<body>
<div class="bar"><input id="lc-name" aria-label="Selected cell" readonly><div id="lc-fx" role="status" aria-label="Cell contents"></div></div>
${content}
${COMMENT_BUTTON}
<script>${SCRIPT}</script>
</body>
</html>`;
}
