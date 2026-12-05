// Run only in the authorized disposable GitHub-hosted qualification.
import {spawnSync} from "node:child_process";
import {readFileSync,writeFileSync,mkdirSync,cpSync,readdirSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
if(process.env.GITHUB_ACTIONS!=="true"||process.env.P03_CI!=="1")throw Error("CI_ONLY");
const out=resolve(process.env.P03_OUT??"");
if(!out.startsWith(resolve(process.env.RUNNER_TEMP)+"/"))throw Error("TEMP_ONLY");
mkdirSync(out,{recursive:true});
function run(cmd,args,cwd=root){
 const p=spawnSync(cmd,args,{cwd,encoding:"utf8",maxBuffer:64*1024*1024,stdio:["ignore","pipe","inherit"]});
 if(p.status!==0)throw Error(cmd+" failed: "+p.status);
 return p.stdout;
}
run("cargo",["+1.93.0","package","-p","licenx-core","-p","licenx-native","--locked","--allow-dirty"]);
for(const name of ["licenx-core","licenx-native"]){
 const file=name+"-1.0.0.crate";cpSync(join(root,"target/package",file),join(out,file));
}
const meta=JSON.parse(run("cargo",["+1.93.0","metadata","--locked","--format-version","1"]));
const wasm=JSON.parse(run("cargo",["+1.93.0","metadata","--locked","--format-version","1","--filter-platform","wasm32-unknown-unknown"]));
const nodes=new Map(wasm.resolve.nodes.map(n=>[n.id,n]));
const pkgs=new Map(wasm.packages.map(p=>[p.id,p]));
const closure=new Set();
function visit(id){if(closure.has(id))return;closure.add(id);for(const d of nodes.get(id)?.deps??[])if(d.dep_kinds.some(k=>k.kind===null))visit(d.pkg);}
visit(wasm.packages.find(p=>p.name==="licenx-wasm"&&!p.source).id);
const selected=[...closure].map(id=>pkgs.get(id)).filter(p=>p.source).sort((a,b)=>a.name.localeCompare(b.name)||a.version.localeCompare(b.version));
const notices=[],missing=[];
for(const p of selected){
 if(!p.source.startsWith("registry+"))throw Error("UNEXPECTED_DEPENDENCY_SOURCE");
 const folder=resolve(p.manifest_path,"..");
 const names=new Set(readdirSync(folder).filter(n=>/^(?:licen[cs]e|notice|copying|copyright)(?:[._-].*|)$/i.test(n)));
 if(p.license_file)names.add(p.license_file);
 const texts=[];
 for(const n of names){try{const path=resolve(folder,n);if(!path.startsWith(folder+"/"))throw Error("LICENSE_PATH");const data=readFileSync(path,"utf8");if(data.trim())texts.push(n+"\n"+data);}catch{}}
 if(!texts.length)missing.push(p.name+"@"+p.version);
 notices.push("===== "+p.name+" "+p.version+" | "+(p.license??p.license_file??"UNKNOWN")+" =====\n"+texts.join("\n\n"));
}
writeFileSync(join(out,"THIRD_PARTY_NOTICES.txt"),"LicenX WASM dependency notices (conservative normal dependency closure)\n\n"+notices.join("\n\n")+"\n");
writeFileSync(join(out,"rust-metadata.json"),JSON.stringify(meta.packages.map(p=>({name:p.name,version:p.version,source:p.source,license:p.license,license_file:p.license_file})),null,2)+"\n");
writeFileSync(join(out,"wasm-license-review.json"),JSON.stringify({components:selected.map(p=>({name:p.name,version:p.version,license:p.license,license_file:p.license_file})),missingNotices:missing},null,2)+"\n");
console.log("RUST_CRATE_PACKAGES=2 WASM_NOTICE_COMPONENTS="+selected.length+" MISSING_NOTICES="+missing.length);
