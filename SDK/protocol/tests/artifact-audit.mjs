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
// Owner-approved metadata-only repack / verification; never compiles SDK code.
if (["--repack-npm","--verify-repacked-npm","--rename-npm-archive"].includes(process.argv[2])) {
 const p=spawnSync("python3",["-c","import os,sys,pathlib,tarfile,zipfile,stat,json,hashlib,io,gzip,subprocess,copy\nroot=pathlib.Path(os.environ[\"RUNNER_TEMP\"]).resolve()\nbase=\"65a1d4494312c87eef158f8c8f14cdabc5f1f383\"\noldname=\"@vibtoolshq/licenx-browser\"\noldtar=\"vibtoolshq-licenx-browser-1.0.0.tgz\"\nnewtar=\"licenx-1.0.0.tgz\"\noldhash=\"77e1d3648e925b938c7b0e87b2be4a03c317cc489bf1bcb3bf63c06f45e1b93b\"\nziphash=\"ef6e7f57115c76f3947eab4bcaa670d56af748d35430dfb7096511b8ca09975a\"\nfixed={\"licenx-core-1.0.0.crate\":\"37696916386ed875ac37dac08abbf3d29a6f8abe6ffc170263e20bc04722b487\",\"licenx-native-1.0.0.crate\":\"3f9414574e1ef7e226d4c37d9164a19f7ddf1e8b5cd17dca10c39539e7c1c34e\",\"licenx-chrome.zip\":\"a3677da2b3b39fbf982333e03ff95e31e3e6938bec099b772720ab575dc1494c\",\"licenx-firefox.zip\":\"61698ede297d7f6ec443189dcdb2606138b5813ec4af07eeb4b5cf1edb439e50\"}\nallowed=[\".github/workflows/release-rust-browser-sdk.yml\",\".github/workflows/sdk-rust-browser-ci.yml\",\"MEMORY.md\",\"SDK/client/browser-extension/docs/BUILD_AND_RELEASE.md\",\"SDK/client/browser-extension/package-lock.json\",\"SDK/client/browser-extension/package.json\",\"SDK/protocol/tests/artifact-audit.mjs\"]\ndef digest(b):return hashlib.sha256(b).hexdigest()\ndef filehash(p):return digest(p.read_bytes())\ndef get(p):return json.loads(p.read_text())\ndef save(p,v):p.write_text(json.dumps(v,indent=2,ensure_ascii=False)+\"\\n\")\ndef git(*args):return subprocess.check_output([\"git\",*args])\ndef current_metadata():\n    package=pathlib.Path(\"SDK/client/browser-extension/package.json\")\n    lock=package.with_name(\"package-lock.json\")\n    p=json.loads(git(\"show\",base+\":\"+str(package)))\n    l=json.loads(git(\"show\",base+\":\"+str(lock)))\n    assert p[\"name\"]==l[\"name\"]==l[\"packages\"][\"\"][\"name\"]==oldname\n    p[\"name\"]=l[\"name\"]=l[\"packages\"][\"\"][\"name\"]=\"licenx\"\n    assert get(package)==p and get(lock)==l,\"METADATA_OR_DEPENDENCY_DRIFT\"\n    return p\ndef contents(path):\n    with tarfile.open(path,\"r:gz\") as t:\n        members=t.getmembers()\n        names=[m.name for m in members]\n        assert len(names)==len(set(names))\n        for m in members:\n            p=pathlib.PurePosixPath(m.name)\n            assert p.parts[0]==\"package\" and not p.is_absolute() and \"..\" not in p.parts and \"\\\\\" not in m.name\n            assert m.isfile() or m.isdir()\n        return {m.name:(m,t.extractfile(m).read() if m.isfile() else None) for m in members}\ndef expected_entries(path):\n    c=contents(path)\n    p=json.loads(c[\"package/package.json\"][1])\n    assert p[\"name\"]==oldname and p[\"version\"]==\"1.0.0\"\n    p[\"name\"]=\"licenx\"\n    assert p==current_metadata(),\"PACKED_PACKAGE_METADATA_DRIFT\"\n    d=\"package/docs/BUILD_AND_RELEASE.md\"\n    assert c[d][1]==git(\"show\",base+\":SDK/client/browser-extension/docs/BUILD_AND_RELEASE.md\"),\"PACKED_GUIDE_BASELINE_DRIFT\"\n    changes={\"package/package.json\":(json.dumps(p,indent=2,ensure_ascii=False)+\"\\n\").encode(),d:pathlib.Path(\"SDK/client/browser-extension/docs/BUILD_AND_RELEASE.md\").read_bytes()}\n    for name,b in changes.items():c[name]=(c[name][0],b)\n    return c,changes\ndef rename_archive(src,dst):\n    c,_=expected_entries(src)\n    with dst.open(\"wb\") as raw:\n        with gzip.GzipFile(filename=\"\",mode=\"wb\",fileobj=raw,mtime=0) as gz:\n            with tarfile.open(fileobj=gz,mode=\"w\",format=tarfile.PAX_FORMAT) as t:\n                for name,(m,b) in c.items():\n                    m=copy.copy(m)\n                    if b is not None:m.size=len(b)\n                    t.addfile(m,io.BytesIO(b) if b is not None else None)\n    verify_entries(src,dst)\ndef verify_entries(src,dst):\n    c,changes=expected_entries(src);d=contents(dst)\n    assert c.keys()==d.keys()\n    assert all(c[n][1]==d[n][1] and c[n][0].mode==d[n][0].mode and c[n][0].type==d[n][0].type for n in c)\n    assert digest(d[\"package/dist/wasm/licenx_wasm_bg.wasm\"][1])==\"eb8cfeb630edf68bceadde14ed0a96036a001c078e50b5dedc35acae4af6458d\"\n    print(\"NPM_METADATA_ONLY_ENTRY_PARITY_PASS\",len(c),\"changed\",len(changes))\n    return len(c)\ndef manifest(dir):\n    m={}\n    for line in (dir/\"SHA256SUMS\").read_text().splitlines():\n        h,n=line.split(\"  \",1)\n        assert n not in m and pathlib.Path(n).name==n and filehash(dir/n)==h\n        m[n]=h\n    assert set(m)=={p.name for p in dir.iterdir()}-{\"SHA256SUMS\"}\n    return m\ndef unzip(src,dest):\n    dest.mkdir()\n    with zipfile.ZipFile(src) as z:\n        assert len(z.namelist())==len(set(z.namelist()))\n        for i in z.infolist():\n            assert pathlib.Path(i.filename).name==i.filename and \"\\\\\" not in i.filename and not i.is_dir() and not stat.S_ISLNK(i.external_attr>>16)\n            (dest/i.filename).write_bytes(z.read(i))\n    return manifest(dest)\nmode=sys.argv[1]\nif mode==\"--rename-npm-archive\":\n    d=pathlib.Path(os.environ[\"P03_OUT\"]).resolve()\n    assert d.is_relative_to(root) and filehash(d/oldtar)==oldhash\n    rename_archive(d/oldtar,d/newtar)\n    (d/oldtar).unlink()\n    sys.exit(0)\ndelta=git(\"diff\",\"--name-status\",\"--no-renames\",base,\"HEAD\").decode().splitlines()\nif mode==\"--verify-repacked-npm\" and os.environ.get(\"QUALIFIED_HEAD\")==\"ba77b583b86c5a4a29cc21bcf451b5490ee8f449\" and git(\"rev-parse\",\"HEAD\").decode().strip()!=\"ba77b583b86c5a4a29cc21bcf451b5490ee8f449\":\n    qualified=\"ba77b583b86c5a4a29cc21bcf451b5490ee8f449\"\n    assert git(\"rev-parse\",qualified+\"^{tree}\").decode().strip()==\"d8e72420967014c664a0ef77769bd6355f674ad8\"\n    assert subprocess.run([\"git\",\"merge-base\",\"--is-ancestor\",qualified,\"HEAD\"]).returncode==0\n    changed=git(\"diff\",\"--name-status\",\"--no-renames\",qualified,\"HEAD\").decode().splitlines()\n    assert set(changed)=={\"M\\t\"+p for p in [\".github/workflows/sdk-rust-browser-ci.yml\",\".github/workflows/release-rust-browser-sdk.yml\",\"SDK/protocol/tests/artifact-audit.mjs\",\"tsconfig.json\"]},\"EXACT_CONFIGURATION_DESCENDANT_SCOPE\"\n    expected=json.loads(git(\"show\",qualified+\":tsconfig.json\"))\n    assert not any(k in expected for k in (\"include\",\"exclude\",\"files\"))\n    expected[\"exclude\"]=[\"node_modules\",\"bower_components\",\"jspm_packages\",\"SDK/client/browser-extension\"]\n    assert get(pathlib.Path(\"tsconfig.json\"))==expected,\"ROOT_TYPECHECK_BOUNDARY_DRIFT\"\n    assert set(delta)=={\"M\\t\"+p for p in allowed+[\"tsconfig.json\"]},\"EXACT_EIGHT_PATH_SCOPE\"\n    assert int(os.environ[\"QUALIFIED_RUN\"])==47506958453\n    print(\"EXACT_CONFIG_DESCENDANT_ARTIFACT_REUSE_PASS\")\nelse:\n    assert set(delta)=={\"M\\t\"+p for p in allowed},\"EXACT_SEVEN_PATH_SCOPE\"\ncurrent_metadata()\nassert filehash(root/\"qualified.zip\")==ziphash\nprior=root/\"prior-qualified\"\nm=unzip(root/\"qualified.zip\",prior)\nassert all(m[k]==v for k,v in {**fixed,oldtar:oldhash}.items())\np=get(prior/\"provenance.json\")\nassert p[\"source\"][\"commit\"]==\"82f898de3786bea300ff1e1d1157023415daf59e\"\nassert {x[\"name\"]:x[\"sha256\"] for x in p[\"subjects\"]}=={**fixed,oldtar:oldhash}\nassert len(get(prior/\"g12-audit.json\")[\"checks\"])==6 and all(x[\"result\"]==\"PASS\" for x in get(prior/\"g12-audit.json\")[\"checks\"])\nout=root/\"qualified\"\nif mode==\"--repack-npm\":\n    out.mkdir()\n    import shutil\n    for k in m:\n        if k not in (oldtar,\"provenance.json\",\"artifact-inventory.json\"):\n            shutil.copyfile(prior/k,out/k)\n    rename_archive(prior/oldtar,out/newtar)\n    inv=get(prior/\"artifact-inventory.json\")\n    assert isinstance(inv,list)\n    for a in inv:\n        if a[\"name\"]==oldtar:\n            a.update(name=newtar,sha256=filehash(out/newtar),bytes=(out/newtar).stat().st_size)\n    save(out/\"artifact-inventory.json\",inv)\n    receipt={\"source\":os.environ[\"GITHUB_SHA\"],\"tree\":git(\"rev-parse\",\"HEAD^{tree}\").decode().strip(),\"run\":int(os.environ[\"GITHUB_RUN_ID\"]),\"prior\":{\"run\":47496289554,\"artifact\":15922028238,\"zipSha256\":ziphash,\"npmSha256\":oldhash},\"npm\":{\"name\":\"licenx\",\"version\":\"1.0.0\",\"file\":newtar,\"sha256\":filehash(out/newtar)},\"unchanged\":fixed,\"changedEntries\":[\"package/package.json\",\"package/docs/BUILD_AND_RELEASE.md\"],\"note\":\"Historical G12 and SBOM evidence retained; metadata-only derivative, no new runtime build.\"}\n    save(out/\"npm-repack.json\",receipt)\n    prov={\"note\":\"Unsigned metadata-only derivative; original technical provenance retained as historical evidence.\",\"source\":{\"commit\":receipt[\"source\"],\"tree\":receipt[\"tree\"]},\"priorProvenance\":p,\"subjects\":[{\"name\":k,\"sha256\":filehash(out/k),\"bytes\":(out/k).stat().st_size} for k in [*fixed,newtar]],\"npmRepack\":receipt}\n    save(out/\"provenance.json\",prov)\n    (out/\"SHA256SUMS\").write_text(\"\".join(filehash(x)+\"  \"+x.name+\"\\n\" for x in sorted(out.iterdir()) if x.name!=\"SHA256SUMS\"))\nelse:\n    assert mode==\"--verify-repacked-npm\"\n    mm=unzip(root/\"repacked.zip\",out)\n    receipt=get(out/\"npm-repack.json\")\n    assert receipt[\"source\"]==os.environ[\"QUALIFIED_HEAD\"] and receipt[\"run\"]==int(os.environ[\"QUALIFIED_RUN\"])\n    assert receipt[\"tree\"]==git(\"rev-parse\",receipt[\"source\"]+\"^{tree}\").decode().strip()\n    assert receipt[\"npm\"][\"sha256\"]==mm[newtar]\n    assert mm[newtar]==\"c818e5b307e005475bc712e50a852178d9dcda669701d6b08656875c023ee6e2\"\n    assert get(out/\"provenance.json\")[\"priorProvenance\"]==p\n    for k in m:\n        if k not in (oldtar,\"provenance.json\",\"artifact-inventory.json\"):assert mm[k]==m[k]\n    verify_entries(prior/oldtar,out/newtar)\nmm=manifest(out)\nassert all(mm[k]==v for k,v in fixed.items())\nassert oldtar not in mm and newtar in mm\nprint(\"NPM_REPACK_SHA256\",mm[newtar],\"BYTES\",(out/newtar).stat().st_size)\nprint(\"FOUR_ORIGINAL_ARCHIVES_EXACT_PASS\")\n",process.argv[2]],{stdio:"inherit",timeout:120000});
 process.exit(p.status===0?0:1);
}
const archives=["licenx-core-1.0.0.crate","licenx-native-1.0.0.crate","licenx-chrome.zip","licenx-firefox.zip","licenx-1.0.0.tgz"];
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
 assert.equal(npm.lockfileVersion,3);assert.equal(npm.name,"licenx");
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
 for(const [ecosystem,name,url] of [["crates.io","licenx-core","https://crates.io/api/v1/crates/licenx-core"],["crates.io","licenx-native","https://crates.io/api/v1/crates/licenx-native"],["npm","licenx","https://registry.npmjs.org/licenx"]]){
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
