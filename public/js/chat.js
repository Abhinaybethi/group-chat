(function(){
'use strict';
const M=window.CoveChat, chats=M.createChats(), $=id=>document.getElementById(id);
let active=chats[0];const drafts=new Map();
const timeline=$('timeline'), input=$('message'), send=$('send');
const clock=at=>new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
function node(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined)e.textContent=value;return e;}
function bottom(){timeline.scrollTop=timeline.scrollHeight;$('jump').hidden=true;}
function list(){const matches=M.filterChats(chats,$('search').value);$('conversations').replaceChildren();$('empty').hidden=matches.length>0;matches.forEach(c=>{const b=node('button','conversation');b.type='button';b.setAttribute('aria-current',String(c===active));const last=c.messages[c.messages.length-1];const info=node('span','info');info.append(node('strong','',c.name),node('small','',last?last.text:'No messages'));b.append(node('span','avatar',c.initials),info,node('time','',last?clock(last.at):''));b.addEventListener('click',()=>{drafts.set(active.id,input.value);active=c;input.value=drafts.get(c.id)||'';resize();render();$('shell').classList.add('open');$('chat-name').setAttribute('tabindex','-1');$('chat-name').focus();});$('conversations').append(b);});}
function render(){ $('chat-name').textContent=active.name;$('avatar').textContent=active.initials;timeline.replaceChildren();let day='';active.messages.forEach(m=>{const d=new Date(m.at).toLocaleDateString([], {dateStyle:'medium'});if(d!==day){timeline.append(node('div','date',d));day=d;}const row=node('div','message-row'+(m.out?' out':'')),bubble=node('div','bubble');if(!m.out)bubble.append(node('span','sender',m.sender));const t=node('time','',clock(m.at)+(m.out?' · Local':''));t.dateTime=m.at;bubble.append(node('p','',m.text),t);row.append(bubble);timeline.append(row);});list();bottom();}
function resize(){input.style.height='auto';input.style.height=Math.min(input.scrollHeight,120)+'px';send.disabled=!input.value.trim();}
$('search').addEventListener('input',list);input.addEventListener('input',resize);
input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!send.disabled)$('compose').requestSubmit();}});
$('compose').addEventListener('submit',e=>{e.preventDefault();if(!M.addMessage(active,input.value))return;input.value='';drafts.delete(active.id);resize();render();input.focus();});
$('back').addEventListener('click',()=>{$('shell').classList.remove('open');$('search').focus();});
timeline.addEventListener('scroll',()=>{$('jump').hidden=timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<80;});$('jump').addEventListener('click',bottom);
fetch('/api/auth/me',{cache:'no-store'}).then(r=>{if(r.status===401){location.replace('/login');return null;}return r.ok?r.json():null;}).then(d=>{if(d&&d.user)$('profile').textContent=d.user.fullName.slice(0,2).toUpperCase();}).catch(()=>{});
render();resize();
})();