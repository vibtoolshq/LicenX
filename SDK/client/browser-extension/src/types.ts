export interface Config {
  server_url:string; public_key_pem:string; app_name:string; app_version:string;
  ping_interval_seconds?:number; offline_grace_seconds?:number; request_timeout_seconds?:number; useWebSocket?:boolean;
}
export interface Options { retainSession?:boolean }
export type State = "LoggedOut"|"Online"|"HttpFallback"|"OfflineGrace"|"PausedUnverified";
export interface Status { authorized:boolean; hasLoginSession:boolean; state:State; tier:string|null; pendingRelease:boolean }
export type LogoutOutcome = "Released"|"AlreadyLoggedOut"|"RemoteUnconfirmed";
export type StatValue = string|number|boolean|null;
export type Stats = Record<string,StatValue>;
export interface StorageArea {
  get(key:string):Promise<Record<string,unknown>>;
  set(items:Record<string,unknown>):Promise<void>;
  remove(key:string):Promise<void>;
  setAccessLevel?(details:{accessLevel:"TRUSTED_CONTEXTS"}):Promise<void>;
}
type Listener<T extends unknown[]> = { addListener(fn:(...args:T)=>unknown):void };
export interface Sender { id?:string; url?:string; origin?:string; tab?:unknown }
export interface ExtensionApi {
  storage:{local:StorageArea;session?:StorageArea};
  permissions:{contains(p:{origins:string[]}):Promise<boolean>;onRemoved:Listener<[unknown]>;onAdded?:Listener<[unknown]>};
  runtime:{id:string;getURL(path:string):string;onMessage:Listener<[unknown,Sender,(reply:unknown)=>void]>;
    onStartup:Listener<[]>;onInstalled:Listener<[unknown]>};
  alarms:{get?(name:string):Promise<{name:string;periodInMinutes?:number}|undefined>;create(name:string,info:{periodInMinutes?:number;delayInMinutes?:number}):void|Promise<void>;
    onAlarm:Listener<[{name:string}]>};
}
export function extensionApi():ExtensionApi {
  const g=globalThis as unknown as {browser?:ExtensionApi;chrome?:ExtensionApi};
  const api=g.browser??g.chrome;
  if(!api?.storage?.local||!api.permissions||!api.runtime||!api.alarms)throw new Error("INITIALIZATION_FAILED");
  return api;
}
export const CODES = [
 "CONFIG_INVALID","IDENTITY_UNAVAILABLE","INVALID_RESPONSE","SIGNATURE_FAILED","VALIDATION_BINDING_FAILED",
 "AUTH_REJECTED","DENIAL_UNVERIFIED","LICENSE_TERMINATED","TIMEOUT","SERVER_UNREACHABLE","TLS_OR_TRANSPORT_UNVERIFIED",
 "SERVICE_UNAVAILABLE","RATE_LIMITED","NOT_AUTHORIZED","SESSION_CHANGED","PREVIOUS_SESSION_LOGOUT_FAILED","INVALID_LOGOUT_PROOF",
 "INVALID_STATS","STATS_UNAVAILABLE","RANDOM_UNAVAILABLE","UNSUPPORTED_TRANSPORT","STORAGE_UNAVAILABLE","PERMISSION_DENIED",
 "INITIALIZATION_FAILED","MESSAGE_DENIED"
] as const;
export type ErrorCode=typeof CODES[number];
export function code(error:unknown,fallback:ErrorCode="INVALID_RESPONSE"):ErrorCode {
  const value=typeof error==="string"?error:error instanceof Error?error.message:"";
  return CODES.includes(value as ErrorCode)?value as ErrorCode:fallback;
}
export class LicenXError extends Error {
  constructor(public readonly code:ErrorCode){super(code);this.name="LicenXError";}
}
