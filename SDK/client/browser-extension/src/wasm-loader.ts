import init,{Bridge} from "../dist/wasm/licenx_wasm.js";
import {LicenXError} from "./types.js";
let initialized:Promise<unknown>|undefined;
export async function loadWasm():Promise<typeof Bridge>{
  // Static local module and same-package binary; no remote URL, eval or JS fallback.
  initialized??=init({module_or_path:new URL("./wasm/licenx_wasm_bg.wasm",import.meta.url)});
  try{await initialized;return Bridge;}catch{throw new LicenXError("INITIALIZATION_FAILED");}
}
export type WasmBridge=Bridge;
