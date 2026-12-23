import { MARK_LIMITS } from 'librechat-data-provider';
import { CHANNEL_SCRIPT, COMMENT_BUTTON, COMMENT_CSS } from './channel';

/** A bootstrap dispatches these on `document`, for the script below. */
export const TEXT_PAGE_EVENTS = {
  /** The document is on the page, for the first time or again. */
  rendered: 'lc-rendered',
  /** What is on the page moved or changed size. */
  fitted: 'lc-fitted',
} as const;

/**
 * Outlines are boxes in a layer over the page, so the document's own elements and text stay as they
 * are. Waiting comments (`lc-mk`) are boxed with a solid line and the part being commented on
 * (`lc-dr`) with a dashed one; changed paragraphs (`lc-hl`) are dashed in another colour. The lines
 * run outside the text. Numbers are generated content, so copied text leaves them out. A page with a
 * dark theme sets the colours again.
 */
export const TEXT_MARK_CSS = `
:root{--mark:#b45309;--mark-on:#fff;--mark-tint:rgba(180,83,9,.16);--changed:#1d4ed8;--changed-on:#fff;--changed-tint:rgba(29,78,216,.06)}
#lc-marks{position:absolute;top:0;left:0;width:0;height:0;z-index:4;pointer-events:none}
#lc-marks>div{position:absolute;box-sizing:border-box}
.lc-mk{background:var(--mark-tint);outline:1px solid var(--mark);box-shadow:0 2px 0 var(--mark)}
.lc-dr{background:var(--mark-tint);outline:2px dashed var(--mark)}
.lc-hl{background:var(--changed-tint);outline:2px dashed var(--changed)}
#lc-marks>[data-n]::before{content:attr(data-n);position:absolute;top:-10px;padding:0 4px;border:1px solid var(--mark-on);font:700 10px/12px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;white-space:nowrap}
.lc-mk[data-n]::before{left:-10px;border-radius:8px;background:var(--mark);color:var(--mark-on)}
.lc-hl[data-n]::before{right:-2px;border-radius:2px;background:var(--changed);color:var(--changed-on)}
${COMMENT_CSS}`;

export const TEXT_MARK_HTML = `<div id="lc-marks" aria-hidden="true"></div>${COMMENT_BUTTON}`;

/**
 * Lets the reader comment on text they select in a Word page, drawn by docx-preview or by mammoth.
 *
 * `norm` is `normalizeMarkText` of `librechat-data-provider`; a test holds the two together. `trace`
 * gives the same text with, for each character, where it starts and ends in the raw text.
 *
 * A place is one paragraph element (`BLOCKS`) of the document's body. `read` takes its text without
 * nested paragraphs and without the reference numbers docx-preview and mammoth write for notes. A
 * `wbr` is what docx-preview makes of a hyphen that must not break.
 * Headers, footers and note lists are outside docx-preview's `article`; mammoth's notes are known by
 * their link back to the reference. Text boxes (`svg`) are left out too.
 *
 * docx-preview draws a paragraph that holds a page break as two, so `find` also tries the last
 * paragraph of a page together with the first of the next.
 *
 * A place does not say which of several equal quotes in one paragraph it means. The page remembers
 * that for the comments made on it (`picked`); otherwise it is the first.
 */
