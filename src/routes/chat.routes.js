'use strict';
const express=require('express');
const {currentSession}=require('../auth/session');
function createChatRouter(store){
 const router=express.Router();
 router.use((req,res,next)=>{
  res.setHeader('Cache-Control','no-store');
  const session=currentSession(req,store);
  if(!session)return res.status(401).json({ok:false,code:'UNAUTHENTICATED'});
  req.chatUser=session.user;
  if(req.method==='POST'){
   if(!req.is('application/json'))return res.status(415).json({ok:false,code:'JSON_REQUIRED'});
   if(req.headers['sec-fetch-site']==='cross-site'||(req.headers.origin&&req.headers.origin!==req.protocol+'://'+req.get('host')))return res.status(403).json({ok:false,code:'ORIGIN_REJECTED'});
  }
  next();
 });
 router.get('/conversations',(req,res)=>res.json({ok:true,conversations:store.listConversations()}));
 router.use('/conversations/:id/messages',(req,res,next)=>{if(!store.hasConversation(req.params.id))return res.status(404).json({ok:false,code:'CHAT_NOT_FOUND'});next();});
 router.get('/conversations/:id/messages',(req,res)=>res.json({ok:true,messages:store.listMessages(req.params.id)}));
 router.post('/conversations/:id/messages',(req,res)=>{
  const text=typeof req.body?.message==='string'?req.body.message.trim():'';
  if(!text||text.length>2000)return res.status(422).json({ok:false,code:'INVALID_MESSAGE'});
  const message=store.createMessage(req.params.id,req.chatUser,text);
  req.app.locals.broadcastMessage?.(req.params.id,message);
  return res.status(201).json({ok:true,message});
 });
 return router;
}
module.exports={createChatRouter};