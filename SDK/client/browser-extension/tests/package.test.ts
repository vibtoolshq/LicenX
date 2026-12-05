import test from "node:test";
import assert from "node:assert/strict";
import {chromium} from "playwright";
import {mkdtempSync,readFileSync,writeFileSync,cpSync,rmSync,readdirSync,statSync,mkdirSync} from "node:fs";
import {spawn,execFileSync} from "node:child_process";
import {join,resolve,dirname} from "node:path";
import {tmpdir} from "node:os";
import {createServer} from "node:https";
import {createHash,randomBytes} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
const config={server_url:process.env.LICENX_MOCK_URL!,public_key_pem:readFileSync(process.env.LICENX_MOCK_KEY!,"utf8"),app_name:"fixture",app_version:"1.0.0",ping_interval_seconds:60,request_timeout_seconds:3,useWebSocket:false};
const ca=process.env.LICENX_MOCK_CA!,temp=mkdtempSync(join(tmpdir(),"licenx-browser-"));
const run=(cmd:string,args:string[],cwd?:string)=>execFileSync(cmd,args,{cwd,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
const uuid="c409c16e-b38d-4ce2-835a-40923e196f8a",addonId="licenx-example@vibtools.invalid";
const caPath=join(temp,"untrusted.crt"),keyPath=join(temp,"untrusted.key");
run("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=localhost","-addext","subjectAltName=DNS:localhost","-keyout",keyPath,"-out",caPath]);
const untrusted=createServer({key:readFileSync(keyPath),cert:readFileSync(caPath)},(_req,res)=>{res.writeHead(200);res.end("{}");});
await new Promise<void>(ok=>untrusted.listen(0,"127.0.0.1",ok));
const untrustedUrl="https://localhost:"+(untrusted.address() as {port:number}).port;
function walk(dir:string):string[]{return readdirSync(dir).flatMap(n=>{const p=join(dir,n);return statSync(p).isDirectory()?walk(p):[p];});}
test("package manifest, local WASM, artifact inventory and checksums",()=>{
 const pkg=resolve("pkg"),files=readdirSync(pkg).filter(n=>n.endsWith(".zip")||n.endsWith(".tgz"));
 assert.equal(files.length,3);
 const sums=readFileSync(join(pkg,"SHA256SUMS"),"utf8");
 for(const name of files){
  assert(sums.includes(createHash("sha256").update(readFileSync(join(pkg,name))).digest("hex")+"  "+name));
  const inventory=name.endsWith(".zip")?run("unzip",["-Z1",join(pkg,name)]):run("tar",["-tzf",join(pkg,name)]);
  assert(inventory.includes("licenx_wasm_bg.wasm"));assert(!/node_modules\/|target\/|notes\/|\.key$|qualification\.js|__pycache__/m.test(inventory));
 }
 for(const browser of ["chrome","firefox"]){
  const dir=join(pkg,browser),m=JSON.parse(readFileSync(join(dir,"manifest.json"),"utf8"));
  assert.equal(m.manifest_version,3);assert.deepEqual(m.permissions,["storage","alarms"]);
  assert.deepEqual(m.host_permissions,["https://license.example.invalid/*"]);
  assert(!m.content_scripts&&!m.externally_connectable&&!m.web_accessible_resources);
  assert.equal(m.content_security_policy.extension_pages,"script-src 'self' 'wasm-unsafe-eval'; object-src 'none';");
  for(const p of walk(dir).filter(x=>x.endsWith(".js"))){
   assert(!/\beval\s*\(|\bnew\s+Function\s*\(|import\s*\(\s*["']https?:/.test(readFileSync(p,"utf8")),"remote/dynamic code: "+p.split("/").at(-1));
  }
 }
 const info=JSON.parse(readFileSync("dist/build-info.json","utf8"));assert(info.rawBytes>0&&info.gzipBytes>0);console.log("PACKAGED_WASM="+JSON.stringify(info));
});
function fixture(browser:string,relay?:{url:string;token:string}){
 const dir=join(temp,browser);cpSync(resolve("pkg",browser),dir,{recursive:true});
 const m=JSON.parse(readFileSync(join(dir,"manifest.json"),"utf8"));
 // Test-only loopback hosts. Shipped manifest has only one placeholder host.
 m.host_permissions=["https://localhost/*","https://127.0.0.1/*"];
 writeFileSync(join(dir,"manifest.json"),JSON.stringify(m));
 const original=readFileSync(join(dir,"background.js"),"utf8");
 const qualified=original.replace(/const config = .*;\n/,"const config = "+JSON.stringify(config)+";\n").replace("retainSession:false","retainSession:true");
 assert.notEqual(original,qualified);
 writeFileSync(join(dir,"background.js"),qualified+"\n"+
  'const qa=globalThis.browser??globalThis.chrome;\nvoid qa.storage.session.set({"qualification.boot":crypto.randomUUID()});\nqa.alarms.onAlarm.addListener(a=>{if(a.name==="licenx.signed-heartbeat")void qa.storage.session.set({"qualification.alarm":Date.now()});});\n'+
  (browser==="firefox"?'qa.runtime.onInstalled.addListener(()=>{void qa.tabs.create({url:qa.runtime.getURL("popup.html")});});\n':''));
 const html=readFileSync(join(dir,"popup.html"),"utf8");
 const probe='<div id="qualification"></div><script type="module" src="qualification.js"></script>';
 writeFileSync(join(dir,"popup.html"),html.replace("</body>",probe+"</body>"));
 writeFileSync(join(dir,"probe.html"),'<!doctype html><html><body>'+probe+'</body></html>');
 // The local test script runs inside the actual extension CSP. No licensing
 // code is injected through DevTools; the test driver communicates via DOM.
 let source='import {Client} from "./dist/index.js";\nconst config='+JSON.stringify(config)+';\nconst untrusted='+JSON.stringify(untrustedUrl)+';\n'+
 'const api=globalThis.browser??globalThis.chrome;const e=document.getElementById("qualification");\n'+
 // Evaluate CSP at ordinary page load before any DevTools command or test event.
 'let cspBlocked=false;try{new Function("return true")();}catch{cspBlocked=true;}\n'+
 'e.dataset.ready="yes";e.addEventListener("qualify",async()=>{try{const q=JSON.parse(e.dataset.input);let v;\n'+
 'if(q.op==="message")v=await api.runtime.sendMessage(q.message);\n'+
 'else if(q.op==="identity"){const all=await api.storage.local.get(null);v=Object.entries(all).filter(([k])=>k.startsWith("licenx.identity."));}\n'+
 'else if(q.op==="storage"){const l=await api.storage.local.get(null);const s=await api.storage.session.get(null);const records=Object.entries(s).filter(([k])=>k.startsWith("licenx.recovery."));v={durableOnlyIdentity:Object.keys(l).every(k=>k.startsWith("licenx.identity."))&&Object.values(l).every(x=>typeof x==="string"&&/^HWID-WB-[0-9a-f]{32}$/.test(x)),sessionOnlyKeys:records.every(([,r])=>Object.keys(r).sort().join(",")==="active,pending"),count:records.length};}\n'+
 'else if(q.op==="boot")v=(await api.storage.session.get("qualification.boot"))["qualification.boot"];\n'+
 'else if(q.op==="alarm"){await api.storage.session.remove("qualification.alarm");await api.alarms.create("licenx.signed-heartbeat",{delayInMinutes:0.5});v=true;}\n'+
 'else if(q.op==="alarmSeen")v=Boolean((await api.storage.session.get("qualification.alarm"))["qualification.alarm"]);\n'+
 'else if(q.op==="csp")v=cspBlocked;\n'+
 'else if(q.op==="missingPermission"){try{await Client.create({...config,server_url:"https://denied.invalid"});v="unexpected";}catch(x){v=x.message;}}\n'+
 'else if(q.op==="wrongHost"||q.op==="untrusted"){const c=await Client.create({...config,server_url:q.op==="wrongHost"?config.server_url.replace("localhost","127.0.0.1"):untrusted});try{await c.login("FIXTURE-TLS-NEGATIVE");v="unexpected";}catch(x){v=x.message;}if(await c.isAuthenticated())throw Error("TLS_NEGATIVE_AUTHORIZED");}\n'+
 'else if(q.op==="corrupt"){const name="corrupt-identity";const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([new URL(config.server_url).origin,name])));const k="licenx.identity."+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");await api.storage.local.set({[k]:"corrupt"});try{await Client.create({...config,app_name:name});v="unexpected";}catch(x){v=x.message;}finally{await api.storage.local.remove(k);}}\n'+
 'else throw Error("unknown test");e.dataset.output=JSON.stringify({value:v});}catch(x){e.dataset.output=JSON.stringify({error:typeof x==="string"?x:x.message});}});';
 if(relay){
  // The driver installs the extension normally. Firefox rejects WebDriver
  // execution in privileged extension pages, so local test-only code drives
  // the exact same assertions through an authenticated loopback HTTPS relay.
  // This script and the relay are never included in SDK packages.
  source+="\nconst relay="+JSON.stringify(relay)+";\n"+
   'async function transmit(path,body){const res=await fetch(relay.url+path,{method:"POST",headers:{"Content-Type":"application/json"},credentials:"omit",redirect:"error",body:JSON.stringify({token:relay.token,...body})});if(!res.ok)throw Error("RELAY_HTTP");return res.json();}\n'+
   'async function relayLoop(){try{const item=await transmit("/next",{origin:location.origin,path:location.pathname});if(item){let out;if(item.q.op==="navigate"){if(!["/popup.html","/probe.html"].includes(item.q.path))throw Error("BAD_TEST_PATH");out={value:true};}else{delete e.dataset.output;e.dataset.input=JSON.stringify(item.q);e.dispatchEvent(new Event("qualify"));const deadline=Date.now()+15000;while(e.dataset.output===undefined){if(Date.now()>deadline)throw Error("DOM_TEST_TIMEOUT");await new Promise(r=>setTimeout(r,25));}out=JSON.parse(e.dataset.output);}await transmit("/reply",{id:item.id,out});if(item.q.op==="navigate"){location.assign(item.q.path);return;}}}catch{}setTimeout(relayLoop,100);}\nvoid relayLoop();';
 }
 writeFileSync(join(dir,"qualification.js"),source);return dir;
}
const script=(q:unknown,done:(v:unknown)=>void)=>{
 const start=Date.now();const e=document.getElementById("qualification")!;
 const poll=()=>{if(e.dataset.output!==undefined)done(JSON.parse(e.dataset.output));else if(Date.now()-start>15000)done({error:"DOM_TEST_TIMEOUT"});else setTimeout(poll,25);};
 delete e.dataset.output;e.dataset.input=JSON.stringify(q);e.dispatchEvent(new Event("qualify"));poll();
};
type Page={command:(q:unknown)=>Promise<any>;navigate:(url:string)=>Promise<void>;suspend:()=>Promise<void>;close:()=>Promise<void>;version:string;origin:string};
async function qualification(p:Page){
 const cmd=async(q:unknown)=>{const r=await p.command(q);assert(!r.error,String(r.error));return r.value;};
 const message=(action:string,extra:object={})=>cmd({op:"message",message:{action,...extra}});
 const initial=await message("status");assert(initial.ok);assert.equal(initial.status.authorized,false);
 const login=await message("login",{key:"FIXTURE-EXTENSION"});assert(login.ok,JSON.stringify(login));assert.equal(login.status.authorized,true);
 assert((await message("ping")).ok);assert((await message("reportStats",{stats:{count:2}})).ok);
 const ids=await cmd({op:"identity"});assert.equal(ids.length,1);
 assert.deepEqual(await cmd({op:"storage"}),{durableOnlyIdentity:true,sessionOnlyKeys:true,count:1});
 assert.equal(await cmd({op:"csp"}),true);
 assert.equal(await cmd({op:"missingPermission"}),"PERMISSION_DENIED");
 assert.equal(await cmd({op:"wrongHost"}),"TLS_OR_TRANSPORT_UNVERIFIED");
 assert.equal(await cmd({op:"untrusted"}),"TLS_OR_TRANSPORT_UNVERIFIED");
 assert.equal(await cmd({op:"corrupt"}),"STORAGE_UNAVAILABLE");
 assert.equal((await message("fetch",{url:"https://denied.invalid"})).code,"MESSAGE_DENIED");
 await p.navigate(p.origin+"/probe.html");assert.equal((await message("status")).code,"MESSAGE_DENIED");
 await p.navigate(p.origin+"/popup.html");
 const boot=await cmd({op:"boot"});assert.equal(typeof boot,"string");
 await p.suspend();
 const restarted=await message("status");assert(restarted.ok,JSON.stringify(restarted));assert.equal(restarted.status.authorized,true);
 const next=await cmd({op:"boot"});assert.notEqual(next,boot,"actual background context must restart");
 const latest=await cmd({op:"identity"});assert.equal(new Map(latest).get(ids[0][0]),ids[0][1]);
 const release=await message("logout");assert.equal(release.outcome,"Released");assert.equal(release.status.authorized,false);
 assert.equal((await cmd({op:"storage"})).count,0);
 const denied=await message("login",{key:"FIXTURE-DENY"});assert(denied.ok);assert.equal(denied.status.authorized,true);
 await cmd({op:"alarm"});const deadline=Date.now()+90_000;
 while(!(await cmd({op:"alarmSeen"}))){if(Date.now()>deadline)throw Error("real alarm not delivered");await sleep(1000);}
 await sleep(1200);
 const state=await message("status");assert(state.ok);assert.equal(state.status.authorized,false);assert.equal(state.status.hasLoginSession,false);
 assert.equal((await cmd({op:"storage"})).count,0);
 console.log("INSTALLED_EXTENSION_PASS="+JSON.stringify({version:p.version,checks:["login","ping","stats","logout","stable-identity","session-storage","CSP","missing-host-permission","wrong-hostname","untrusted-CA","corrupt-identity","unknown-message","wrong-sender","background-restart","real-alarm-terminal-denial"]}));
}
async function chromePage():Promise<Page>{
 const dir=fixture("chrome"),profile=join(temp,"chromium-profile");
 const context=await chromium.launchPersistentContext(profile,{channel:"chromium",headless:true,args:["--disable-extensions-except="+dir,"--load-extension="+dir]});
 try{
  const worker=context.serviceWorkers()[0]??await context.waitForEvent("serviceworker",{timeout:20000});
  const base=worker.url().split("/").slice(0,3).join("/");
  const page=context.pages()[0]??await context.newPage();
  const navigate=async(url:string)=>{await page.goto(url);await page.locator('#qualification[data-ready="yes"]').waitFor({state:"attached",timeout:15000});};
  await navigate(base+"/popup.html");
  const version=context.browser()?.version()??(await page.evaluate(()=>navigator.userAgent));
  return {origin:base,version:"Chromium "+version,navigate,
   command:q=>page.evaluate(q=>new Promise(resolve=>{
     const e=document.getElementById("qualification")!;const start=Date.now();
     delete e.dataset.output;e.dataset.input=JSON.stringify(q);e.dispatchEvent(new Event("qualify"));
     const poll=()=>{if(e.dataset.output!==undefined)resolve(JSON.parse(e.dataset.output));else if(Date.now()-start>15000)resolve({error:"DOM_TEST_TIMEOUT"});else setTimeout(poll,25);};poll();
   }),q),
   suspend:async()=>{const session=await context.newCDPSession(page);await session.send("ServiceWorker.enable");await session.send("ServiceWorker.stopAllWorkers");await sleep(1500);await session.detach();},
   close:()=>context.close()};
 }catch(e){await context.close();throw e;}
}
async function firefoxPage():Promise<Page>{
 // The relay is test-only loopback TLS with the same disposable trusted CA.
 // It carries enumerated test commands/results, not executable remote code.
 const token=randomBytes(24).toString("hex");
 type Pending={id:number;q:unknown;sent:boolean;done:(v:unknown)=>void};
 let pending:Pending|undefined,seq=0,observedOrigin="",observedPath="";
 const collector=createServer({key:readFileSync(join(dirname(ca),"server.key")),cert:readFileSync(join(dirname(ca),"server.crt"))},async(req,res)=>{
  const reply=(status:number,body:unknown)=>{res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify(body));};
  try{
   if(req.method!=="POST"){reply(405,null);return;}
   let body="";for await(const chunk of req){body+=chunk.toString();if(body.length>65536){reply(413,null);return;}}
   const x=JSON.parse(body);if(x.token!==token){reply(403,null);return;}
   if(req.url==="/next"){
    if(typeof x.origin==="string"&&x.origin.startsWith("moz-extension://")&&["/popup.html","/probe.html"].includes(x.path)){
     observedOrigin=x.origin;observedPath=x.path;
    }
    if(pending&&!pending.sent){pending.sent=true;reply(200,{id:pending.id,q:pending.q});}
    else reply(200,null);
   }else if(req.url==="/reply"&&pending&&x.id===pending.id){
    const p=pending;pending=undefined;reply(200,true);p.done(x.out);
   }else reply(400,null);
  }catch{reply(400,null);}
 });
 await new Promise<void>(ok=>collector.listen(0,"127.0.0.1",ok));
 const relay={url:"https://localhost:"+(collector.address() as {port:number}).port,token};
 const dir=fixture("firefox",relay),profile=join(temp,"firefox-profile");mkdirSync(profile);
 run("certutil",["-N","--empty-password","-d","sql:"+profile]);run("certutil",["-A","-d","sql:"+profile,"-n","LicenX Disposable CA","-t","C,,","-i",ca]);
 const archive=join(temp,"firefox-test.zip");run("zip",["-q","-r",archive,"."],dir);
 const port=process.env.LICENX_GECKO_PORT??"4444",endpoint="http://127.0.0.1:"+port;
 const driver=spawn("geckodriver",["--host","127.0.0.1","--port",port,"--log","error"],{stdio:"ignore"});let sid="";
 async function request(method:string,path:string,body?:unknown){
  const response=await fetch(endpoint+path,{method,headers:{"Content-Type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  const result=await response.json();if(!response.ok||result.value?.error)throw Error("WebDriver "+(result.value?.error??response.status)+": "+String(result.value?.message??"").slice(0,400));return result.value;
 }
 const stopCollector=()=>new Promise<void>(ok=>{collector.close(()=>ok());collector.closeAllConnections();});
 const waitForPage=async(path:string)=>{
  for(let i=0;i<200;i++){if(observedOrigin&&observedPath===path)return;await sleep(100);}
  throw Error("Firefox installed extension relay did not reach "+path);
 };
 const command=(q:unknown)=>new Promise<any>((resolve,reject)=>{
  if(pending){reject(Error("concurrent test command"));return;}
  const id=++seq;const timer=setTimeout(()=>{if(pending?.id===id)pending=undefined;reject(Error("Firefox extension test reply timeout"));},20000);
  pending={id,q,sent:false,done:v=>{clearTimeout(timer);resolve(v);}};
 });
 try{
  for(let i=0;i<100;i++){try{await request("GET","/status");break;}catch{if(i===99)throw Error("geckodriver unavailable");await sleep(100);}}
  const s=await request("POST","/session",{capabilities:{alwaysMatch:{browserName:"firefox",acceptInsecureCerts:false,
   "moz:firefoxOptions":{args:["-headless","-profile",profile],prefs:{"extensions.webextensions.uuids":JSON.stringify({[addonId]:uuid}),"extensions.background.idle.timeout":5000,"security.enterprise_roots.enabled":false}}}}});
  sid=s.sessionId;const route=(p:string)=>"/session/"+sid+p;
  assert.equal(await request("POST",route("/moz/addon/install"),{path:archive,temporary:true}),addonId);
  await waitForPage("/popup.html");const base=observedOrigin;
  const navigate=async(url:string)=>{
    assert(url.startsWith(base+"/"));const path=url.slice(base.length);
    const response=await command({op:"navigate",path});assert.equal(response.value,true);
    await waitForPage(path);
  };
  return {origin:base,version:"Firefox "+s.capabilities.browserVersion,navigate,command,
   suspend:async()=>{await sleep(35_000);},close:async()=>{try{await request("DELETE",route(""));}finally{driver.kill();await stopCollector();}}};
 }catch(e){if(sid)try{await request("DELETE","/session/"+sid);}catch{}driver.kill();await stopCollector();throw e;}
}
test("actual Chromium MV3 installed extension",{timeout:240000},async()=>{const p=await chromePage();try{await qualification(p);}finally{await p.close();}});
test("actual Firefox MV3 installed extension",{timeout:240000},async()=>{const p=await firefoxPage();try{await qualification(p);}finally{await p.close();}});
test.after(async()=>{await new Promise<void>(ok=>untrusted.close(()=>ok()));rmSync(temp,{recursive:true,force:true});});
