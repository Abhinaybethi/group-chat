const {createApp}=require('../src/app');
const {attachLive}=require('../src/chat/live');
const WebSocket=require('ws');
test('authenticated clients receive saved messages; anonymous connection rejected',async()=>{
 const app=createApp({databasePath:':memory:'});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const live=attachLive(server,app);const base='http://127.0.0.1:'+server.address().port;
 const signup=async(email,phone)=>{const r=await fetch(base+'/signup',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({fullName:'Test User',email,phone,country:'IN',password:'Password123!'})});expect(r.status).toBe(201);return r.headers.get('set-cookie').split(';')[0];};
 const sockets=[];try{
 const a=await signup('a@example.com','9876543210'),b=await signup('b@example.com','9876543211');
 const connect=cookie=>new Promise((resolve,reject)=>{const ws=new WebSocket(base.replace('http','ws')+'/ws/chat',{origin:base,headers:cookie?{Cookie:cookie}:{}});sockets.push(ws);ws.once('open',()=>resolve(ws));ws.once('error',reject);});
 await expect(connect()).rejects.toThrow();
 const clients=await Promise.all([connect(a),connect(b)]);
 const events=clients.map(ws=>new Promise(resolve=>ws.once('message',data=>resolve(JSON.parse(data)))));
 const r=await fetch(base+'/api/chat/conversations/team/messages',{method:'POST',headers:{Cookie:a,'Content-Type':'application/json'},body:JSON.stringify({message:'Live hello'})});expect(r.status).toBe(201);const saved=(await r.json()).message;
 for(const event of await Promise.all(events))expect(event).toEqual({type:'message.created',conversationId:'team',message:saved});
 expect(app.locals.store.listMessages('team')).toHaveLength(1);
 }finally{for(const ws of sockets)ws.terminate();live.close();server.closeAllConnections();await new Promise(r=>server.close(r));app.locals.store.close();}
},15000);
