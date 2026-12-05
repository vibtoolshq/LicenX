// Isolated TLS fixture only. Never targets an external server.
import https from 'node:https';
import { readFileSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync, randomBytes, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { canonicalJson, signPayload } from '../../../src/server/crypto.ts';
const require=createRequire(import.meta.url);
const {WebSocketServer}=require(process.env.LICENX_MOCK_WS_MODULE);
const dir=process.argv[2];
if(!dir)throw Error('temporary fixture directory required');
const pair=generateKeyPairSync('ed25519');
const publicKey=pair.publicKey.export({type:'spki',format:'pem'});
const privateKey=pair.privateKey.export({type:'pkcs8',format:'pem'});
writeFileSync(dir+'/signing-public.pem',publicKey);
const sign=payload=>({...payload,signature:signPayload(canonicalJson(payload),privateKey)});
const token=()=>randomBytes(32).toString('base64url');
const devices=new Map(),proofs=new Map(),tickets=new Map(),statsTokens=new Map();
let sequence=0;
const respond=(res,status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
const lookup=b=>devices.get(JSON.stringify([b.license_key,b.hwid,b.app_name]));
function issue(d){const proof=token();if(d.proof)proofs.delete(d.proof);d.proof=proof;proofs.set(proof,d);return proof;}
function denial(b,code){return sign({valid:false,code,nonce:b.nonce,request_binding:createHash('sha256').update(canonicalJson({license_key:b.license_key,hwid:b.hwid,app_name:b.app_name})).digest('hex'),server_time:Date.now()});}
function authorized(b){return typeof b.license_key==='string'&&b.license_key.startsWith('FIXTURE-')&&typeof b.hwid==='string'&&b.app_name==='fixture';}
const server=https.createServer({key:readFileSync(dir+'/server.key'),cert:readFileSync(dir+'/server.crt')},async(req,res)=>{
 try{
  const chunks=[];let length=0;for await(const c of req){length+=c.length;if(length>65536){respond(res,413,{});return;}chunks.push(c);}
  const b=JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
  const path=req.url;
  if(req.method!=='POST'){respond(res,405,{});return;}
  if(path==='/api/v1/license/validate'){
   if(!authorized(b)||b.license_key==='FIXTURE-REJECT'||typeof b.nonce!=='string'||!b.app_version){respond(res,403,{code:'AUTH_REJECTED'});return;}
   const id=JSON.stringify([b.license_key,b.hwid,b.app_name]);
   let d=devices.get(id);if(!d){d={id:'device-'+(++sequence),key:b.license_key,hwid:b.hwid,active:true,licenseId:'license-'+b.license_key,version:1};devices.set(id,d);} d.active=true;
   const payload={valid:true,status:'active',license_key:b.license_key,hwid:b.hwid,request_app:b.app_name,app_id:'app-fixture',app_slug:'fixture',nonce:b.nonce,server_time:Date.now(),expires_at:Date.now()+3600000,tier:'Fixture'};
   if(b.logout_proof_version===2)payload.device_logout_proof=issue(d);
   if(b.stats_capability_version===1){payload.stats_capability=token();statsTokens.set(payload.stats_capability,d);}
   respond(res,200,{...sign(payload),public_key:publicKey});return;
  }
  if(path==='/api/v1/license/ping'){
   if(!authorized(b)){respond(res,403,{});return;}
   const d=lookup(b);
   if(b.license_key==='FIXTURE-UNSIGNED'){respond(res,403,{valid:false,code:'DEVICE_UNBOUND'});return;}
   if(b.license_key==='FIXTURE-DENY'||!d?.active){respond(res,403,denial(b,'DEVICE_UNBOUND'));return;}
   if(b.license_key==='FIXTURE-TIMEOUT'&&!d.delayed){d.delayed=true;await new Promise(resolve=>setTimeout(resolve,4200));}
   respond(res,200,sign({valid:true,status:'active',nonce:b.nonce,server_time:Date.now(),device_logout_proof:issue(d)}));return;
  }
  if(path==='/api/v2/license/logout'){
   const t=req.headers.authorization?.replace(/^Bearer /,'');const d=proofs.get(t);
   if(!d?.active){respond(res,403,{code:'INVALID_LOGOUT_PROOF'});return;}
   if(d.key==='FIXTURE-OLD-FAIL'){respond(res,503,{code:'SERVICE_UNAVAILABLE'});return;}
   proofs.delete(t);d.active=false;respond(res,200,{success:true});return;
  }
  if(path==='/api/v1/device/stats'){
   const t=req.headers.authorization?.replace(/^Bearer /,'');const d=statsTokens.get(t);
   if(!d?.active||typeof b.stats!=='object'){respond(res,403,{});return;}
   statsTokens.delete(t);respond(res,202,{success:true});return;
  }
  if(path==='/api/v1/realtime/ticket'){
   const d=lookup(b);if(!authorized(b)||!d?.active||req.headers.origin){respond(res,403,{code:'REALTIME_BROWSER_ORIGIN_DENIED'});return;}
   const t=token();tickets.set(t,{d,expiry:Date.now()+30000});respond(res,200,{ticket:t,expires_in_seconds:30});return;
  }
  respond(res,404,{});
 }catch{respond(res,400,{code:'INVALID_REQUEST'});}
});
const ws=new WebSocketServer({noServer:true,maxPayload:65536});
server.on('upgrade',(req,socket,head)=>{
 const bearer=req.headers.authorization?.replace(/^Bearer /,'');const grant=tickets.get(bearer);tickets.delete(bearer);
 if(req.url!=='/api/realtime'||!grant||grant.expiry<Date.now()||!grant.d.active||req.headers.origin){socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;}
 ws.handleUpgrade(req,socket,head,client=>ws.emit('connection',client,grant.d));
});
ws.on('connection',(socket,d)=>{
 socket.send(JSON.stringify({type:'connected'}));
 socket.once('message',raw=>{
  if(JSON.parse(raw.toString()).type!=='license.hello'){socket.close(1008);return;}
  const snapshot=sign({type:'license.snapshot',version:d.version,app_id:'app-fixture',license_id:d.licenseId,device_id:d.id,valid:true,server_time:Date.now(),keep_login_on_network_error:false});
  if(d.key==='FIXTURE-WSS-BAD')snapshot.version+=1;
  socket.send(JSON.stringify(snapshot));
  if(d.key==='FIXTURE-WSS'){
   setTimeout(()=>{if(socket.readyState===1){d.version++;const t=Date.now();socket.send(JSON.stringify(sign({type:'license.state_changed',event_id:String(d.version),version:d.version,event_type:'license.changed',app_id:'app-fixture',license_id:d.licenseId,device_id:d.id,issued_at:t,expires_at:t+30000})));}},1000);
   setTimeout(()=>{if(socket.readyState===1)socket.close(1000);},2400);
  }
 });
 socket.on('error',()=>{});
});
server.listen(0,'127.0.0.1',()=>writeFileSync(dir+'/url.txt','https://localhost:'+server.address().port));
