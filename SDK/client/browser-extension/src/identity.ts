import {LicenXError,type StorageArea} from "./types.js";
export async function scopeId(origin:string,app:string):Promise<string>{
  const b=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([origin,app])));
  return Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
}
export async function installationId(local:StorageArea,scope:string):Promise<string>{
  const key="licenx.identity."+scope;
  try{
    if(local.setAccessLevel)await local.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
    const record=await local.get(key);
    const old=record[key];
    if(typeof old==="string"&&/^HWID-WB-[0-9a-f]{32}$/.test(old))return old;
    // Corrupt identity is not silently replaced (could consume a second slot).
    if(old!==undefined)throw new Error("corrupt identity");
    const id="HWID-WB-"+Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,"0")).join("");
    await local.set({[key]:id});
    if((await local.get(key))[key]!==id)throw new Error("storage verification");
    return id;
  }catch{throw new LicenXError("STORAGE_UNAVAILABLE");}
}
export function nonce():string {
  try{return Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");}
  catch{throw new LicenXError("RANDOM_UNAVAILABLE");}
}
