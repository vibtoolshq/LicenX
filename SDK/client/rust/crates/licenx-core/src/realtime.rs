use crate::{crypto::TrustedKey, protocol::{get_str,get_time}, Error, Result};
use serde_json::Value;
pub struct RealtimeCursor { app:String, identity:Option<(String,String)>, version:Option<u64>, keep_login:bool }
impl RealtimeCursor {
    pub fn new(app: &str) -> Self { Self { app:app.into(), identity:None, version:None, keep_login:false } }
    pub fn snapshot(&mut self, key:&TrustedKey, raw:&[u8], server_now:u64) -> Result<()> {
        let v=key.verified_object(raw)?;
        let version=v.get("version").and_then(Value::as_u64).ok_or(Error::RealtimeProof)?;
        let identity=(get_str(&v,"license_id")?.to_owned(),get_str(&v,"device_id")?.to_owned());
        if get_str(&v,"type")? != "license.snapshot" || v.get("valid").and_then(Value::as_bool)!=Some(true)
            || get_str(&v,"app_id")? != self.app || identity.0.is_empty() || identity.1.is_empty()
            || get_time(&v,"server_time")?.abs_diff(server_now)>300_000
            || self.identity.as_ref().is_some_and(|i| i!=&identity)
            || self.version.is_some_and(|n| version<n) { return Err(Error::RealtimeProof); }
        self.keep_login=v.get("keep_login_on_network_error").and_then(Value::as_bool).ok_or(Error::RealtimeProof)?;
        self.identity=Some(identity); self.version=Some(version); Ok(())
    }
    pub fn keep_login_hint(&self)->bool { self.keep_login }
    pub fn event(&mut self,key:&TrustedKey,raw:&[u8],now:u64)->Result<bool> {
        let v=key.verified_object(raw)?;
        let (license,device)=self.identity.as_ref().ok_or(Error::RealtimeProof)?;
        let version=v.get("version").and_then(Value::as_u64).ok_or(Error::RealtimeProof)?;
        let issued=get_time(&v,"issued_at")?; let expiry=get_time(&v,"expires_at")?;
        if get_str(&v,"type")? != "license.state_changed" || get_str(&v,"event_id")? != version.to_string()
            || expiry<=now || expiry<=issued || expiry-issued>60_000 || issued>now.saturating_add(300_000) {
            return Err(Error::RealtimeProof);
        }
        let mut scoped=false;
        for (field,expected) in [("app_id",&self.app),("license_id",license),("device_id",device)] {
            match v.get(field) {
                None|Some(Value::Null)=>{},
                Some(Value::String(s)) if s==expected => scoped=true,
                _=>return Err(Error::RealtimeProof),
            }
        }
        if !scoped { return Err(Error::RealtimeProof); }
        if self.version.is_some_and(|x| version<=x) { return Ok(false); }
        self.version=Some(version); Ok(true)
    }
}
