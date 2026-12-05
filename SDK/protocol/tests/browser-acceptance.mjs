// Actual installed MV3 package qualification against disposable existing backend.
import assert from "node:assert/strict";
import {createServer} from "node:https";
import {randomBytes} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync,rmSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {spawn,execFileSync} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
if(process.env.GITHUB_ACTIONS!=="true"||process.env.P03_CI!=="1"||process.env.COMPOSE_PROJECT_NAME!=="licenx_p03_"+process.env.GITHUB_RUN_ID)throw Error("DISPOSABLE_CI_ONLY");
const dir=resolve(process.env.P03_FIXTURE),out=resolve(process.env.P03_OUT);
const origin=process.env.P03_ORIGIN;
assert(/^https:\/\/localhost:[1-9][0-9]{3,4}$/.test(origin));
const config={...JSON.parse(readFileSync(join(dir,"config.json"),"utf8")),useWebSocket:false};
const pkg=resolve("SDK/client/browser-extension");
const run=(cmd,args,cwd=process.cwd(),input)=>execFileSync(cmd,args,{cwd,input,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:120000});
function sql(q){return run("docker",["compose","exec","-T","postgres","sh","-ec",'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atq -v ON_ERROR_STOP=1'],process.cwd(),q).trim();}
const results=[];
async function qualify(browser){
 const token=randomBytes(24).toString("hex");
 let pending,seq=0,ready=false;
 const server=createServer({key:readFileSync(join(dir,"relay.key")),cert:readFileSync(join(dir,"relay.crt"))},async(req,res)=>{
  const respond=(status,value)=>{res.writeHead(status,{"content-type":"application/json","cache-control":"no-store"});res.end(JSON.stringify(value));};
  try{
   if(req.method!=="POST"){respond(405,null);return;}
   let body="";for await(const chunk of req){body+=chunk.toString();if(body.length>65536){respond(413,null);return;}}
   const q=JSON.parse(body);if(q.token!==token){respond(403,null);return;}
   if(req.url==="/next"){
    if(q.path!=="/popup.html"){respond(403,null);return;}
    ready=true;
    if(pending&&!pending.sent){pending.sent=true;respond(200,{id:pending.id,command:pending.command});}
    else respond(200,null);
   }else if(req.url==="/reply"&&pending&&q.id===pending.id){
    const p=pending;pending=undefined;respond(200,true);p.done(q.result);
   }else respond(400,null);
  }catch{respond(400,null);}
 });
 await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
 const relay="https://localhost:"+server.address().port;
 const fixture=join(dir,"actual-"+browser),profile=join(dir,"profile-"+browser);
 mkdirSync(fixture);mkdirSync(profile);
 const zip=join(out,browser==="Chromium"?"licenx-chrome.zip":"licenx-firefox.zip");
 run("unzip",["-q",zip,"-d",fixture]);
 const m=JSON.parse(readFileSync(join(fixture,"manifest.json"),"utf8"));
 assert.deepEqual(m.host_permissions,["https://license.example.invalid/*"]);
 m.host_permissions=["https://localhost/*"];writeFileSync(join(fixture,"manifest.json"),JSON.stringify(m));
 let bg=readFileSync(join(fixture,"background.js"),"utf8");
 const changed=bg.replace(/const config = .*;\n/,"const config = "+JSON.stringify(config)+";\n").replace("retainSession:false","retainSession:true");
 assert.notEqual(changed,bg);
 writeFileSync(join(fixture,"background.js"),changed+"\nconst qa=globalThis.browser??globalThis.chrome;\nqa.runtime.onInstalled.addListener(()=>{void qa.tabs.create({url:qa.runtime.getURL('popup.html')});});\n");
 const html=readFileSync(join(fixture,"popup.html"),"utf8");
 writeFileSync(join(fixture,"popup.html"),html.replace("</body>",'<script type="module" src="p03-test.js"></script></body>'));
 const source="const relay="+JSON.stringify(relay)+",token="+JSON.stringify(token)+";\n"+
 'const api=globalThis.browser??globalThis.chrome;\n'+
 'async function tx(path,body){const r=await fetch(relay+path,{method:"POST",headers:{"content-type":"application/json"},credentials:"omit",redirect:"error",body:JSON.stringify({token,...body})});if(!r.ok)throw Error("TEST_RELAY");return r.json();}\n'+
 'async function loop(){try{const item=await tx("/next",{path:location.pathname});if(item){let result;try{if(item.command.action==="storage"){const l=await api.storage.local.get(null);const s=await api.storage.session.get(null);const entries=Object.entries(l);result={identity:entries.find(([k])=>k.startsWith("licenx.identity."))?.[1],durableOnlyIdentity:entries.every(([k,v])=>k.startsWith("licenx.identity.")&&typeof v==="string"&&/^HWID-WB-[0-9a-f]{32}$/.test(v)),sessionRecords:Object.keys(s).filter(k=>k.startsWith("licenx.recovery.")).length};}else result=await api.runtime.sendMessage(item.command);}catch(e){result={ok:false,code:"EXTENSION_TEST_ERROR"};}await tx("/reply",{id:item.id,result});}}catch{}setTimeout(loop,150);}\nvoid loop();\n';
 writeFileSync(join(fixture,"p03-test.js"),source);
 let context,driver,sid="",endpoint;
 const command=q=>new Promise((resolve,reject)=>{
  if(pending){reject(Error("CONCURRENT_COMMAND"));return;}
  const id=++seq;const timer=setTimeout(()=>{if(pending?.id===id)pending=undefined;reject(Error("EXTENSION_RESPONSE_TIMEOUT"));},20000);
  pending={id,command:q,sent:false,done:v=>{clearTimeout(timer);resolve(v);}};
 });
 const message=async(action,extra={})=>{const r=await command({action,...extra});assert(r?.ok,action+" "+String(r?.code??"NO_REPLY"));return r;};
 let version;
 async function webdriver(method,path,body){
  const r=await fetch(endpoint+path,{method,headers:{"content-type":"application/json"},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
  const d=await r.json();if(!r.ok||d.value?.error)throw Error("WEBDRIVER_"+(d.value?.error??r.status));return d.value;
 }
 try{
  if(browser==="Chromium"){
   const {chromium}=await import(pathToFileURL(join(pkg,"node_modules/playwright/index.mjs")).href);
   context=await chromium.launchPersistentContext(profile,{channel:"chromium",headless:true,args:["--disable-extensions-except="+fixture,"--load-extension="+fixture]});
   const w=context.serviceWorkers()[0]??await context.waitForEvent("serviceworker",{timeout:20000});
   let page;for(let i=0;i<100;i++){page=context.pages().find(p=>p.url().endsWith("/popup.html"));if(page)break;await sleep(100);}
   if(!page){page=await context.newPage();await page.goto(w.url().split("/").slice(0,3).join("/")+"/popup.html");}
   version="Chromium "+(context.browser()?.version()??await page.evaluate(()=>navigator.userAgent));
  }else{
   run("certutil",["-N","--empty-password","-d","sql:"+profile]);
   for(const [name,cert] of [["Backend CA","ca.crt"],["Relay CA","relay-ca.crt"]])run("certutil",["-A","-d","sql:"+profile,"-n",name,"-t","C,,","-i",join(dir,cert)]);
   const archive=join(dir,"actual-firefox.zip");run("zip",["-q","-r",archive,"."],fixture);
   endpoint="http://127.0.0.1:4444";driver=spawn("geckodriver",["--host","127.0.0.1","--port","4444","--log","error"],{stdio:"ignore"});
   for(let i=0;i<100;i++){try{await webdriver("GET","/status");break;}catch{if(i===99)throw Error("GECKODRIVER_UNAVAILABLE");await sleep(100);}}
   const s=await webdriver("POST","/session",{capabilities:{alwaysMatch:{browserName:"firefox",acceptInsecureCerts:false,"moz:firefoxOptions":{args:["-headless","-profile",profile],prefs:{"security.enterprise_roots.enabled":false}}}}});
   sid=s.sessionId;version="Firefox "+s.capabilities.browserVersion;
   assert.equal(await webdriver("POST","/session/"+sid+"/moz/addon/install",{path:archive,temporary:true}),"licenx-example@vibtools.invalid");
  }
  for(let i=0;i<200&&!ready;i++)await sleep(100);assert(ready,"INSTALLED_EXTENSION_NOT_READY");
  const n="BROWSER-"+browser.toUpperCase(),key="P03-SYNTHETIC-"+n;
  assert.equal((await message("status")).status.authorized,false);
  assert.equal((await message("login",{key})).status.authorized,true);
  assert.equal((await message("ping")).status.authorized,true);
  const storage=await command({action:"storage"});assert(storage.durableOnlyIdentity&&storage.sessionRecords===1);assert(/^HWID-WB-[0-9a-f]{32}$/.test(storage.identity));
  const second=await fetch(origin+"/api/v1/license/validate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({license_key:key,hwid:"P03-SECOND-"+browser,app_name:config.app_name,app_version:"1.0.0",nonce:randomBytes(32).toString("hex")})});
  assert.equal(second.status,403);assert.equal((await second.json()).code,"DEVICE_LIMIT_REACHED");
  assert.equal((await message("reportStats",{stats:{jobs:3}})).status.authorized,true);
  const released=await message("logout");assert.equal(released.outcome,"Released");assert.equal(released.status.authorized,false);
  assert.equal(sql("SELECT count(*) FROM devices WHERE license_id='p03-"+n+"' AND status='active';"),"0");
  const storage2=await command({action:"storage"});assert.equal(storage2.identity,storage.identity);assert.equal(storage2.sessionRecords,0);
  const deny=n+"-DENY";assert.equal((await message("login",{key:"P03-SYNTHETIC-"+deny})).status.authorized,true);
  sql("UPDATE licenses SET status='revoked' WHERE id='p03-"+deny+"';");
  const denied=await command({action:"ping"});assert(!denied.ok);assert.equal(denied.code,"LICENSE_TERMINATED");
  assert.equal((await message("status")).status.authorized,false);
  const bad=await command({action:"fetch",url:"https://p03.invalid"});assert.equal(bad.code,"MESSAGE_DENIED");
  const checks=["installed ZIP","signed login","signed ping","device limit","stats","proof logout","slot release","stable identity","volatile storage","signed denial","message allowlist"];
  results.push({browser,version,checks,result:"PASS"});console.log("G10_G11_BROWSER_PASS="+JSON.stringify({browser,version,checks}));
 }finally{
  if(context)await context.close();
  if(sid)try{await webdriver("DELETE","/session/"+sid);}catch{}
  driver?.kill();await new Promise(ok=>{server.close(()=>ok());server.closeAllConnections();});
 }
}
for(const b of ["Chromium","Firefox"]){try{await qualify(b);}catch(e){results.push({browser:b,result:"FAIL",reason:String(e?.message??e).slice(0,180)});console.log("G10_G11_BROWSER_FAIL "+b+" "+String(e?.message??e).slice(0,180));}}
writeFileSync(join(out,"g10-g11-browser.json"),JSON.stringify(results,null,2)+"\n");
if(results.some(r=>r.result==="FAIL"))process.exitCode=1;
