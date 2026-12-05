import {LicenXError,type Config,type ExtensionApi} from "./types.js";
export const PATHS={validate:"/api/v1/license/validate",ping:"/api/v1/license/ping",logout:"/api/v2/license/logout",stats:"/api/v1/device/stats"} as const;
type Path=typeof PATHS[keyof typeof PATHS];
export interface Reply {status:number;body:Uint8Array}
const LIMIT=64*1024;
export function normalizedConfig(input:Config):Config{
  if(!input||typeof input.server_url!=="string")throw new LicenXError("CONFIG_INVALID");
  if(input.useWebSocket===true)throw new LicenXError("UNSUPPORTED_TRANSPORT");
  try{
    const u=new URL(input.server_url.trim().replace(/\/+$/,"").replace(/\/api$/,""));
    if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash||u.pathname!=="/"||!u.hostname)throw new Error();
    if(typeof input.app_name!=="string"||typeof input.app_version!=="string")throw new Error();
    return {...input,server_url:u.origin,app_name:input.app_name.trim(),app_version:input.app_version.trim()};
  }catch{throw new LicenXError("CONFIG_INVALID");}
}
export class Transport{
  readonly origin:string;
  readonly permission:string;
  constructor(private config:Config,private api:ExtensionApi){
    const u=new URL(config.server_url);
    this.origin=u.origin;
    // Match patterns scope host; Fetch additionally pins exact scheme/port/origin.
    this.permission="https://"+u.hostname+"/*";
  }
  async requirePermission():Promise<void>{
    try{if(await this.api.permissions.contains({origins:[this.permission]}))return;}catch{}
    throw new LicenXError("PERMISSION_DENIED");
  }
  async post(path:Path,body:string,bearer?:string):Promise<Reply>{
    if(!Object.values(PATHS).includes(path))throw new LicenXError("CONFIG_INVALID");
    await this.requirePermission();
    const controller=new AbortController();
    const seconds=this.config.request_timeout_seconds??10;
    const timer=setTimeout(()=>controller.abort(),1000*(path===PATHS.ping?Math.min(seconds,20):seconds));
    try{
      const headers:Record<string,string>={"Content-Type":"application/json"};
      if(bearer)headers.Authorization="Bearer "+bearer;
      const response=await fetch(this.origin+path,{method:"POST",headers,body,signal:controller.signal,
        credentials:"omit",redirect:"error",cache:"no-store",referrerPolicy:"no-referrer"});
      if(response.redirected||response.url!==this.origin+path)throw new LicenXError("INVALID_RESPONSE");
      if(Number(response.headers.get("content-length"))>LIMIT)throw new LicenXError("INVALID_RESPONSE");
      const reader=response.body?.getReader();const parts:Uint8Array[]=[];let length=0;
      if(reader)try{for(;;){const next=await reader.read();if(next.done)break;length+=next.value.length;
        if(length>LIMIT){await reader.cancel();throw new LicenXError("INVALID_RESPONSE");}parts.push(next.value);}}finally{reader.releaseLock();}
      const bytes=new Uint8Array(length);let offset=0;
      for(const p of parts){bytes.set(p,offset);offset+=p.length;}
      await this.requirePermission();
      return {status:response.status,body:bytes};
    }catch(e){
      if(e instanceof LicenXError)throw e;
      // Browser Fetch cannot reliably distinguish network/CORS/TLS. No grace on ambiguity.
      throw new LicenXError(controller.signal.aborted?"TIMEOUT":"TLS_OR_TRANSPORT_UNVERIFIED");
    }finally{clearTimeout(timer);}
  }
}
