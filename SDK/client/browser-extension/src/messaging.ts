import {LicenXError,type Sender,type Stats} from "./types.js";
export type Message={action:"status"|"ping"|"logout"}|{action:"login";key:string}|{action:"reportStats";stats:Stats};
export function parseMessage(raw:unknown,sender:Sender,id:string,popup:string):Message{
  if(sender.id!==id||sender.url!==popup||!raw||typeof raw!=="object"||Array.isArray(raw))throw new LicenXError("MESSAGE_DENIED");
  const o=raw as Record<string,unknown>;const keys=Object.keys(o).sort().join(",");
  if(keys==="action"&&(o.action==="status"||o.action==="ping"||o.action==="logout"))return {action:o.action};
  if(keys==="action,key"&&o.action==="login"&&typeof o.key==="string"&&o.key.length<=160&&o.key.trim())return {action:"login",key:o.key};
  if(keys==="action,stats"&&o.action==="reportStats"&&o.stats&&typeof o.stats==="object"&&!Array.isArray(o.stats)){
    const st=o.stats as Stats;if(Object.keys(st).length<=40&&Object.values(st).every(v=>v===null||["string","boolean","number"].includes(typeof v)))return {action:"reportStats",stats:st};
  }
  throw new LicenXError("MESSAGE_DENIED");
}
