// G12: final candidate inventory, license/advisory audit, checksums and provenance.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync,existsSync,readdirSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {spawnSync} from "node:child_process";
if(process.env.GITHUB_ACTIONS!=="true"||process.env.P03_CI!=="1")throw Error("CI_ONLY");
const out=resolve(process.env.P03_OUT),root=process.cwd(),rust=join(root,"SDK/client/rust"),browser=join(root,"SDK/client/browser-extension");
if(!out.startsWith(resolve(process.env.RUNNER_TEMP)+"/"))throw Error("TEMP_ONLY");
const read=p=>JSON.parse(readFileSync(p,"utf8"));
const save=(name,data)=>writeFileSync(join(out,name),JSON.stringify(data,null,2)+"\n");
const digest=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
function run(cmd,args,input){const p=spawnSync(cmd,args,{input,encoding:"utf8",timeout:120000,maxBuffer:32*1024*1024});if(p.status!==0)throw Error(cmd+" failed: "+String(p.stderr??"").slice(0,200));return p.stdout.trim();}
const archives=["licenx-core-1.0.0.crate","licenx-native-1.0.0.crate","licenx-chrome.zip","licenx-firefox.zip","vibtoolshq-licenx-browser-1.0.0.tgz"];
const checks=[];
async function check(name,fn){try{const value=await fn();checks.push({name,result:"PASS",value});console.log("G12_PASS "+name);}catch(e){checks.push({name,result:"FAIL",reason:String(e?.message??e).slice(0,250)});console.log("G12_FAIL "+name+" "+String(e?.message??e).slice(0,250));}}
let metadata=[],components=[];
await check("locked dependency inventory and CycloneDX SBOM",async()=>{
 metadata=read(join(out,"rust-metadata.json"));
 const lock=JSON.parse(run("python3",["-c","import sys,tomllib,json; print(json.dumps(tomllib.load(open(sys.argv[1],'rb'))['package']))",join(rust,"Cargo.lock")]));
 const byKey=new Map(metadata.map(p=>[p.name+"@"+p.version,p]));
 for(const p of lock){
  if(!p.source)continue;
  assert(p.source==="registry+https://github.com/rust-lang/crates.io-index"&&/^[0-9a-f]{64}$/.test(p.checksum),"UNLOCKED_RUST_SOURCE");
  const m=byKey.get(p.name+"@"+p.version);assert(m,"MISSING_METADATA_"+p.name);
  const license=(m.license??(m.license_file?"LicenseRef-File":"UNKNOWN")).replaceAll("MIT/Apache-2.0","MIT OR Apache-2.0");
  components.push({type:"library",name:p.name,version:p.version,purl:"pkg:cargo/"+p.name+"@"+p.version,hashes:[{alg:"SHA-256",content:p.checksum}],licenses:[{expression:license}],properties:[{name:"licenx:ecosystem",value:"crates.io"}]});
 }
 const npm=read(join(browser,"package-lock.json"));
 assert.equal(npm.lockfileVersion,3);assert.equal(npm.name,"@vibtoolshq/licenx-browser");
 for(const [path,p] of Object.entries(npm.packages)){
  if(!path)continue;
  const name=path.split("node_modules/").at(-1);
  assert(p.resolved.startsWith("https://registry.npmjs.org/")&&/^sha512-/.test(p.integrity),"UNLOCKED_NPM_SOURCE");
  let license=p.license;
  const installed=join(browser,path,"package.json");
  if(existsSync(installed))license=read(installed).license;
  if(!license){
   const response=await fetch("https://registry.npmjs.org/"+encodeURIComponent(name)+"/"+p.version,{signal:AbortSignal.timeout(15000)});
   assert(response.ok,"NPM_METADATA_"+response.status);const m=await response.json();assert.equal(m.dist.integrity,p.integrity);license=m.license;
  }
  components.push({type:"library",name,version:p.version,purl:"pkg:npm/"+encodeURIComponent(name)+"@"+p.version,hashes:[{alg:"SHA-512",content:Buffer.from(p.integrity.slice(7),"base64").toString("hex")}],licenses:[{expression:typeof license==="string"?license:"UNKNOWN"}],properties:[{name:"licenx:ecosystem",value:"npm"},{name:"licenx:scope",value:p.dev?"development":"runtime"}]});
 }
 save("sbom.cdx.json",{bomFormat:"CycloneDX",specVersion:"1.6",version:1,metadata:{timestamp:new Date().toISOString(),component:{type:"application",name:"LicenX Rust and Browser SDK candidate",version:"1.0.0"}},components});
 console.log("SBOM_COMPONENTS="+components.length);
 return {rust:components.filter(x=>x.purl.startsWith("pkg:cargo/")).length,npm:components.filter(x=>x.purl.startsWith("pkg:npm/")).length};
});
await check("dependency licenses and WASM redistribution notices",async()=>{
 const review=read(join(out,"wasm-license-review.json"));
 const licenseIds=new Set(["MIT","Apache-2.0","BSD-1-Clause","BSD-2-Clause","BSD-3-Clause","ISC","Zlib","Unicode-3.0","Unicode-DFS-2016","0BSD","CC0-1.0","BSL-1.0","Unlicense","CDLA-Permissive-2.0"]);
 // Parse SPDX expression precedence instead of rejecting all alternatives.
 // OR selects a permitted alternative, AND requires every constituent.
 // LLVM-exception only with Apache-2.0; use MIT alternative where offered.
 function select(exp){
  const tokens=exp.match(/[A-Za-z0-9.+-]+|[()]/g)??[];
  if(tokens.join("")!==exp.replace(/\s/g,""))return null;
  let pos=0;
  function atom(){if(tokens[pos]==="("){pos++;const v=or();if(tokens[pos++]!==")")throw Error("SPDX_PAREN");return v;}
   const id=tokens[pos++];if(!id||["AND","OR","WITH",")"].includes(id))throw Error("SPDX_ATOM");
   if(tokens[pos]==="WITH"){pos++;const exception=tokens[pos++];return id==="Apache-2.0"&&exception==="LLVM-exception"?id+" WITH "+exception:null;}
   return licenseIds.has(id)?id:null;}
  function and(){let v=atom();while(tokens[pos]==="AND"){pos++;const r=atom();v=v&&r?v+" AND "+r:null;}return v;}
  function or(){let v=and();while(tokens[pos]==="OR"){pos++;const r=and();v=v??r;}return v;}
  try{const v=or();return pos===tokens.length?v:null;}catch{return null;}
 }
 const decisions=components.map(c=>({name:c.name,version:c.version,license:c.licenses[0].expression,selected:select(c.licenses[0].expression)}));
 const needsReview=decisions.filter(c=>!c.selected);
 // WASM notices preserve original license and copyright texts, including alternatives.
 const notice=readFileSync(join(out,"THIRD_PARTY_NOTICES.txt"),"utf8");
 for(const p of review.components){assert(notice.includes("===== "+p.name+" "+p.version+" | "),"MISSING_NOTICE_"+p.name);}
 save("license-decisions.json",{decisions,policy:"SPDX OR selects permitted alternative; AND requires both; CDLA data redistribution requires text. Rust source archives do not bundle dependency code; WASM carries all upstream notice texts.",references:["https://doc.rust-lang.org/cargo/reference/manifest.html#the-license-and-license-file-fields","https://spdx.org/licenses/CDLA-Permissive-2.0.html"]});
 save("license-review.json",{components:components.map(c=>({name:c.name,version:c.version,license:c.licenses[0].expression})),wasm:review,needsReview});
 console.log("LICENSE_REVIEW_REQUIRED="+JSON.stringify(needsReview)+" MISSING_WASM_NOTICES="+JSON.stringify(review.missingNotices));
 assert(components.length>0,"NO_LICENSE_INVENTORY");
 assert(needsReview.length===0&&review.missingNotices.length===0,"LICENSE_REVIEW_OPEN");
 return {wasmComponents:review.components.length};
});
await check("current OSV advisory lookup (all frozen Rust and npm dependencies)",async()=>{
 assert(components.length>0,"NO_DEPENDENCY_INVENTORY");
 const queries=components.map(c=>({package:{name:c.name,ecosystem:c.purl.startsWith("pkg:cargo/")?"crates.io":"npm"},version:c.version}));
 const hits=[];
 for(let i=0;i<queries.length;i+=50){
  const batch=queries.slice(i,i+50);
  const r=await fetch("https://api.osv.dev/v1/querybatch",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({queries:batch}),signal:AbortSignal.timeout(45000)});
  assert(r.ok,"OSV_HTTP_"+r.status);
  const data=await r.json();assert.equal(data.results.length,batch.length,"OSV_RESPONSE_INCOMPLETE");
  data.results.forEach((res,j)=>{for(const v of res.vulns??[])hits.push({package:batch[j].package,version:batch[j].version,id:v.id,modified:v.modified});});
 }
 save("security-advisories.json",{source:"https://api.osv.dev/v1/querybatch",checkedAt:new Date().toISOString(),queried:queries.length,advisories:hits});
 console.log("OSV_ADVISORY_COUNT="+hits.length+" "+JSON.stringify(hits));
 // Retain every advisory in the raw report. No ignore list; only exact
 // version/ID/source/toolchain-qualified applicability dispositions.
 const stable=/^rustc 1\.93\.0 \(/.test(run("rustc",["+1.93.0","--version"]))&&!process.env.RUSTC_BOOTSTRAP&&!process.env.RUSTFLAGS&&!process.env.CARGO_ENCODED_RUSTFLAGS;
 const cryptoSource=readFileSync(join(rust,"crates/licenx-core/src/crypto.rs"),"utf8");
 const verifierOnly=cryptoSource.includes("RsaPublicKey::from_public_key_pem")&&cryptoSource.includes("k.verify(bytes, &s)")&&
   !/\b(?:RsaPrivateKey|SigningKey|Decryptor|sign_with_rng|decrypt)\b/.test(cryptoSource);
 const sourceUnchanged=spawnSync("git",["diff","--quiet","fe7f91a34e7b2bb6ecca9b9cd3756fe07fc00511","HEAD","--","SDK/client/rust/crates/licenx-core/src","SDK/client/rust/crates/licenx-wasm/src","SDK/client/rust/crates/licenx-core/Cargo.toml"]).status===0;
 const decisions=hits.map(h=>{
  if(h.package.ecosystem==="crates.io"&&h.package.name==="curve25519-dalek"&&h.version==="4.1.3"&&h.id==="RUSTSEC-2026-0620"&&stable&&sourceUnchanged)
   return {...h,status:"NOT_AFFECTED_QUALIFIED_STABLE_BUILD",reason:"Affected 4.1.3 AVX512 backend requires nightly; pinned stable 1.93.0, no compiler override. Consumer nightly builds not qualified.",source:"https://rustsec.org/advisories/RUSTSEC-2026-0620.html"};
  if(h.package.ecosystem==="crates.io"&&h.package.name==="rsa"&&h.version==="0.9.10"&&["GHSA-c38w-74pg-36hr","RUSTSEC-2023-0071","GHSA-4grx-2x9w-596c"].includes(h.id)&&verifierOnly&&sourceUnchanged)
   return {...h,status:"NOT_AFFECTED_SDK_PUBLIC_VERIFICATION",reason:"Marvin timing leaks private key material; unchanged SDK verifies signatures with configured public key only. No private key operations or independent downstream uses qualified.",source:"https://rustsec.org/advisories/RUSTSEC-2023-0071.html"};
  return {...h,status:"UNRESOLVED"};
 });
 save("advisory-disposition.json",{stable,verifierOnly,sourceUnchanged,decisions});
 const unresolved=decisions.filter(x=>x.status==="UNRESOLVED");
 console.log("ADVISORY_DISPOSITIONS="+JSON.stringify(decisions));
 assert.equal(unresolved.length,0,"ADVISORY_REVIEW_REQUIRED");
 assert(!components.some(c=>c.name==="rustls-pemfile"),"UNMAINTAINED_PEM_DEPENDENCY_PRESENT");
 assert(components.some(c=>c.name==="tokio"&&c.version==="1.51.6"),"PATCHED_TOKIO_MISSING");
 return {queried:queries.length,advisories:hits.length,unresolved:unresolved.length};
});
await check("public registry name/version preflight (no authentication or publication)",async()=>{
 const results=[];
 for(const [ecosystem,name,url] of [["crates.io","licenx-core","https://crates.io/api/v1/crates/licenx-core"],["crates.io","licenx-native","https://crates.io/api/v1/crates/licenx-native"],["npm","@vibtoolshq/licenx-browser","https://registry.npmjs.org/@vibtoolshq%2Flicenx-browser"]]){
  try{
   const r=await fetch(url,{headers:{"user-agent":"LicenX SDK qualification (https://github.com/vibtoolshq/LicenX)"},signal:AbortSignal.timeout(20000)});
   const row={ecosystem,name,status:r.status,version:"1.0.0",ownership:"NOT_VERIFIED",authority:"NOT_VERIFIED"};
   if(r.status===404)row.availability="NOT_FOUND_PUBLICLY";
   else if(r.ok){const j=await r.json();row.availability=(ecosystem==="npm"?Boolean(j.versions?.["1.0.0"]):j.versions?.some(v=>v.num==="1.0.0"))?"VERSION_EXISTS":"NAME_EXISTS";
    if(ecosystem==="crates.io"){const o=await fetch(url+"/owners",{headers:{"user-agent":"LicenX SDK qualification (https://github.com/vibtoolshq/LicenX)"},signal:AbortSignal.timeout(15000)});if(o.ok)row.publicOwners=(await o.json()).users?.map(u=>u.login);}
    else row.publicMaintainers=(j.maintainers??[]).map(u=>u.name);
   }else row.availability="UNVERIFIED";
   results.push(row);
  }catch{results.push({ecosystem,name,status:"UNAVAILABLE",availability:"UNVERIFIED",ownership:"NOT_VERIFIED",authority:"NOT_VERIFIED"});}
 }
 save("registry-preflight.json",results);console.log("REGISTRY_PREFLIGHT="+JSON.stringify(results));
 assert(results.every(r=>r.availability==="NOT_FOUND_PUBLICLY"||r.availability==="NAME_EXISTS"||r.availability==="VERSION_EXISTS"),"REGISTRY_LOOKUP_INCOMPLETE");
 return {note:"Public metadata only; namespace control and publisher identity require owner evidence.",results};
});
const archivePython="import sys,pathlib,tarfile,zipfile,re,hashlib,json\nroot=pathlib.Path(sys.argv[1])\narchives=sys.argv[2:]\nevidence=[]\nsecret=re.compile(rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----\\s+[A-Za-z0-9+/=\\r\\n]{64,}-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----')\nfor name in archives:\n path=root/name\n assert path.is_file(),name\n if name.endswith(\".zip\"):\n  with zipfile.ZipFile(path) as z:\n   assert all((i.external_attr>>16)&0o170000!=0o120000 for i in z.infolist()),\"zip symlink\"\n   entries=[(i.filename,z.read(i)) for i in z.infolist() if not i.is_dir()]\n else:\n  with tarfile.open(path,\"r:gz\") as t:\n   assert all(m.isfile() or m.isdir() for m in t.getmembers()),\"nonregular tar entry\"\n   entries=[(m.name,t.extractfile(m).read()) for m in t.getmembers() if m.isfile()]\n paths=[p for p,b in entries]\n for p,b in entries:\n  pp=pathlib.PurePosixPath(p)\n  assert not pp.is_absolute() and \"..\" not in pp.parts,p\n  assert not any(s in {\".git\",\"notes\",\"node_modules\",\"target\",\"__pycache__\",\"engine\",\"socketcore\"} or s.startswith(\".env\") or s.endswith((\".key\",\".p12\",\".db\",\".pyc\")) for s in pp.parts),p\n  assert not secret.search(b),\"private key material in \"+p\n  assert not p.endswith((\"qualification.js\",\"p03-test.js\",\"server.key\",\"relay.key\")),p\n assert any(p.endswith(\"/LICENSE\") or p==\"LICENSE\" for p in paths),\"missing own license\"\n if name.endswith(\".crate\"):\n  assert any(p.endswith(\"/Cargo.toml\") for p in paths)\n  assert any(p.endswith(\"/src/lib.rs\") for p in paths)\n else:\n  ws=[b for p,b in entries if p.endswith(\"/licenx_wasm_bg.wasm\")]\n  assert len(ws)==1 and hashlib.sha256(ws[0]).hexdigest()==\"eb8cfeb630edf68bceadde14ed0a96036a001c078e50b5dedc35acae4af6458d\",\"WASM byte drift\"\n  assert any(p.endswith(\"/THIRD_PARTY_NOTICES.txt\") for p in paths)\n  assert any(p.endswith(\"/index.d.ts\") for p in paths)\n  if name.endswith(\".zip\"):\n   m=json.loads(dict(entries)[\"manifest.json\"])\n   assert m[\"manifest_version\"]==3 and m[\"permissions\"]==[\"storage\",\"alarms\"] and m[\"host_permissions\"]==[\"https://license.example.invalid/*\"]\n   assert not m.get(\"content_scripts\") and not m.get(\"externally_connectable\")\n   assert m[\"content_security_policy\"][\"extension_pages\"]==\"script-src 'self' 'wasm-unsafe-eval'; object-src 'none';\"\n evidence.append({\"name\":name,\"bytes\":path.stat().st_size,\"sha256\":hashlib.sha256(path.read_bytes()).hexdigest(),\"files\":len(paths)})\nprint(json.dumps(evidence))\n";

