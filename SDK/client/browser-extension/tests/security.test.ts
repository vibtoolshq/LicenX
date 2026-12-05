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

import {parseMessage} from "../dist/messaging.js";
test("message sender/action allowlist, no generic request proxy",()=>{
 const id="fixture",url="chrome-extension://fixture/popup.html";assert.deepEqual(parseMessage({action:"status"},{id,url},id,url),{action:"status"});
 for(const [raw,sender] of [[{action:"status"},{id,url:"https://evil.invalid"}],[{action:"status"},{id:"other",url}],[{action:"fetch",url:"https://evil.invalid"},{id,url}],[{action:"login",key:"key",url:"evil"},{id,url}],[{action:"reportStats",stats:{nested:{}}},{id,url}]]){
  assert.throws(()=>parseMessage(raw,sender,id,url),/MESSAGE_DENIED/);
 }
});
test("permission loss fails closed; fresh proof required",async()=>{
 const a=api();const c=await Client.create(config,{},a);await c.login("FIXTURE-BROWSER-PERMISSION");
 a.permissions.granted=false;c.invalidatePermission();assert.equal(await c.isAuthenticated(),false);await assert.rejects(c.ping(),/PERMISSION_DENIED/);
 a.permissions.granted=true;await c.ping();assert(await c.isAuthenticated());assert.equal(await c.logout(),"Released");
});
test("actual Fetch failure and unsigned denial never grant",async()=>{
 const c=await Client.create(config,{},api());await c.login("FIXTURE-UNSIGNED");
 await assert.rejects(c.ping(),/DENIAL_UNVERIFIED/);assert.equal(await c.isAuthenticated(),false);
 const wrong=await Client.create({...config,server_url:config.server_url.replace("localhost","127.0.0.1")},{},api());
 await assert.rejects(wrong.login("FIXTURE-WRONG-HOST"),/TLS_OR_TRANSPORT_UNVERIFIED/);assert.equal(await wrong.isAuthenticated(),false);
});
test("corrupt identity and storage write failure deny binding",async()=>{
 const a=api();a.storage.local.set=async()=>{throw Error("synthetic quota failure");};await assert.rejects(Client.create(config,{},a),/STORAGE_UNAVAILABLE/);
 const b=api();const c=await Client.create(config,{retainSession:true},b);b.storage.session.set=async()=>{throw Error("synthetic quota failure");};
 await assert.rejects(c.login("FIXTURE-UNWRITTEN"),/STORAGE_UNAVAILABLE/);assert.equal(await c.isAuthenticated(),false);
});
