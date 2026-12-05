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

test("opt-in restart uses fresh signed proof and stable installation ID",async()=>{
 const a=api();const c=await Client.create(config,{retainSession:true},a);await c.login("FIXTURE-BROWSER-RECOVER");
 assert(!JSON.stringify([...a.storage.local.data]).includes("FIXTURE-BROWSER-RECOVER"));
 const record=JSON.stringify([...a.storage.session.data]);assert(record.includes("FIXTURE-BROWSER-RECOVER"));assert(!record.includes("proof")&&!record.includes("authorized"));
 const restarted=await Client.create(config,{retainSession:true},a);assert.equal(restarted.deviceIdentity,c.deviceIdentity);
 await restarted.recover();assert(await restarted.isAuthenticated());assert.equal(await restarted.logout(),"Released");assert.equal(a.storage.session.data.size,0);
});
test("no opt-in key persistence, identity per app and install",async()=>{
 const a=api();const c=await Client.create(config,{},a);await c.login("FIXTURE-BROWSER-OPT-OUT");assert.equal(a.storage.session.data.size,0);
 const restarted=await Client.create(config,{},a);assert.equal(restarted.deviceIdentity,c.deviceIdentity);
 await restarted.recover();assert.equal(await restarted.isAuthenticated(),false);
 assert.notEqual((await Client.create({...config,app_name:"other"},{},a)).deviceIdentity,c.deviceIdentity);
 assert.notEqual((await Client.create(config,{},api())).deviceIdentity,c.deviceIdentity);assert.equal(await c.logout(),"Released");
});
test("candidate rejection, same key and failed release preserve old UI",async()=>{
 const c=await Client.create(config,{retainSession:true},api());await c.login("FIXTURE-OLD-FAIL");
 await assert.rejects(c.login("FIXTURE-REJECT"),/AUTH_REJECTED/);assert(await c.isAuthenticated());await c.login("fixture-old-fail");
 await assert.rejects(c.login("FIXTURE-CANDIDATE"),/PREVIOUS_SESSION_LOGOUT_FAILED/);assert(await c.hasLoginSession());
 assert.equal(await c.logout(),"RemoteUnconfirmed");assert.equal(await c.isAuthenticated(),false);assert.equal((await c.status()).pendingRelease,true);
});
test("verified terminal denial not restored by saved key",async()=>{
 const a=api();const c=await Client.create(config,{retainSession:true},a);await c.login("FIXTURE-DENY");
 await assert.rejects(c.ping(),/LICENSE_TERMINATED/);assert.equal(await c.isAuthenticated(),false);assert.equal(a.storage.session.data.size,0);
});
