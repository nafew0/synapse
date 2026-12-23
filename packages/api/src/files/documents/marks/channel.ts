import { MARK_LIMITS } from 'librechat-data-provider';

/** The button beside what is selected. Pages give `--mark` and `--mark-on`, its two colours. */
export const COMMENT_CSS = `
.ask{position:absolute;top:0;left:0;z-index:5;display:inline-flex;align-items:center;gap:5px;height:26px;max-width:220px;padding:0 9px;border:1px solid var(--mark-on);border-radius:13px;background:var(--mark);color:var(--mark-on);font:600 12px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,.35);cursor:pointer;user-select:none;-webkit-user-select:none}
.ask[hidden]{display:none}
.ask:hover{filter:brightness(.88)}
.ask:focus-visible{outline:2px solid var(--mark);outline-offset:2px}
.ask[aria-disabled=true]{background:#6b7280;color:#fff;border-style:dashed;cursor:help}
.ask svg{flex:none}
.ask span{overflow:hidden;text-overflow:ellipsis;line-height:1.4}
.ask span:empty{display:none}
`;

export const COMMENT_BUTTON =
  '<button type="button" id="lc-comment" class="ask" aria-label="Comment" aria-keyshortcuts="Enter" hidden><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM12 7v6M9 10h6"/></svg><span></span></button>';

/**
 * Declares `lcMarks(format)`, the part of a page's mark script that is the same for every format:
 * the messages to and from the app, and the Comment button. Embed it inside the page's own script,
 * after `COMMENT_BUTTON`. Message types: `librechat-data-provider`, `marks.ts`.
 *
 * While marking is on (`mode`) and the page says the selection has settled, the button shows beside
 * it. The button, or Enter, asks the app for a comment box (`commit`); the app says which part has
 * one open (`draft`), and the button stays away from it.
 *
 * `format` is what the page knows about its own kind of content:
 * - `kinds`: the mark kinds it announces.
 * - `selected()`: the selected place, `{ refused: reason }` when it cannot be commented on, or null.
 *   For a refused one the button is `aria-disabled`, and using it sends the reason.
 * - `key(place)`: a string that is equal for equal places.
 * - `spot()`: where the button goes, in viewport pixels, or null when the selection is out of view:
 *   `box`, the visible part of the selection; `room`, the space for the button; `host`, its parent;
 *   and `left` and `top`, the origin of the host's absolute positions.
 * - `draw(type, items)`: replaces the `pins` or the `highlight` outlines.
 * - `go(number)`: scrolls to the pin, or else the highlight, with that number.
 * - `mode()`, `draft(place)`: optional, called after those messages.
 *
 * It returns `on()`, `post(message)`, `last()` (the type last posted), `settle(yes)`, `place()` and
 * `ready()`.
 *
 * `place` puts the button at the bottom right corner of `box`, outside it. Each axis flips to the
 * other side when there is no room, and only a selection that fills the view has the button inside.
 */
export const CHANNEL_SCRIPT = String.raw`
function lcMarks(format){
var ask=document.getElementById('lc-comment'),marking=false,settled=false,draft='',last='';
function key(mark){return mark&&!mark.refused?format.key(mark):''}
function post(message){last=message.type;message.source='lc-mark';message.version=1;parent.postMessage(message,'*')}
function commit(){var mark=marking&&format.selected();if(!mark)return;
post(mark.refused?{type:'refused',reason:mark.refused}:{type:'selection',mark:mark,commit:true})}
function place(){var mark=marking&&settled?format.selected():null,open=key(mark);
var spot=mark&&!(open&&open===draft)?format.spot():null;ask.hidden=!spot;if(!spot)return;
if(mark.refused)ask.setAttribute('aria-disabled','true');else ask.removeAttribute('aria-disabled');
if(ask.parentNode!==spot.host)spot.host.appendChild(ask);
var gap=4,box=spot.box,room=spot.room,w=ask.offsetWidth,h=ask.offsetHeight;
var x=box.right+gap+w<=room.right?box.right+gap:box.left-gap-w>=room.left?box.left-gap-w:Math.max(room.left,box.right-gap-w);
var y=box.bottom+gap+h<=room.bottom?box.bottom+gap:box.top-gap-h>=room.top?box.top-gap-h:Math.max(room.top,box.bottom-gap-h);
ask.style.left=x-spot.left+'px';ask.style.top=y-spot.top+'px'}
function settle(yes){settled=yes;place()}
function name(labels){var text=labels&&typeof labels.comment==='string'?labels.comment.trim().slice(0,${MARK_LIMITS.label}):'';if(!text)return;
ask.lastChild.textContent=text;ask.removeAttribute('aria-label')}
ask.addEventListener('mousedown',function(e){e.preventDefault()});
ask.addEventListener('click',commit);
document.addEventListener('scroll',place,true);
window.addEventListener('resize',place);
document.addEventListener('keydown',function(e){
if(e.key!=='Enter'||!marking||e.target===ask||e.target.closest&&e.target.closest('a')||!format.selected())return;
e.preventDefault();if(!e.repeat)commit()});
window.addEventListener('message',function(e){var message=e.data;
if(e.source!==parent||!message||message.source!=='lc-mark'||message.version!==1)return;
if(message.type==='mode'){marking=message.on===true;name(message.labels);if(format.mode)format.mode();place()}
else if(message.type==='draft'){draft=key(message.mark);if(format.draft)format.draft(message.mark);place()}
else if(message.type==='focus')format.go(message.number);
else if((message.type==='pins'||message.type==='highlight')&&Array.isArray(message.items)){format.draw(message.type,message.items);place()}});
return {on:function(){return marking},last:function(){return last},post:post,settle:settle,place:place,
ready:function(){post({type:'ready',kinds:format.kinds})}}}
`;
