import {cpSync,mkdirSync,rmSync,readFileSync,readdirSync,writeFileSync,statSync} from "node:fs";
import {join,relative} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
const root=fileURLToPath(new URL("../",import.meta.url)),out=join(root,"pkg");
rmSync(out,{recursive:true,force:true});mkdirSync(out,{recursive:true});
if(process.env.P03_CI==="1"){
 const notices=join(process.env.P03_OUT??"","THIRD_PARTY_NOTICES.txt");
 cpSync(notices,join(root,"dist","THIRD_PARTY_NOTICES.txt"));
}
function run(cmd,args,cwd){const p=spawnSync(cmd,args,{cwd,stdio:"inherit",shell:false});if(p.status!==0)throw Error(cmd+" failed");}
function walk(dir){return readdirSync(dir).flatMap(n=>{const p=join(dir,n);return statSync(p).isDirectory()?walk(p):[p];});}
for(const browser of ["chrome","firefox"]){
 const dst=join(out,browser);cpSync(join(root,"examples",browser),dst,{recursive:true});
 cpSync(join(root,"dist"),join(dst,"dist"),{recursive:true});
 cpSync(join(root,"LICENSE"),join(dst,"LICENSE"));
 const m=JSON.parse(readFileSync(join(dst,"manifest.json"),"utf8"));
 if(m.manifest_version!==3||m.host_permissions.length!==1||m.host_permissions[0]!=="https://license.example.invalid/*"||m.content_scripts||m.externally_connectable)throw Error("manifest scope");
 run("zip",["-q","-r",join(out,"licenx-"+browser+".zip"),"."],dst);
}
run("npm",["pack","--ignore-scripts","--pack-destination",out],root);
const artifacts=readdirSync(out).filter(n=>n.endsWith(".zip")||n.endsWith(".tgz")).sort();
if(artifacts.length!==3)throw Error("missing packages");
const sums=artifacts.map(n=>createHash("sha256").update(readFileSync(join(out,n))).digest("hex")+"  "+n).join("\n")+"\n";
writeFileSync(join(out,"SHA256SUMS"),sums);console.log(sums);
