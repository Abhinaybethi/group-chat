'use strict';
const {WebSocketServer,WebSocket}=require('ws');
const {currentSession}=require('../auth/session');
function attachLive(server,app){
 const store=app.locals.store;
 const wss=new WebSocketServer({noServer:true,maxPayload:1024,perMessageDeflate:false});
 function upgrade(req,socket,head){
  if(req.url!=='/ws/chat'||!req.headers.origin||req.headers.origin!==(req.socket.encrypted?'https':'http')+'://'+req.headers.host||!currentSession(req,store)){socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');return;}
  wss.handleUpgrade(req,socket,head,ws=>{ws.request=req;ws.alive=true;ws.on('error',()=>{});ws.on('pong',()=>{ws.alive=true;});ws.on('message',()=>ws.close(1008,'Receive only'));});
 }
 server.on('upgrade',upgrade);
 function broadcast(conversationId,message){
  const data=JSON.stringify({type:'message.created',conversationId,message});
  for(const ws of wss.clients){
   if(ws.readyState!==WebSocket.OPEN)continue;
   if(!currentSession(ws.request,store)){ws.close(1008,'Session expired');continue;}
   if(ws.bufferedAmount>1024*1024){ws.terminate();continue;}
   ws.send(data,err=>{if(err)ws.terminate();});
  }
 }
 app.locals.broadcastMessage=broadcast;
 const timer=setInterval(()=>{for(const ws of wss.clients){if(!ws.alive||!currentSession(ws.request,store)){ws.terminate();continue;}ws.alive=false;ws.ping();}},30000);timer.unref();
 return {close(){clearInterval(timer);server.off('upgrade',upgrade);delete app.locals.broadcastMessage;for(const ws of wss.clients)ws.terminate();wss.close();}};
}
module.exports={attachLive};
