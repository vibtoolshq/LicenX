// G10: actual existing Node/PostgreSQL/Caddy only. No mock or production endpoint.
import assert from "node:assert/strict";
import {spawnSync,spawn} from "node:child_process";
import {randomBytes,verify} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
if(process.env.GITHUB_ACTIONS!=="true"||process.env.P03_CI!=="1"||process.env.COMPOSE_PROJECT_NAME!=="licenx_p03_"+process.env.GITHUB_RUN_ID)throw Error("DISPOSABLE_CI_ONLY");
const dir=resolve(process.env.P03_FIXTURE),out=resolve(process.env.P03_OUT);
const origin=process.env.P03_ORIGIN;
assert(/^https:\/\/localhost:[1-9][0-9]{3,4}$/.test(origin));
assert.equal(process.env.NODE_EXTRA_CA_CERTS,join(dir,"ca.crt"));
const checks=[];
async function check(name,fn){try{await fn();checks.push({name,result:"PASS"});console.log("G10_PASS "+name);}catch(e){checks.push({name,result:"FAIL",reason:String(e?.message??e).slice(0,200)});console.log("G10_FAIL "+name+" "+String(e?.message??e).slice(0,180));}}
function run(cmd,args,input,env=process.env,cwd=process.cwd()){
 const p=spawnSync(cmd,args,{input,env,cwd,encoding:"utf8",timeout:240000,maxBuffer:32*1024*1024});
 if(p.status!==0)throw Error(cmd+" exited "+p.status+" "+String(p.stderr??"").split("\n").filter(l=>/error|Error|FAIL|AssertionError/i.test(l)).slice(-3).join(" ").slice(0,240));
 return p.stdout.trim();
}
function sql(query){return run("docker",["compose","exec","-T","postgres","sh","-ec",'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atq -v ON_ERROR_STOP=1'],query);}
const app="p03-app-a",other="p03-app-b";
const key=n=>"P03-SYNTHETIC-"+n;
const hw=n=>"P03-DEVICE-"+n;
const names=["PY","RUST","BROWSER-CHROMIUM","BROWSER-FIREFOX","RAW","LEASE","DENY","PY-DENY","RUST-DENY","BROWSER-CHROMIUM-DENY","BROWSER-FIREFOX-DENY","OTHER"];
async function post(path,body,headers={}){
 const r=await fetch(origin+path,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:"error"});
 return {status:r.status,data:await r.json()};
}
const nonce=()=>randomBytes(32).toString("base64url");
const canonical=o=>JSON.stringify(Object.fromEntries(Object.keys(o).sort().map(k=>[k,o[k]])));
const pub=()=>readFileSync(join(dir,"public.pem"),"utf8");
function signed(data,fields){const {signature,public_key,...all}=data;const payload=fields?Object.fromEntries(fields.map(k=>[k,all[k]])):all;assert(verify("RSA-SHA256",Buffer.from(canonical(payload)),pub(),Buffer.from(signature,"base64")),"SIGNATURE_INVALID");return payload;}
const validate=(k,h,a=app,extra={})=>post("/api/v1/license/validate",{license_key:k,hwid:h,app_name:a,app_version:"1.0.0",device_name:"বাংলা CI 😀",os_info:"disposable",nonce:nonce(),logout_proof_version:2,...extra});
const ping=(k,h,a=app)=>post("/api/v1/license/ping",{license_key:k,hwid:h,app_name:a,nonce:nonce(),logout_proof_version:2});
const release=proof=>post("/api/v2/license/logout",{},{"authorization":"Bearer "+proof});
const stamp=(n,h)=>Number(sql("SELECT last_ping_at FROM devices WHERE license_id='p03-"+n+"' AND hwid='"+h+"';"));
const count=n=>Number(sql("SELECT count(*) FROM devices WHERE license_id='p03-"+n+"' AND status='active';"));
function revoke(n){sql("UPDATE licenses SET status='revoked' WHERE id='p03-"+n+"';");}
async function seed(){
 const result=run("docker",["compose","exec","-T","-e","P03_OWNER_CODE","app","node","--input-type=module","-"],[
  'const base="http://127.0.0.1:3000";',
  'const c=await fetch(base+"/api/auth/csrf"); const csrf=(await c.json()).csrfToken; const cookie=c.headers.get("set-cookie")?.split(";")[0];',
  'const s=await fetch(base+"/api/setup/init",{method:"POST",headers:{"content-type":"application/json","x-csrf-token":csrf,cookie,origin:base},body:JSON.stringify({username:"p03_owner",password:process.env.P03_OWNER_CODE,ownerSetupCode:process.env.P03_OWNER_CODE})});',
  'if(s.status!==200)throw Error("OWNER_SETUP_STATUS_"+s.status);console.log("OWNER_SETUP_PASS");'
 ].join("\n"));
 assert(result.includes("OWNER_SETUP_PASS"));
 assert.equal(sql("SELECT count(*) FROM admin_config;"),"1");
 assert.equal(sql("SELECT current_database();"),"licenx_ci");
 const now=Date.now();
 for(const a of [app,other])sql("INSERT INTO apps(id,app_slug,display_name,status,app_secret,realtime_websocket_enabled,keep_login_on_network_error,device_lease_seconds,ping_interval_seconds,created_at,updated_at) VALUES('"+a+"','"+a+"','P03 isolated test','active','CI_ONLY',1,1,7200,60,"+now+","+now+");");
 for(const n of names)sql("INSERT INTO licenses(id,key,status,app_id,device_limit,validity_type,validity_value,created_at) VALUES('p03-"+n+"','"+key(n)+"','active','"+(n==="OTHER"?other:app)+"',1,'lifetime',0,"+now+");");
 const pem=sql("SELECT ed25519_public_key FROM admin_config LIMIT 1;");
 assert(pem.includes("BEGIN PUBLIC KEY"));writeFileSync(join(dir,"public.pem"),pem+"\n",{mode:0o600});
 writeFileSync(join(dir,"config.json"),JSON.stringify({server_url:origin,public_key_pem:pem,app_name:app,app_version:"1.0.0",ping_interval_seconds:60,offline_grace_seconds:0,request_timeout_seconds:5,useWebSocket:true}),{mode:0o600});
 console.log("G10_DISPOSABLE_OWNER_AND_FIXTURES_PASS");
}
async function rawChecks(){
 await check("actual signed Unicode validation + device limit",async()=>{
  const p=await validate(key("RAW"),hw("RAW"));
  assert.equal(p.status,200);const proof=signed(p.data);assert.equal(proof.request_app,app);assert.equal(proof.hwid,hw("RAW"));assert.equal(proof.license_key,key("RAW"));
  const second=await validate(key("RAW"),hw("SECOND"));assert.equal(second.status,403);assert.equal(second.data.code,"DEVICE_LIMIT_REACHED");assert.equal(count("RAW"),1);
 });
 await check("cross-app validation and realtime ticket denial",async()=>{
  assert.equal((await validate(key("RAW"),hw("RAW"),other)).status,403);
  const body={license_key:key("RAW"),hwid:hw("RAW"),app_name:other};
  assert.equal((await post("/api/v1/realtime/ticket",body)).status,403);
  const b={...body,app_name:app};const originDenial=await post("/api/v1/realtime/ticket",b,{origin:"https://p03.invalid"});
  assert.equal(originDenial.status,403);assert.equal(originDenial.data.code,"REALTIME_BROWSER_ORIGIN_DENIED");
 });
 await check("cross-app heartbeat does not renew another app lease",async()=>{
  const before=stamp("RAW",hw("RAW"));
  const denied=await ping(key("RAW"),hw("RAW"),other);
  const after=stamp("RAW",hw("RAW"));
  if(denied.status===200)signed(denied.data);
  assert(denied.status===403&&after===before,"cross_app_ping_status="+denied.status+" lease_advanced="+(after>before));
  assert.equal(denied.data.code,"DEVICE_UNBOUND");
  signed(denied.data,["valid","code","nonce","request_binding","server_time"]);
  assert(!("device_logout_proof" in denied.data)&&!("stats_capability" in denied.data));
 });
 await check("proof-bound logout, replay and slot release",async()=>{
  const h=await ping(key("RAW"),hw("RAW"));assert.equal(h.status,200);const v=signed(h.data);
  const legacy=await post("/api/v1/license/logout",{license_key:key("RAW"),hwid:hw("RAW")});assert.equal(legacy.status,403);assert.equal(count("RAW"),1);
  assert.equal((await release(v.device_logout_proof)).status,200);assert.equal((await release(v.device_logout_proof)).status,403);assert.equal(count("RAW"),0);
  const stale=await ping(key("RAW"),hw("RAW"));assert.equal(stale.status,403);assert.equal(stale.data.code,"DEVICE_UNBOUND");signed(stale.data,["valid","code","nonce","request_binding","server_time"]);
  const next=await validate(key("RAW"),hw("SECOND"));assert.equal(next.status,200);signed(next.data);
  assert.equal((await release(next.data.device_logout_proof)).status,200);
 });
 await check("stale lease cannot displace fresh holder",async()=>{
  const a=await validate(key("LEASE"),hw("OLD"));assert.equal(a.status,200);
  sql("UPDATE devices SET last_ping_at="+(Date.now()-8_000_000)+" WHERE license_id='p03-LEASE' AND hwid='"+hw("OLD")+"';");
  const b=await validate(key("LEASE"),hw("NEW"));assert.equal(b.status,200);const before=stamp("LEASE",hw("NEW"));
  const old=await ping(key("LEASE"),hw("OLD"));assert.equal(old.status,409);assert.equal(old.data.code,"DEVICE_LEASE_SLOT_BUSY");assert.equal(stamp("LEASE",hw("NEW")),before);
  assert.equal((await release(b.data.device_logout_proof)).status,200);
  const resumed=await ping(key("LEASE"),hw("OLD"));assert.equal(resumed.status,200);signed(resumed.data);assert.equal((await release(resumed.data.device_logout_proof)).status,200);
 });
 await check("stats report cannot renew lease",async()=>{
  const a=await validate(key("DENY"),hw("STATS"),app,{logout_proof_version:undefined,stats_capability_version:1});assert.equal(a.status,200);signed(a.data);
  const before=stamp("DENY",hw("STATS"));
  const r=await post("/api/v1/device/stats",{stats:{jobs:3}},{authorization:"Bearer "+a.data.stats_capability});
  assert.equal(r.status,202);assert.equal(stamp("DENY",hw("STATS")),before);
  const p=await ping(key("DENY"),hw("STATS"));assert.equal(p.status,200);assert.equal((await release(p.data.device_logout_proof)).status,200);
 });
 await check("actual WSS one-use ticket + signed snapshot + replay",async()=>{
  const a=await validate(key("RAW"),hw("TICKET"));assert.equal(a.status,200);
  const request={license_key:key("RAW"),hwid:hw("TICKET"),app_name:app};
  const t=await post("/api/v1/realtime/ticket",request);assert.equal(t.status,200);assert.equal(t.data.expires_in_seconds,30);
  const {default:WebSocket}=await import(pathToFileURL(join(dir,"ws","wrapper.mjs")).href);
  const open=(token,replay)=>new Promise((resolve,reject)=>{
   const ws=new WebSocket(origin.replace("https:","wss:")+"/api/realtime",{headers:{Authorization:"Bearer "+token},ca:readFileSync(join(dir,"ca.crt")),handshakeTimeout:8000});
   const timer=setTimeout(()=>{ws.terminate();reject(Error("WSS_TIMEOUT"));},12000);
   function done(err){clearTimeout(timer);ws.terminate();err?reject(err):resolve();}
   ws.on("error",()=>{if(!replay)done(Error("WSS_ERROR"));});
   ws.on("unexpected-response",(_q,r)=>{r.resume();done(replay&&r.statusCode===401?null:Error("WSS_STATUS_"+r.statusCode));});
   ws.on("open",()=>{if(replay)done(Error("TICKET_REPLAY_ACCEPTED"));else ws.send(JSON.stringify({type:"license.hello"}));});
   ws.on("message",raw=>{try{const msg=JSON.parse(raw);if(msg.type==="license.snapshot"){const p=signed(msg);assert.equal(p.app_id,app);done(null);}}catch(e){done(e);}});
  });
  await open(t.data.ticket,false);await open(t.data.ticket,true);
  const p=await ping(key("RAW"),hw("TICKET"));assert.equal((await release(p.data.device_logout_proof)).status,200);
 });
}
const python="import json,sys\nfrom licenx.config import SDKConfig\nfrom licenx.server import ServerCommunicator\nfrom importlib.metadata import version\nassert version(\"licenx\")==\"1.2.9\"\ncfg=json.load(open(sys.argv[1]))\nc=ServerCommunicator(SDKConfig(app_name=cfg[\"app_name\"],server_url=cfg[\"server_url\"],public_key_pem=cfg[\"public_key_pem\"],app_version=\"1.0.0\",useWebSocket=False,offline_grace_seconds=0))\nfor line in sys.stdin:\n q=json.loads(line); k=q.get(\"key\",\"\"); h=q.get(\"hwid\",\"\")\n try:\n  if q[\"op\"]==\"login\":\n   ok,status,d=c.validate_license(k,h,{\"device_name\":\"P03 Python\",\"os_info\":\"CI\"});r={\"ok\":ok,\"http\":status}\n  elif q[\"op\"]==\"ping\":\n   ok,d=c.ping_heartbeat(k,h);r={\"ok\":ok,\"code\":d.get(\"code\"),\"terminal\":d.get(\"_licenx_terminal_denial\",False)}\n  elif q[\"op\"]==\"stats\":\n   r={\"ok\":c.request_stats_capability(k,h,{\"device_name\":\"P03 Python\",\"os_info\":\"CI\"}).get(\"success\") and c.send_stats({\"jobs\":3}).get(\"success\")}\n  elif q[\"op\"]==\"logout\":r={\"ok\":c.send_logout(k,h)}\n  else:raise ValueError(\"unknown\")\n except Exception as e:r={\"ok\":False,\"code\":type(e).__name__}\n print(json.dumps(r),flush=True)\n";
const rust="use licenx_native::{Client,Config};\nuse serde_json::{json,Value};\nuse std::io::{self,BufRead};\n#[tokio::main]\nasync fn main(){\n let args:Vec<_>=std::env::args().collect();\n let cfg=Config::from_json(&std::fs::read_to_string(&args[1]).unwrap()).unwrap();\n let ca=std::fs::read(&args[2]).unwrap();\n let c=Client::with_ca(cfg,Some(&args[3]),Some(&ca)).await.unwrap();\n for line in io::stdin().lock().lines(){\n  let q:Value=serde_json::from_str(&line.unwrap()).unwrap();\n  let k=q[\"key\"].as_str().unwrap_or(\"\");\n  let result=match q[\"op\"].as_str().unwrap(){\n   \"login\"=>c.login(k).await.map(|_|json!({\"ok\":true})),\n   \"ping\"=>c.ping().await.map(|_|json!({\"ok\":true})),\n   \"stats\"=>c.report_stats(json!({\"jobs\":3})).await.map(|_|json!({\"ok\":true})),\n   \"state\"=>Ok(json!({\"ok\":true,\"authorized\":c.is_authenticated().await,\"state\":format!(\"{:?}\",c.connection_state().await),\"session\":c.has_login_session().await})),\n   \"logout\"=>c.logout().await.map(|x|json!({\"ok\":true,\"outcome\":format!(\"{:?}\",x)})),\n   _=>panic!(\"unknown test operation\")\n  };\n  println!(\"{}\",result.unwrap_or_else(|e|json!({\"ok\":false,\"code\":e.to_string()})));\n }\n}\n";