export const TEXT_MARK_SCRIPT = String.raw`
(function(){${CHANNEL_SCRIPT}
var BLOCKS='p,h1,h2,h3,h4,h5,h6,li,blockquote',LIMIT=${MARK_LIMITS.text};
var NESTED=BLOCKS+',table,style,script,svg',NOTE_LINK='a[href^="#footnote-"],a[href^="#endnote-"]',NOTE_BACK='a[href^="#footnote-ref"],a[href^="#endnote-ref"]';
var layer=document.getElementById('lc-marks'),blocks=[],known=new Set(),reads=new Map(),picked=new Map();
var items={pins:[],highlight:[],draft:[]},targets={pins:[],highlight:[],draft:[]},boxes={pins:{},highlight:{},draft:{}};
var LOOKS={pins:'lc-mk',highlight:'lc-hl',draft:'lc-dr'},chosen=null,down=false,timer=0;

function clean(text){return text.normalize('NFC').replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g,'').replace(/[\t-\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g,' ')}
function norm(text){return clean(text).replace(/ +/g,' ').trim()}
function trace(raw){
  var text='',starts=[],ends=[],cluster=/[\u1100-\u11FF]+|[\s\S]\p{M}*/gu,match;
  while((match=cluster.exec(raw))){
    var piece=clean(match[0]);
    for(var i=0;i<piece.length;i++){
      if(piece[i]===' '&&(!text||text[text.length-1]===' '))continue;
      text+=piece[i];starts.push(match.index);ends.push(match.index+match[0].length);
    }
  }
  return {text:text.replace(/ $/,''),starts:starts,ends:ends};
}

function isNoteNumber(element){
  if(element.matches(NOTE_LINK))return true;
  return element.tagName==='SUP'&&/^\d+$/.test(element.textContent)&&!!element.closest('span[class*=footnote],span[class*=endnote]');
}
function read(block){
  var done=reads.get(block);if(done)return done;
  var parts=[],raw='';
  (function walk(parent){
    for(var node=parent.firstChild;node;node=node.nextSibling){
      if(node.nodeType===3){parts.push({node:node,from:raw.length});raw+=node.data}
      else if(node.nodeType!==1)continue;
      else if(node.tagName==='BR')raw+='\n';
      else if(node.tagName==='WBR')raw+='-';
      else if(!node.matches(NESTED)&&!isNoteNumber(node))walk(node);
    }
  })(block);
  done={parts:parts,raw:raw,text:norm(raw)};reads.set(block,done);return done;
}
function collect(){
  var slot=document.getElementById('lc-render');
  var articles=document.querySelectorAll(slot&&!slot.hidden?'#lc-render section.docx>article':'article.lc-docx');
  blocks=[];reads=new Map();
  articles.forEach(function(article){article.querySelectorAll(BLOCKS).forEach(function(block){
    var item=block.closest('li');
    if(!block.closest('svg')&&!(item&&item.querySelector(NOTE_BACK)))blocks.push(block);
  })});
  known=new Set(blocks);
}

function around(raw,from,to){
  if(raw.length<=LIMIT)return raw;
  var start=Math.max(0,Math.min(from-Math.floor((LIMIT-(to-from))/2),raw.length-LIMIT)),end=start+LIMIT,inside=/^[\p{M}\uDC00-\uDFFF]/u;
  while(start>0&&start<from&&inside.test(raw.slice(start)))start++;
  while(end<raw.length&&end>to&&inside.test(raw.slice(end)))end--;
  return raw.slice(start,end);
}
function selected(){
  chosen=null;
  var selection=getSelection();if(!selection||!selection.rangeCount||selection.isCollapsed)return null;
  var range=selection.getRangeAt(0),root=range.commonAncestorContainer,walker=document.createTreeWalker(root,4);
  var block=null,from=0,to=0;
  for(var node=root.nodeType===3?root:walker.nextNode();node;node=walker.nextNode()){
    if(!range.intersectsNode(node)){if(block)break;continue}
    var start=node===range.startContainer?range.startOffset:0,end=node===range.endContainer?range.endOffset:node.length;
    var parent=node.parentElement;
    if(!norm(node.data.slice(start,end))||!parent||parent.closest('style,script,#lc-marks,#lc-comment'))continue;
    var owner=parent.closest(BLOCKS);
    if(block&&owner!==block)return {refused:'several_paragraphs'};
    if(!owner||!known.has(owner)||parent.closest('svg'))return {refused:'outside_body'};
    var part=read(owner).parts.find(function(each){return each.node===node});
    if(!part)continue;
    if(!block){block=owner;from=part.from+start}
    to=part.from+end;
  }
  if(!block)return null;
  var raw=read(block).raw,text=read(block).text,occurrence=0;
  while(!norm(raw[from]))from++;
  while(!norm(raw[to-1]))to--;
  if(to-from>LIMIT)return {refused:'too_long'};
  for(var i=0;i<blocks.length;i++){if(read(blocks[i]).text===text)occurrence++;if(blocks[i]===block)break}
  chosen={block:block,from:from,to:to};
  return {kind:'text',quote:raw.slice(from,to),paragraph:around(raw,from,to),occurrence:occurrence};
}
function key(mark){return mark.kind==='text'?[norm(mark.quote),mark.occurrence,norm(mark.paragraph)].join('\n'):''}

function squeeze(text){return text.replace(/ /g,'')}
function find(mark){
  var text=norm(mark.paragraph),same=[],holding=[];if(!text)return [];
  blocks.forEach(function(block){var own=read(block).text;
    if(own===text)same.push(block);else if(own.indexOf(text)>=0)holding.push(block)});
  var list=same.length?same:holding;
  if(list.length)return [list[mark.occurrence-1]||list[0]];
  for(var i=1;i<blocks.length;i++){
    if(blocks[i-1].closest('article')===blocks[i].closest('article'))continue;
    if(squeeze(read(blocks[i-1]).text+read(blocks[i]).text)===squeeze(text))return [blocks[i-1],blocks[i]];
  }
  return [];
}
function locate(block,mark){
  var spots=trace(read(block).raw),quote=norm(mark.quote),wanted=picked.get(key(mark)),found=null;if(!quote)return null;
  for(var at=spots.text.indexOf(quote);at>=0;at=spots.text.indexOf(quote,at+1)){
    var span={block:block,from:spots.starts[at],to:spots.ends[at+quote.length-1]};
    if(!found||span.from===wanted)found=span;
  }
  return found;
}
function resolve(type){
  var merged=new Map();
  items[type].forEach(function(item){
    if(!item.mark||item.mark.kind!=='text')return;
    var where=find(item.mark),spans=where.map(function(block){return {block:block,from:0,to:-1}});
    if(type!=='highlight'){var quoted=where.map(function(block){return locate(block,item.mark)}).filter(Boolean);if(quoted.length)spans=quoted.slice(0,1)}
    if(!spans.length)return;
    var id=[blocks.indexOf(spans[0].block),spans[0].from,spans[0].to].join(),target=merged.get(id);
    if(!target){target={spans:spans,numbers:[]};merged.set(id,target)}
    if(item.number)target.numbers.push(item.number);
  });
  targets[type]=Array.from(merged.values());
}

function lines(span){
  var found=[];
  if(span.to>=0)read(span.block).parts.forEach(function(part){
    var start=Math.max(0,span.from-part.from),end=Math.min(part.node.length,span.to-part.from);if(start>=end)return;
    var range=document.createRange();range.setStart(part.node,start);range.setEnd(part.node,end);
    Array.from(range.getClientRects()).forEach(function(rect){
      if(!rect.width||!rect.height)return;
      var last=found[found.length-1],shared=last?Math.min(last.bottom,rect.bottom)-Math.max(last.top,rect.top):0;
      if(last&&shared>Math.min(last.bottom-last.top,rect.height)/2&&rect.left<=last.right+rect.height&&rect.right>=last.left-rect.height){
        last.left=Math.min(last.left,rect.left);last.right=Math.max(last.right,rect.right);
        last.top=Math.min(last.top,rect.top);last.bottom=Math.max(last.bottom,rect.bottom);
      }else found.push({left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom});
    });
  });
  return found.length?found:[span.block.getBoundingClientRect()];
}
function paint(){
  var origin=layer.getBoundingClientRect(),all=document.createDocumentFragment();
  ['highlight','pins','draft'].forEach(function(type){
    boxes[type]={};
    targets[type].forEach(function(target){
      var first=null;
      target.spans.forEach(function(span){lines(span).forEach(function(line){
        var box=document.createElement('div');box.className=LOOKS[type];
        box.style.left=line.left-origin.left+'px';box.style.top=line.top-origin.top+'px';
        box.style.width=line.right-line.left+'px';box.style.height=line.bottom-line.top+'px';
        all.appendChild(box);first=first||box;
      })});
      if(target.numbers.length)first.setAttribute('data-n',target.numbers.join(', '));
      target.numbers.forEach(function(number){boxes[type][number]=boxes[type][number]||first});
    });
  });
  layer.replaceChildren(all);
}
function draw(type,list){items[type]=list;resolve(type);paint()}
function redraw(){paint();channel.place()}

function spot(){
  var room={left:0,top:0,right:document.documentElement.clientWidth,bottom:window.innerHeight},box=null;
  var rects=chosen?lines(chosen):Array.from(getSelection().getRangeAt(0).getClientRects());
  rects.forEach(function(rect){
    var seen={left:Math.max(rect.left,room.left),top:Math.max(rect.top,room.top),right:Math.min(rect.right,room.right),bottom:Math.min(rect.bottom,room.bottom)};
    if(seen.right>seen.left&&seen.bottom>seen.top)box=seen;
  });
  var origin=layer.getBoundingClientRect();
  return box&&{host:document.body,box:box,room:room,left:origin.left,top:origin.top};
}
function settle(){
  if(down)return;
  channel.settle(true);if(!channel.on())return;
  var mark=selected(),last=channel.last();
  if(last==='refused'?!mark||!mark.refused:last==='selection'&&!mark)channel.post({type:'cleared'});
}
function soon(wait){clearTimeout(timer);timer=setTimeout(settle,wait)}

var channel=lcMarks({kinds:['text'],key:key,selected:selected,spot:spot,draw:draw,
  mode:function(){channel.settle(!down)},
  draft:function(mark){
    var now=mark&&selected();
    if(now&&!now.refused&&key(now)===key(mark))picked.set(key(mark),chosen.from);
    draw('draft',mark?[{mark:mark}]:[]);
  },
  go:function(number){var box=boxes.pins[number]||boxes.highlight[number];if(box)box.scrollIntoView({block:'center',inline:'nearest'})}});

document.addEventListener('selectionchange',function(){channel.settle(false);soon(200)});
document.addEventListener('mousedown',function(e){if(e.button!==0||e.target.closest&&e.target.closest('#lc-comment'))return;down=true;channel.settle(false)});
document.addEventListener('mousemove',function(e){if(down&&!(e.buttons&1)){down=false;soon(0)}});
document.addEventListener('mouseup',function(e){if(down&&e.button===0){down=false;soon(0)}});
document.addEventListener('keyup',function(e){if(e.key==='Shift')soon(0)});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&channel.on())getSelection().removeAllRanges()});
document.addEventListener('${TEXT_PAGE_EVENTS.rendered}',function(){collect();Object.keys(items).forEach(resolve);redraw();channel.ready()});
document.addEventListener('${TEXT_PAGE_EVENTS.fitted}',redraw);
document.addEventListener('load',redraw,true);
window.addEventListener('resize',redraw);
if(document.fonts&&document.fonts.addEventListener)document.fonts.addEventListener('loadingdone',redraw);
})();
`;
