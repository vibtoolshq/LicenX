import {loadWasm,type WasmBridge} from "./wasm-loader.js";
import {Transport,PATHS,normalizedConfig} from "./transport.js";
import {installationId,scopeId,nonce} from "./identity.js";
import {RecoveryStorage, type RecoveryRecord} from "./storage.js";
import {Serial,monotonic} from "./session.js";
import {extensionApi,LicenXError,code,type Config,type Options,type ExtensionApi,type Status,type Stats,type LogoutOutcome} from "./types.js";

export class Client{
  private queue=new Serial();
  private active:string|null=null;
  private pending=new Map<string,string|undefined>();
  private permissionEpoch=0;
  private storageFailed=false;
  private constructor(private bridge:WasmBridge,private transport:Transport,private storage:RecoveryStorage,
    public readonly deviceIdentity:string){}
  static async create(input:Config,options:Options={},api:ExtensionApi=extensionApi()):Promise<Client>{
    const config=normalizedConfig(input);
    const transport=new Transport(config,api);
    await transport.requirePermission();
    const scope=await scopeId(transport.origin,config.app_name);
    const id=await installationId(api.storage.local,scope);
    const Bridge=await loadWasm();
    let b:WasmBridge;
    try{b=new Bridge(JSON.stringify(config),id);}catch(e){throw new LicenXError(code(e,"CONFIG_INVALID"));}
    const store=await RecoveryStorage.open(api,scope,options.retainSession===true);
    const c=new Client(b,transport,store,id);
    const record=await store.read();
    c.active=record.active;for(const k of record.pending)c.pending.set(k,undefined);
    return c;
  }
  private run<T>(f:()=>Promise<T>):Promise<T>{return this.queue.run(async()=>{try{return await f();}catch(e){throw new LicenXError(code(e));}});}
  private view():Status{return {...JSON.parse(this.bridge.status(monotonic())),pendingRelease:this.pending.size>0} as Status;}
  private async persist():Promise<void>{
    const record:RecoveryRecord={active:this.active,pending:[...this.pending.keys()]};
    try{await this.storage.write(record);this.storageFailed=false;}catch(e){this.storageFailed=true;this.bridge.pause();throw e;}
  }
  invalidatePermission():void{this.permissionEpoch++;this.bridge.pause();}
  private async check(epoch:number):Promise<void>{
    if(epoch!==this.permissionEpoch)throw new LicenXError("PERMISSION_DENIED");
    try{await this.transport.requirePermission();}catch(e){this.bridge.pause();throw e;}
    if(epoch!==this.permissionEpoch)throw new LicenXError("PERMISSION_DENIED");
  }
  private normalizedKey(key:string):string{
    if(typeof key!=="string")throw new LicenXError("CONFIG_INVALID");
    const k=key.trim().toUpperCase();if(!k||k.length>160)throw new LicenXError("CONFIG_INVALID");return k;
  }
  private async stage(key:string,epoch:number):Promise<void>{
    const n=nonce();const reply=await this.transport.post(PATHS.validate,this.bridge.validation_body(key,n,false));
    if(reply.status!==200)throw new LicenXError(reply.status===408?"TIMEOUT":reply.status===429?"RATE_LIMITED":reply.status>=500?"SERVICE_UNAVAILABLE":"AUTH_REJECTED");
    this.bridge.stage_login(key,n,reply.body);await this.check(epoch);
  }
  private async refresh(key:string):Promise<string|undefined>{
    const n=nonce();const reply=await this.transport.post(PATHS.ping,this.bridge.ping_body(key,n));
    return this.bridge.refresh_proof(key,n,reply.status,reply.body)??undefined;
  }
  private async release(key:string,proof?:string):Promise<boolean>{
    for(let attempt=0;attempt<2;attempt++){
      const token=proof??await this.refresh(key);
      if(!token)return false; // independently signed DEVICE_UNBOUND
      const reply=await this.transport.post(PATHS.logout,"{}",token);
      if(this.bridge.release_ok(reply.status,reply.body))return true;
      if(reply.status===403&&attempt===0){proof=undefined;continue;}
      throw new LicenXError("PREVIOUS_SESSION_LOGOUT_FAILED");
    }
    throw new LicenXError("PREVIOUS_SESSION_LOGOUT_FAILED");
  }
  private async reconcile():Promise<boolean>{
    let released=false;
    for(const [key,proof] of this.pending){
      try{released=(await this.release(key,proof))||released;this.pending.delete(key);await this.persist();}
      catch{throw new LicenXError("PREVIOUS_SESSION_LOGOUT_FAILED");}
    }
    return released;
  }
  login(key:string):Promise<void>{return this.run(async()=>{
    const k=this.normalizedKey(key);const epoch=this.permissionEpoch;await this.check(epoch);
    await this.reconcile();
    const previous=this.active;
    // Record uncertain candidate binding before mutation when recovery is opted in.
    if(k!==previous){this.pending.set(k,undefined);await this.persist();}
    try{await this.stage(k,epoch);}catch(e){
      this.bridge.discard_candidate();
      if(k===previous&&code(e)!=="AUTH_REJECTED")this.bridge.pause();
      // A normal authenticated HTTP rejection did not create a binding. Ambiguous
      // failures retain pending cleanup and never activate the candidate.
      if(code(e)==="AUTH_REJECTED"&&k!==previous){this.pending.delete(k);await this.persist();}
      throw e;
    }
    if(previous&&previous!==k){
      try{await this.release(previous,this.bridge.active_proof());}
      catch{
        this.bridge.pause();this.pending.set(k,this.bridge.candidate_proof());
        this.bridge.discard_candidate();
        try{await this.reconcile();}catch{}await this.persist();
        throw new LicenXError("PREVIOUS_SESSION_LOGOUT_FAILED");
      }
    }
    // Persist desired state before granting local authorization. If storage
    // fails, retain UI/cleanup information in RAM and do not grant.
    this.active=k;this.pending.delete(k);
    try{await this.persist();await this.check(epoch);this.bridge.commit_login(monotonic());}
    catch(e){this.bridge.discard_candidate();this.bridge.pause();throw e;}
  });}
  autoLogin(key:string):Promise<void>{return this.login(key);}
  private async recoverInner():Promise<void>{
    const epoch=this.permissionEpoch;await this.check(epoch);
    await this.reconcile();
    if(!this.active)return;
    // Never rebind a previously unlinked device just from a saved UI hint.
    // Require signed active heartbeat before obtaining the full login payload.
    try{
      const proof=await this.refresh(this.active);
      if(!proof){this.active=null;this.bridge.clear();await this.persist();return;}
      await this.stage(this.active,epoch);await this.persist();await this.check(epoch);
      this.bridge.commit_login(monotonic());
    }catch(e){
      this.bridge.discard_candidate();this.bridge.pause();
      if(code(e)==="LICENSE_TERMINATED"){this.active=null;this.bridge.clear();await this.persist();}
      throw e;
    }
  }
  recover():Promise<void>{return this.run(()=>this.recoverInner());}
  private async pingInner():Promise<void>{
    if(!this.active)throw new LicenXError("NOT_AUTHORIZED");
    if(!this.view().hasLoginSession){await this.recoverInner();return;}
    const epoch=this.permissionEpoch;
    try{
      await this.check(epoch);const n=nonce();const r=await this.transport.post(PATHS.ping,this.bridge.ping_body(this.active,n));
      await this.check(epoch);this.bridge.heartbeat(this.active,n,r.status,r.body,monotonic());
    }catch(e){
      const c=code(e);
      if(c==="LICENSE_TERMINATED"){this.active=null;this.bridge.clear();await this.persist();}
      else if(["TIMEOUT","RATE_LIMITED","SERVICE_UNAVAILABLE"].includes(c)){
        try{this.bridge.failed(c,monotonic());}catch{}
      }else this.bridge.pause();
      throw e;
    }
  }
  ping():Promise<void>{return this.run(()=>this.pingInner());}
  tick():Promise<void>{return this.run(async()=>{if(this.active){await this.pingInner();}else if(this.pending.size){await this.reconcile();}});}
  status():Promise<Status>{return this.run(async()=>{
    try{await this.check(this.permissionEpoch);}catch{return {...this.view(),authorized:false,tier:null};}
    if(this.active&&!this.storageFailed&&!this.view().authorized)try{await this.pingInner();}catch{}
    const v=this.view();return this.storageFailed?{...v,authorized:false,tier:null,state:"PausedUnverified"}:v;
  });}
  async isAuthenticated():Promise<boolean>{return (await this.status()).authorized;}
  async isValid():Promise<boolean>{return this.isAuthenticated();}
  async hasLoginSession():Promise<boolean>{return (await this.status()).hasLoginSession;}
  logout():Promise<LogoutOutcome>{return this.run(async()=>{
    if(this.active)this.pending.set(this.active,this.bridge.active_proof());
    this.active=null;this.bridge.clear();
    try{await this.persist();}catch{return "RemoteUnconfirmed";}
    if(!this.pending.size)return "AlreadyLoggedOut";
    try{return await this.reconcile()?"Released":"AlreadyLoggedOut";}catch{return "RemoteUnconfirmed";}
  });}
  reportStats(stats:Stats):Promise<void>{return this.run(async()=>{
    const epoch=this.permissionEpoch;await this.check(epoch);
    if(!this.active||!this.view().authorized||this.storageFailed)throw new LicenXError("NOT_AUTHORIZED");
    const body=this.bridge.stats_body(JSON.stringify(stats));const n=nonce();
    const r=await this.transport.post(PATHS.validate,this.bridge.validation_body(this.active,n,true));
    if(r.status!==200)throw new LicenXError("STATS_UNAVAILABLE");
    const cap=this.bridge.stats_capability(this.active,n,r.body);
    await this.check(epoch);const reply=await this.transport.post(PATHS.stats,body,cap);
    if(reply.status!==202)throw new LicenXError("STATS_UNAVAILABLE");
  });}
}
