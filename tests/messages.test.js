const {createApp}=require('../src/app');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
let app,server,base,cookie,user,dir;
async function start(){app=createApp({databasePath:path.join(dir,'test.sqlite')});await new Promise(r=>{server=app.listen(0,'127.0.0.1',r)});base='http://127.0.0.1:'+server.address().port;}
async function stop(){server.closeAllConnections();await new Promise(r=>server.close(r));app.locals.store.close();}
function post(url,body,auth=cookie){return fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...(auth?{Cookie:auth}:{})},body:JSON.stringify(body)});}
const route='/api/chat/conversations/team/messages';
beforeAll(async()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),'cove-'));await start();const r=await post('/signup',{fullName:'Test User',email:'test@example.com',phone:'9876543210',country:'IN',password:'Password123!'},null);cookie=r.headers.get('set-cookie').split(';')[0];user=(await r.json()).user;});
afterAll(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});
test('unauthenticated send and read rejected',async()=>{expect((await post(route,{message:'hi'},null)).status).toBe(401);expect((await fetch(base+route)).status).toBe(401);});
test('invalid message and unknown room rejected',async()=>{expect((await post(route,{message:'  '})).status).toBe(422);expect((await post('/api/chat/conversations/no/messages',{message:'hi'})).status).toBe(404);});
test('message persisted with authenticated sender despite spoofed ID',async()=>{const r=await post(route,{message:'hello database',userId:'fake'});expect(r.status).toBe(201);expect((await r.json()).message.userId).toBe(user.id);await stop();await start();const h=await fetch(base+route,{headers:{Cookie:cookie}});expect((await h.json()).messages).toEqual(expect.arrayContaining([expect.objectContaining({text:'hello database',userId:user.id})]));});
test('room history is isolated',async()=>{const r=await fetch(base+'/api/chat/conversations/design/messages',{headers:{Cookie:cookie}});expect((await r.json()).messages).toEqual([]);});
test('GET returns complete history beyond 100 messages with sender IDs in chronological order',async()=>{for(let i=0;i<105;i++)app.locals.store.createMessage('friends',user,'History '+i);const r=await fetch(base+'/api/chat/conversations/friends/messages',{headers:{Cookie:cookie}});expect(r.status).toBe(200);const {messages}=await r.json();expect(messages).toHaveLength(105);expect(new Set(messages.map(m=>m.id)).size).toBe(105);expect(messages.every(m=>m.userId===user.id&&typeof m.text==='string')).toBe(true);expect(messages.map(m=>m.at)).toEqual(messages.map(m=>m.at).sort());});
test('chat browser scripts parse without syntax errors',()=>{const vm=require('node:vm');for(const name of ['chat.js','chat-model.js'])expect(()=>new vm.Script(fs.readFileSync(path.join(__dirname,'../public/js',name),'utf8'))).not.toThrow();});
