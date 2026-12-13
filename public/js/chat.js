(function(){
'use strict';
const M=window.CoveChat, chats=[], $=id=>document.getElementById(id);
let active=null, user=null, busy=false, socket=null;const drafts=new Map();
const timeline=$('timeline'), input=$('message'), send=$('send');
const clock=at=>new Date(at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
function node(tag,cls,value){const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined)e.textContent=value;return e;}
function bottom(){timeline.scrollTop=timeline.scrollHeight;$('jump').hidden=true;}
function nearBottom(){return timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<80;}
const CONNECTION_LABELS={live:'Live',connecting:'Connecting',reconnecting:'Reconnecting',offline:'Offline'};
function connection(state){const el=$('connection');el.dataset.state=state;el.textContent=CONNECTION_LABELS[state];el.setAttribute('aria-label','Connection: '+CONNECTION_LABELS[state]);}
function list(){const matches=M.filterChats(chats,$('search').value);$('conversations').replaceChildren();$('empty').hidden=matches.length>0;matches.forEach(c=>{const b=node('button','conversation');b.type='button';b.setAttribute('aria-current',String(c===active));const last=c.messages[c.messages.length-1];const info=node('span','info');info.append(node('strong','',c.name),node('small','',last?last.text:'No messages'));b.append(node('span','avatar',c.initials),info,node('time','',last?clock(last.at):''));b.addEventListener('click',()=>{if(active)drafts.set(active.id,input.value);active=c;input.value=drafts.get(c.id)||'';resize();render();load(c);$('shell').classList.add('open');$('chat-name').setAttribute('tabindex','-1');$('chat-name').focus();});$('conversations').append(b);});}
function render(follow=true){const previous=timeline.scrollTop; if(!active)return; $('chat-name').textContent=active.name;$('avatar').textContent=active.initials;timeline.replaceChildren();if(!active.messages.length)timeline.append(node('div','date','No messages yet'));let day='';active.messages.forEach(m=>{const d=new Date(m.at).toLocaleDateString([], {dateStyle:'medium'});if(d!==day){timeline.append(node('div','date',d));day=d;}const row=node('div','message-row'+(m.out?' out':'')),bubble=node('div','bubble');if(!m.out)bubble.append(node('span','sender',m.sender));const t=node('time','',clock(m.at));t.dateTime=m.at;bubble.append(node('p','',m.text),t);row.append(bubble);timeline.append(row);});list();if(follow)bottom();else {timeline.scrollTop=previous;$('jump').hidden=false;}}
function resize(){input.style.height='auto';input.style.height=Math.min(input.scrollHeight,120)+'px';send.disabled=busy||!active||!user||!input.value.trim();}
$('search').addEventListener('input',list);input.addEventListener('input',resize);
input.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){e.preventDefault();if(!send.disabled)$('compose').requestSubmit();}});
async function api(path,options){const r=await fetch(path,{cache:'no-store',...options});if(r.status===401){location.replace('/login');throw Error('Session expired');}if(!r.ok)throw Error('Request failed ('+r.status+')');return r.json();}
function status(text){$('chat-status').textContent=text;}
function liveMessage(d){if(!d||d.type!=='message.created'||!d.conversationId||!d.message)return;const c=chats.find(x=>x.id===d.conversationId);if(!c||c.messages.some(m=>m.id===d.message.id))return;const stick=active===c&&nearBottom();c.messages.push(mapped(d.message));c.messages.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));if(active===c)render(stick);else list();}
function resync(){chats.forEach(load);list();}
function connectLive(){
 if(socket)return;
 socket=io();
 socket.on('connect',()=>{connection('live');status('Live connected');resync();});
 socket.on('disconnect',reason=>{
  if(reason==='io server disconnect'){
   connection('offline');status('Signed out or session expired.');
   api('/api/auth/me').then(()=>socket.connect()).catch(()=>{});
  }else{connection('reconnecting');status('Disconnected · reconnecting…');}
 });
 socket.on('connect_error',error=>{
  if(error&&error.data&&error.data.code==='UNAUTHENTICATED'){connection('offline');location.replace('/login');return;}
  connection('reconnecting');status('Live unavailable · retrying…');
 });
 socket.on('message.created',liveMessage);
}
function mapped(m){return {...m,out:m.userId===user.id};}
async function load(c){try{const d=await api('/api/chat/conversations/'+encodeURIComponent(c.id)+'/messages');const merged=new Map([...c.messages,...d.messages.map(mapped)].map(m=>[m.id,m]));c.messages=[...merged.values()].sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));if(active===c)render(nearBottom());}catch(e){status('Could not load messages. Refresh to retry.');}}
$('compose').addEventListener('submit',async e=>{e.preventDefault();if(busy||!active||!user||!input.value.trim())return;const c=active,text=input.value;busy=true;resize();status('Saving…');try{const d=await api('/api/chat/conversations/'+encodeURIComponent(c.id)+'/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:text})});if(!c.messages.some(m=>m.id===d.message.id))c.messages.push(mapped(d.message));if(active===c&&input.value===text)input.value='';if(drafts.get(c.id)===text)drafts.delete(c.id);if(active===c)render();else list();status('Saved');}catch(e){status('Could not confirm save. Your draft is retained; refresh before retrying.');}finally{busy=false;resize();}});
$('back').addEventListener('click',()=>{$('shell').classList.remove('open');$('search').focus();});
timeline.addEventListener('scroll',()=>{$('jump').hidden=timeline.scrollHeight-timeline.scrollTop-timeline.clientHeight<80;});$('jump').addEventListener('click',bottom);
(async()=>{try{const d=await api('/api/auth/me');user=d.user;$('profile').textContent=user.fullName.slice(0,2).toUpperCase();const data=await api('/api/chat/conversations');chats.push(...data.conversations.map(c=>({...c,initials:c.name.split(' ').map(x=>x[0]).slice(0,2).join(''),messages:[]})));active=chats[0];render();resize();connectLive();await Promise.all(chats.map(load));list();}catch(e){status('Unable to load chats. Refresh to retry.');}})();resize();
})();