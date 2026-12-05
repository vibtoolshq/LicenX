// Uses the frozen server implementation, not a reimplementation of signing.
import { canonicalJson, signPayload } from '../../../src/server/crypto.ts';
import { generateKeyPairSync, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const fixture=JSON.parse(readFileSync(new URL('./vectors.json',import.meta.url),'utf8'));
const {request:r,server_time:t}=fixture;
for(const v of fixture.canonical_cases) assert.equal(canonicalJson(v.payload),v.canonical);
const binding=createHash('sha256').update(canonicalJson({license_key:r.license_key,hwid:r.hwid,app_name:r.app_name})).digest('hex');
const login={valid:true,status:'active',license_key:r.license_key,hwid:r.hwid,request_app:r.app_name,
  app_id:'app-fixture',app_slug:'fixture',nonce:r.nonce,server_time:t,expires_at:t+3600000,
  tier:'বাংলা café 😀',device_logout_proof:'A'.repeat(43)};
const heartbeat={valid:true,status:'active',nonce:r.nonce,server_time:t+1000,device_logout_proof:'B'.repeat(43)};
const denial={valid:false,code:'DEVICE_UNBOUND',nonce:r.nonce,request_binding:binding,server_time:t+2000};
const snapshot={type:'license.snapshot',version:10,app_id:'app-fixture',license_id:'license-fixture',device_id:'device-fixture',valid:true,server_time:t,keep_login_on_network_error:false};
const event={type:'license.state_changed',event_id:'11',version:11,event_type:'license.changed',
  app_id:'app-fixture',license_id:'license-fixture',device_id:'device-fixture',issued_at:t+1000,expires_at:t+31000};
const cases={login,heartbeat,denial,snapshot,event,
  browser_login:{...login,hwid:fixture.browser_hwid},
  browser_wrong_hwid:{...login,hwid:'HWID-WB-ffffffffffffffffffffffffffffffff'},
  wrong_scope:{...event,device_id:'another-device',version:12,event_id:'12'},
  expired_event:{...event,issued_at:t-60000,expires_at:t-30000},
  stale_snapshot:{...snapshot,version:9},
  wrong_nonce:{...login,nonce:'different-nonce-12345678'},
  wrong_hwid:{...login,hwid:'other-device'},
  wrong_app:{...login,request_app:'other-app'},
  wrong_denial:{...denial,request_binding:'0'.repeat(64)},
  stats:{...login,stats_capability:'C'.repeat(43)}};
const algorithms=fixture.algorithms.map(name=>{
  const pair=name==='ed25519'?generateKeyPairSync('ed25519'):generateKeyPairSync('rsa',{modulusLength:Number(name.slice(3))});
  const public_key=pair.publicKey.export({type:'spki',format:'pem'});
  const privateKey=pair.privateKey.export({type:'pkcs8',format:'pem'});
  const packets=Object.fromEntries(Object.entries(cases).map(([name,payload])=>{
    const canonical=canonicalJson(payload);
    return [name,{payload,canonical,signature:signPayload(canonical,privateKey)}];
  }));
  return {name,public_key,packets};
});
if(!process.argv[2]) throw Error('explicit output path required');
writeFileSync(process.argv[2],JSON.stringify({...fixture,algorithms},null,2));
console.log('VECTOR_CASES='+algorithms.reduce((n,a)=>n+Object.keys(a.packets).length,0));
// No private key is written to disk or logged.
