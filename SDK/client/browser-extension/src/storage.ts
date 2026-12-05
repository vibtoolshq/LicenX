import {LicenXError,type StorageArea,type ExtensionApi} from "./types.js";
export interface RecoveryRecord { active:string|null; pending:string[] }
export const emptyRecord=():RecoveryRecord=>({active:null,pending:[]});
function validKey(k:unknown):k is string{return typeof k==="string"&&k.length>0&&k.length<=160&&k===k.trim();}
export class RecoveryStorage {
  private constructor(private area:StorageArea|undefined,private key:string){}
  static async open(api:ExtensionApi,scope:string,retain:boolean):Promise<RecoveryStorage>{
    const key="licenx.recovery."+scope;
    const area=api.storage.session;
    // Firefox storage.session is restricted to trusted extension contexts by default.
    // Chrome exposes setAccessLevel; explicitly enforce the restricted level.
    try{
      if(retain&&!area)throw new Error("storage.session missing");
      if(area?.setAccessLevel)await area.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
      if(!retain&&area)await area.remove(key);
      return new RecoveryStorage(retain?area:undefined,key);
    }catch{throw new LicenXError("STORAGE_UNAVAILABLE");}
  }
  async read():Promise<RecoveryRecord>{
    if(!this.area)return emptyRecord();
    try{
      const v=(await this.area.get(this.key))[this.key] as RecoveryRecord|undefined;
      if(v===undefined)return emptyRecord();
      if(!v||Object.keys(v).sort().join(",")!=="active,pending"||!(v.active===null||validKey(v.active))||
        !Array.isArray(v.pending)||v.pending.length>4||!v.pending.every(validKey))throw new Error("record invalid");
      return {active:v.active,pending:[...new Set(v.pending)]};
    }catch{throw new LicenXError("STORAGE_UNAVAILABLE");}
  }
  async write(v:RecoveryRecord):Promise<void>{
    if(!this.area)return;
    try{
      if(v.active===null&&v.pending.length===0)await this.area.remove(this.key);
      else await this.area.set({[this.key]:{active:v.active,pending:[...v.pending]}});
    }catch{throw new LicenXError("STORAGE_UNAVAILABLE");}
  }
}
