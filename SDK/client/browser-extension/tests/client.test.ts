import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {initSync,Bridge} from "../dist/wasm/licenx_wasm.js";
import {Client} from "../dist/index.js";
initSync({module:readFileSync(new URL("../dist/wasm/licenx_wasm_bg.wasm",import.meta.url))});
const config={server_url:process.env.LICENX_MOCK_URL!,public_key_pem:readFileSync(process.env.LICENX_MOCK_KEY!,"utf8"),app_name:"fixture",app_version:"1.0.0",ping_interval_seconds:60,request_timeout_seconds:3,useWebSocket:false};
function api(){
 const area=()=>{const data=new Map();return {data,async get(k:string){return Object.fromEntries(data.has(k)?[[k,data.get(k)]]:[]);},async set(v:Record<string,unknown>){for(const [k,x] of Object.entries(v))data.set(k,structuredClone(x));},async remove(k:string){data.delete(k);},async setAccessLevel(){}};};
 const listener={addListener(){}};
 return {storage:{local:area(),session:area()},permissions:{granted:true,async contains(){return this.granted;},onRemoved:listener},runtime:{id:"fixture",getURL:(p:string)=>"chrome-extension://fixture/"+p,onMessage:listener,onStartup:listener,onInstalled:listener},alarms:{create(){},onAlarm:listener}};
}

test("WASM executes actual Node signed RSA/Ed25519 browser vectors",()=>{
 const v=JSON.parse(readFileSync(process.env.LICENX_VECTORS!,"utf8"));let count=0;
 for(const a of v.algorithms){
  const b=new Bridge(JSON.stringify({...config,public_key_pem:a.public_key}),v.browser_hwid);
  const p=a.packets.browser_login;
  const bytes=(payload:object,signature:string)=>new TextEncoder().encode(JSON.stringify({...payload,signature}));
  assert.throws(()=>b.stage_login(v.request.license_key,v.request.nonce,bytes(a.packets.browser_wrong_hwid.payload,a.packets.browser_wrong_hwid.signature)));
  assert.throws(()=>b.stage_login(v.request.license_key,"wrong-nonce-123456789",bytes(p.payload,p.signature)));
  assert.throws(()=>b.stage_login(v.request.license_key,v.request.nonce,bytes({...p.payload,tier:"tamper"},p.signature)));
  b.stage_login(v.request.license_key,v.request.nonce,bytes({...p.payload,public_key:"ignored"},p.signature));
  b.commit_login(0);assert.equal(JSON.parse(b.status(1)).authorized,true);
  assert.equal(JSON.parse(b.status(1_300_000)).authorized,false);
  b.clear();assert.equal(JSON.parse(b.status(2)).authorized,false);b.free();count++;
 }
 console.log("WASM_BROWSER_SIGNING_ALGORITHMS_PASS="+count);
});
test("real HTTPS login, heartbeat, explicit stats, v2 logout",async()=>{
 const a=api();const c=await Client.create(config,{},a);
 assert.equal(await c.isAuthenticated(),false);await c.login("FIXTURE-BROWSER");assert(await c.isAuthenticated());
 await c.ping();await c.reportStats({count:3,enabled:true});await assert.rejects(c.reportStats({license_key:"forbidden"}),/INVALID_STATS/);
 assert.equal(await c.logout(),"Released");assert.equal(await c.hasLoginSession(),false);
 assert.equal(a.storage.session.data.size,0);assert.equal(a.storage.local.data.size,1);
});
test("browser WSS and untrusted origins rejected",async()=>{
 await assert.rejects(Client.create({...config,useWebSocket:true},{},api()),/UNSUPPORTED_TRANSPORT/);
 await assert.rejects(Client.create({...config,server_url:"http://localhost"},{},api()),/CONFIG_INVALID/);
});