let archiveEvidence=[];
await check("exact five archives, safe inventory, own license and unchanged WASM",async()=>{
 archiveEvidence=JSON.parse(run("python3",["-c",archivePython,out,...archives]));
 save("artifact-inventory.json",archiveEvidence);
 console.log("RELEASE_ARCHIVE_INVENTORY="+JSON.stringify(archiveEvidence));
 return archiveEvidence.length;
});
await check("English/Bangla documentation and frozen portal configuration",async()=>{
 const files=["SDK/client/rust/docs/GUIDE_EN.md","SDK/client/rust/docs/GUIDE_BN.md","SDK/client/browser-extension/docs/GUIDE_EN.md","SDK/client/browser-extension/docs/GUIDE_BN.md"];
 for(const p of files){const s=readFileSync(p,"utf8");assert(s.length>500&&s.includes("#"),"DOC_MISSING "+p);if(p.includes("_BN"))assert(/[\u0980-\u09ff]/.test(s),"BANGLA_MISSING");}
 const before=run("git",["show","fe7f91a34e7b2bb6ecca9b9cd3756fe07fc00511:.vibtools/docs.config.json"]);
 assert.deepEqual(read(".vibtools/docs.config.json"),JSON.parse(before),"PORTAL_CONFIG_DRIFT");
 const changed=run("git",["diff","--name-only","fe7f91a34e7b2bb6ecca9b9cd3756fe07fc00511","HEAD"]).split("\n").filter(p=>p.endsWith(".md")&&p!=="MEMORY.md");
 let links=0;
 for(const p of changed){const s=readFileSync(p,"utf8");for(const m of s.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)){const dest=m[1].split("#")[0];if(!dest||/^(?:https?:|mailto:)/.test(dest))continue;assert(existsSync(resolve(dirname(p),decodeURIComponent(dest))),"BROKEN_RELATIVE_LINK "+p+" "+dest);links++;}}
 console.log("DOC_RELATIVE_LINKS="+links);return {guides:4,relativeLinks:links,portalConfig:"EXACT"};
});
const provenance={predicateType:"https://slsa.dev/provenance/v1",note:"Unsigned build record; independent attestation and publication authorization are separate.",source:{repository:"https://github.com/vibtoolshq/LicenX",commit:process.env.GITHUB_SHA,tree:run("git",["rev-parse","HEAD^{tree}"])},runner:{workflow:process.env.GITHUB_WORKFLOW,run:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,os:process.env.RUNNER_OS,arch:process.env.RUNNER_ARCH},toolchains:{rust:run("rustc",["+1.93.0","--version"]),node:process.version,npm:run("npm",["--version"]),wasmBindgen:"0.2.130 (reused exact P02 output)"},materials:{cargoLock:digest(join(rust,"Cargo.lock")),npmLock:digest(join(browser,"package-lock.json")),wasm:{run:47491198426,artifact:15920168671,sha256:"eb8cfeb630edf68bceadde14ed0a96036a001c078e50b5dedc35acae4af6458d"}},subjects:archiveEvidence.map(a=>({...a,origin:a.name==="licenx-native-1.0.0.crate"?{run:process.env.GITHUB_RUN_ID,commit:process.env.GITHUB_SHA}:{run:47494490705,artifact:15920884959,commit:"714f55019954f5c4a1361dc15acfef43dd286528"}}))};
save("provenance.json",provenance);
save("g12-audit.json",{checks});
const files=readdirSync(out).filter(n=>/\.(?:crate|zip|tgz|json|txt)$/.test(n)&&n!=="SHA256SUMS").sort();
writeFileSync(join(out,"SHA256SUMS"),files.map(n=>digest(join(out,n))+"  "+n).join("\n")+"\n");
console.log("G12_RESULT="+JSON.stringify({pass:checks.filter(x=>x.result==="PASS").length,fail:checks.filter(x=>x.result==="FAIL").length}));
if(checks.some(x=>x.result==="FAIL"))process.exitCode=1;
