import {Client} from "./client.js";
import {parseMessage} from "./messaging.js";
import {extensionApi,code,type Config,type Options,type ExtensionApi} from "./types.js";
export function registerBackground(config:Config,options:Options={},popupPath="popup.html",api:ExtensionApi=extensionApi()):void{
  let client:Client|undefined;let loading:Promise<Client>|undefined;
  const alarm="licenx.signed-heartbeat";
  const boot=()=>loading??=(async()=>{
    const c=await Client.create(config,options,api);client=c;
    try{await c.recover();}catch{} // status stays fail-closed until fresh proof
    return c;
  })().catch(e=>{loading=undefined;throw e;});
  const schedule=async()=>{try{if(!api.alarms.get||!await api.alarms.get(alarm))await api.alarms.create(alarm,{periodInMinutes:Math.max(1,(config.ping_interval_seconds??1200)/60)});}catch{client?.invalidatePermission();}};
  const wake=()=>{void schedule();void boot().catch(()=>{});};
  // Register listeners synchronously; MV3 event delivery must not wait for WASM.
  api.runtime.onStartup.addListener(wake);
  api.runtime.onInstalled.addListener(wake);
  api.alarms.onAlarm.addListener(a=>{if(a.name===alarm)void boot().then(c=>c.tick()).catch(()=>{}).finally(()=>{void schedule();});});
  api.permissions.onRemoved.addListener(()=>{client?.invalidatePermission();});
  api.runtime.onMessage.addListener((raw,sender,respond)=>{
    let message;
    try{message=parseMessage(raw,sender,api.runtime.id,api.runtime.getURL(popupPath));}
    catch(e){respond({ok:false,code:code(e,"MESSAGE_DENIED")});return false;}
    void (async()=>{
      try{
        const c=await boot();
        switch(message.action){
          case "login":await c.login(message.key);break;
          case "ping":await c.ping();break;
          case "logout":respond({ok:true,outcome:await c.logout(),status:await c.status()});return;
          case "reportStats":await c.reportStats(message.stats);break;
          case "status":break;
        }
        respond({ok:true,status:await c.status()});
      }catch(e){respond({ok:false,code:code(e,"INITIALIZATION_FAILED")});}
    })();
    return true;
  });
  wake();
}
