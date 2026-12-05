//! Browser adapter for the accepted core. No network, storage or JS trust fallback.
use licenx_core::{canonical::parse_flat, crypto::TrustedKey, policy::Policy,
    protocol::{self, Request, VerifiedLogin}, session::Session, stats::validate_stats, Config, Error};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;

fn err(e: Error) -> JsValue { JsValue::from_str(&e.to_string()) }
fn now(n: f64) -> Result<u64, JsValue> {
    if n.is_finite() && (0.0..=9_007_199_254_740_991.0).contains(&n) { Ok(n.floor() as u64) }
    else { Err(err(Error::InvalidResponse)) }
}
fn text(v: &Value) -> Result<String, JsValue> { serde_json::to_string(v).map_err(|_| err(Error::InvalidResponse)) }

#[wasm_bindgen]
pub struct Bridge {
    config: Config,
    hwid: String,
    key: TrustedKey,
    session: Session,
    candidate: Option<VerifiedLogin>,
}
impl Bridge {
    fn req(&self, key: &str, nonce: &str) -> Result<Request, JsValue> {
        Request::new(key, &self.hwid, &self.config.app_name, nonce.into()).map_err(err)
    }
}
#[wasm_bindgen]
impl Bridge {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str, hwid: &str) -> Result<Bridge, JsValue> {
        let config=Config::from_json(config).map_err(err)?;
        if config.use_websocket { return Err(JsValue::from_str("UNSUPPORTED_TRANSPORT")); }
        if hwid.len()!=40 || !hwid.starts_with("HWID-WB-") || !hwid[8..].bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(err(Error::IdentityUnavailable));
        }
        let key=TrustedKey::from_pem(&config.public_key_pem).map_err(err)?;
        let session=Session::new(Policy::from_config(&config));
        Ok(Self{config,hwid:hwid.into(),key,session,candidate:None})
    }
    pub fn validation_body(&self,key:&str,nonce:&str,stats:bool)->Result<String,JsValue>{
        let mut body=self.req(key,nonce)?.validate_body(&self.config.app_version,stats);
        body["device_name"]=json!("Browser Extension");
        body["os_info"]=json!("Browser WASM");
        text(&body)
    }
    pub fn ping_body(&self,key:&str,nonce:&str)->Result<String,JsValue>{
        text(&self.req(key,nonce)?.ping_body())
    }
    pub fn stage_login(&mut self,key:&str,nonce:&str,raw:&[u8])->Result<(),JsValue>{
        self.candidate=None;
        self.candidate=Some(protocol::verify_login(raw,&self.req(key,nonce)?,&self.key).map_err(err)?);
        Ok(())
    }
    pub fn commit_login(&mut self,t:f64)->Result<(),JsValue>{
        let t=now(t)?;
        let candidate=self.candidate.take().ok_or_else(||err(Error::NotAuthorized))?;
        self.session.accept_login(candidate,t);
        Ok(())
    }
    pub fn discard_candidate(&mut self){self.candidate=None;}
    pub fn active_proof(&self)->Option<String>{self.session.login()?.release_proof().map(str::to_owned)}
    pub fn candidate_proof(&self)->Option<String>{self.candidate.as_ref()?.release_proof().map(str::to_owned)}
    pub fn heartbeat(&mut self,key:&str,nonce:&str,status:u16,raw:&[u8],t:f64)->Result<(),JsValue>{
        let t=now(t)?;
        if self.session.login().map(|x|x.license_key())!=Some(self.req(key,nonce)?.key.as_str()){
            return Err(err(Error::SessionChanged));
        }
        let gen=self.session.generation();
        match protocol::verify_heartbeat(status,raw,&self.req(key,nonce)?,&self.key){
            Ok(proof)=>self.session.heartbeat(gen,proof,t).map_err(err),
            Err(e)=>self.session.failed(gen,e,t).map_err(err),
        }
    }
    // Independently verify a refresh for a pending release or worker restart.
    // None means a *signed* DEVICE_UNBOUND, never an unsigned 403.
    pub fn refresh_proof(&self,key:&str,nonce:&str,status:u16,raw:&[u8])->Result<Option<String>,JsValue>{
        let r=self.req(key,nonce)?;
        if protocol::verified_denial_code(status,raw,&r,&self.key).as_deref()==Ok("DEVICE_UNBOUND"){return Ok(None);}
        let h=protocol::verify_heartbeat(status,raw,&r,&self.key).map_err(err)?;
        h.release_proof().map(|s|Some(s.to_owned())).ok_or_else(||err(Error::LogoutProof))
    }
    pub fn stats_body(&self,raw:&str)->Result<String,JsValue>{
        let v:Value=serde_json::from_str(raw).map_err(|_|err(Error::InvalidStats))?;
        validate_stats(&v).map_err(err)?;
        text(&json!({"stats":v}))
    }
    pub fn stats_capability(&self,key:&str,nonce:&str,raw:&[u8])->Result<String,JsValue>{
        protocol::verify_stats(raw,&self.req(key,nonce)?,&self.key).map(|v|v.to_string()).map_err(err)
    }
    pub fn release_ok(&self,status:u16,raw:&[u8])->bool{
        status==200 && parse_flat(raw).ok().and_then(|v|v.get("success").and_then(Value::as_bool))==Some(true)
    }
    pub fn pause(&mut self){let _=self.session.pause(self.session.generation());}
    pub fn failed(&mut self,code:&str,t:f64)->Result<(),JsValue>{
        let e=match code{"TIMEOUT"=>Error::Timeout,"RATE_LIMITED"=>Error::RateLimited,
            "SERVICE_UNAVAILABLE"=>Error::ServiceUnavailable,_=>Error::TransportUnverified};
        self.session.failed(self.session.generation(),e,now(t)?).map_err(err)
    }
    pub fn clear(&mut self){self.session.clear();self.candidate=None;}
    pub fn status(&self,t:f64)->Result<String,JsValue>{
        let t=now(t)?;
        let authorized=self.session.can_authorize(t);
        text(&json!({"authorized":authorized,"hasLoginSession":self.session.has_login_session(),
            "state":format!("{:?}",self.session.state(t)),
            "tier":if authorized {self.session.login().map(|l|l.tier())}else{None}}))
    }
}
