(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.CoveChat=api;})(typeof window==='undefined'?globalThis:window,function(){
'use strict';
function createChats(){const now=new Date();now.setHours(10,0,0,0);const msg=(sender,text,minute)=>({sender,text,at:new Date(now.getTime()+minute*60000).toISOString(),out:false});return [
{id:'team',name:'Project Team',initials:'PT',messages:[msg('Maya','Hey team! Ready for our next milestone?',0),msg('Arjun','Absolutely. The authentication flow is ready.',2),msg('Maya','Great! Let’s work on the chat experience next.',4)]},
{id:'design',name:'Design Studio',initials:'DS',messages:[msg('Riya','What do you think of the new dark theme?',12),msg('Dev','The teal accents look great.',15)]},
{id:'friends',name:'Weekend Crew',initials:'WC',messages:[msg('Sam','Anyone free this weekend?',20)]}
];}
function filterChats(chats,query){const q=String(query||'').trim().toLowerCase();return chats.filter(c=>c.name.toLowerCase().includes(q));}
function addMessage(chat,value,at=new Date()){const text=String(value||'').trim();if(!text||text.length>2000)return null;const message={sender:'You',text,at:at.toISOString(),out:true};chat.messages.push(message);return message;}
return {createChats,filterChats,addMessage};
});