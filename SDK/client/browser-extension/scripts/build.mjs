import {spawnSync} from "node:child_process";
import {readFileSync,rmSync,mkdirSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {gzipSync} from "node:zlib";
import {createHash} from "node:crypto";
const root=fileURLToPath(new URL("../",import.meta.url));
const rust=fileURLToPath(new URL("../../rust/",import.meta.url));
function run(cmd,args,cwd=root){
 const p=spawnSync(cmd,args,{cwd,stdio:"inherit",shell:false});
 if(p.status!==0)throw Error(cmd+" failed");
}
const version=spawnSync("wasm-bindgen",["--version"],{encoding:"utf8"});
if(version.status!==0||version.stdout.trim()!=="wasm-bindgen 0.2.130")throw Error("matching wasm-bindgen CLI required");
rmSync(join(root,"dist"),{recursive:true,force:true});mkdirSync(join(root,"dist","wasm"),{recursive:true});
run("cargo",["+1.93.0","build","-p","licenx-wasm","--target","wasm32-unknown-unknown","--profile","wasm-release","--locked"],rust);
run("wasm-bindgen",["--target","web","--out-dir",join(root,"dist","wasm"),join(rust,"target","wasm32-unknown-unknown","wasm-release","licenx_wasm.wasm")]);
run(process.execPath,[join(root,"node_modules","typescript","bin","tsc"),"-p","tsconfig.json"]);
const bytes=readFileSync(join(root,"dist","wasm","licenx_wasm_bg.wasm"));
const info={rawBytes:bytes.length,gzipBytes:gzipSync(bytes,{level:9}).length,sha256:createHash("sha256").update(bytes).digest("hex"),targetGzipBytes:512000,toolchain:"1.93.0",wasmBindgen:"0.2.130"};
writeFileSync(join(root,"dist","build-info.json"),JSON.stringify(info,null,2)+"\n");
console.log("WASM_BUILD_INFO="+JSON.stringify(info));