function worker(cmd,args){
 const child=spawn(cmd,args,{env:process.env,stdio:["pipe","pipe","ignore"]});
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
 return {async ask(q){child.stdin.write(JSON.stringify(q)+"\n");const r=await Promise.race([lines.next(),sleep(15000,undefined,{ref:false}).then(()=>{throw Error("SDK_RESPONSE_TIMEOUT")})]);if(r.done)throw Error("SDK_EXIT");return JSON.parse(r.value);},close(){child.stdin.end();child.kill();}};
}
async function clients(){
 await check("installed Python 1.2.9 signed login/ping/limit/stats/logout/denial",async()=>{
  const p=worker(process.env.P03_PYTHON,["-u","-c",python,join(dir,"config.json")]);
  try{
   const q=(op,n="PY",id="PY")=>p.ask({op,key:key(n),hwid:hw(id)});
   assert((await q("login")).ok);assert((await q("ping")).ok);
   const denied=await validate(key("PY"),hw("PY2"));assert.equal(denied.status,403);
   assert((await q("stats")).ok);assert((await q("logout")).ok);assert.equal(count("PY"),0);
   assert((await q("login","PY-DENY")).ok);revoke("PY-DENY");
   const d=await q("ping","PY-DENY");assert(!d.ok&&d.terminal&&d.code==="LICENSE_INACTIVE");
  }finally{p.close();}
 });
 await check("installed native Rust crates signed HTTPS/WSS, limit, stats, release and terminal denial",async()=>{
  const c=join(dir,"consumer");writeFileSync(join(c,"src","main.rs"),rust);
  run("cargo",["+1.93.0","build","--offline","--manifest-path",join(c,"Cargo.toml")],undefined,process.env,c);
  const r=worker(join(c,"target","debug","p03-consumer"),[join(dir,"config.json"),join(dir,"ca.crt"),hw("RUST")]);
  try{
   const q=(op,n="RUST")=>r.ask({op,key:key(n)});
   assert((await q("login")).ok);assert((await q("ping")).ok);
   let state;for(let i=0;i<100;i++){state=await q("state");if(state.state==="Connected")break;await sleep(200);}
   assert.equal(state.state,"Connected");assert(state.authorized);
   assert.equal((await validate(key("RUST"),hw("RUST2"))).status,403);
   assert((await q("stats")).ok);assert.equal((await q("logout")).outcome,"Released");assert.equal(count("RUST"),0);
   assert((await q("login","RUST-DENY")).ok);revoke("RUST-DENY");
   const d=await q("ping","RUST-DENY");assert(!d.ok);assert(!(await q("state")).authorized);
  }finally{r.close();}
 });
}
await seed();
await rawChecks();
await clients();
writeFileSync(join(out,"g10-integration.json"),JSON.stringify({checks},null,2)+"\n");
console.log("G10_INTEGRATION_RESULT="+JSON.stringify({pass:checks.filter(x=>x.result==="PASS").length,fail:checks.filter(x=>x.result==="FAIL").length}));
if(checks.some(c=>c.result==="FAIL"))process.exitCode=1;
