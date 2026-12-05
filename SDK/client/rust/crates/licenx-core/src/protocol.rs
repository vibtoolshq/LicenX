use crate::{canonical::{canonical_bytes, parse_flat, MAX_SAFE}, crypto::TrustedKey, Error, Result};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

pub const VALIDATE: &str = "/api/v1/license/validate";
pub const PING: &str = "/api/v1/license/ping";
pub const LOGOUT: &str = "/api/v2/license/logout";
pub const TICKET: &str = "/api/v1/realtime/ticket";
pub const STATS: &str = "/api/v1/device/stats";

pub struct Request {
    pub key: Zeroizing<String>,
    pub hwid: String,
    pub app: String,
    pub nonce: String,
}
impl Request {
    pub fn new(key: &str, hwid: &str, app: &str, nonce: String) -> Result<Self> {
        let key = key.trim().to_uppercase();
        if key.is_empty() || key.len() > 160 || hwid.trim() != hwid || hwid.is_empty() || hwid.len() > 256
            || app.trim() != app || app.is_empty() || app.len() > 128 || !(16..=128).contains(&nonce.len())
            || !nonce.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            return Err(Error::ConfigInvalid);
        }
        Ok(Self { key: Zeroizing::new(key), hwid: hwid.into(), app: app.into(), nonce })
    }
    pub fn validate_body(&self, version: &str, stats: bool) -> Value {
        let mut body = json!({"license_key": self.key.as_str(), "hwid":self.hwid, "app_name":self.app,
            "app_version":version, "device_name":"Rust Client", "os_info":"Native Rust", "nonce":self.nonce});
        if stats { body["stats_capability_version"] = json!(1); }
        else { body["logout_proof_version"] = json!(2); }
        body
    }
    pub fn ping_body(&self) -> Value {
        json!({"license_key":self.key.as_str(),"hwid":self.hwid,"app_name":self.app,"nonce":self.nonce,"logout_proof_version":2})
    }
    pub fn binding(&self) -> Result<String> {
        let b = json!({"license_key":self.key.as_str(),"hwid":self.hwid,"app_name":self.app});
        Ok(format!("{:x}", Sha256::digest(canonical_bytes(b.as_object().ok_or(Error::InvalidResponse)?)?)))
    }
}
pub struct VerifiedLogin {
    pub(crate) key: Zeroizing<String>,
    pub(crate) app_id: Option<String>,
    pub(crate) expires_at: Option<u64>,
    pub(crate) server_time: u64,
    pub(crate) logout: Option<Zeroizing<String>>,
    pub(crate) tier: String,
}
impl VerifiedLogin {
    pub fn app_id(&self) -> Option<&str> { self.app_id.as_deref() }
    pub fn server_time(&self) -> u64 { self.server_time }
    pub fn tier(&self) -> &str { &self.tier }
    pub fn release_proof(&self) -> Option<&str> { self.logout.as_ref().map(|s| s.as_str()) }
    pub fn license_key(&self) -> &str { self.key.as_str() }
}
pub struct VerifiedHeartbeat {
    pub(crate) server_time: u64,
    pub(crate) logout: Option<Zeroizing<String>>,
}
impl VerifiedHeartbeat {
    pub fn server_time(&self) -> u64 { self.server_time }
    pub fn release_proof(&self) -> Option<&str> { self.logout.as_ref().map(|s| s.as_str()) }
}
pub fn get_str<'a>(obj: &'a Map<String, Value>, k: &str) -> Result<&'a str> {
    obj.get(k).and_then(Value::as_str).ok_or(Error::InvalidResponse)
}
pub fn get_time(obj: &Map<String, Value>, k: &str) -> Result<u64> {
    obj.get(k).and_then(Value::as_u64).filter(|v| *v > 0 && *v <= MAX_SAFE as u64).ok_or(Error::InvalidResponse)
}
fn token_chars(s: &str) -> bool { s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') }
pub fn short_token(s: &str) -> bool { s.len() == 43 && token_chars(s) }
pub fn logout_token(s: &str) -> bool {
    if short_token(s) { return true; }
    let pieces: Vec<_> = s.split('.').collect();
    pieces.len() == 3 && pieces[0] == "lx2" && (1..=2048).contains(&pieces[1].len()) &&
        token_chars(pieces[1]) && short_token(pieces[2])
}
fn proof(obj: &Map<String, Value>) -> Result<Option<Zeroizing<String>>> {
    match obj.get("device_logout_proof") {
        None => Ok(None),
        Some(Value::String(s)) if logout_token(s) => Ok(Some(Zeroizing::new(s.clone()))),
        _ => Err(Error::InvalidResponse),
    }
}
fn bound(obj: &Map<String, Value>, req: &Request) -> Result<()> {
    if obj.get("valid").and_then(Value::as_bool) != Some(true) || get_str(obj,"status")? != "active"
        || get_str(obj,"nonce")? != req.nonce || get_str(obj,"request_app")? != req.app
        || get_str(obj,"license_key")? != req.key.as_str() || get_str(obj,"hwid")? != req.hwid {
        return Err(Error::BindingFailed);
    }
    Ok(())
}
pub fn verify_login(raw: &[u8], req: &Request, key: &TrustedKey) -> Result<VerifiedLogin> {
    let obj = key.verified_object(raw)?;
    bound(&obj, req)?;
    let server_time = get_time(&obj, "server_time")?;
    let expires_at = match obj.get("expires_at") {
        Some(Value::Null) | None => None,
        Some(v) if v.as_u64() == Some(0) => None,
        _ => Some(get_time(&obj,"expires_at")?),
    };
    if expires_at.is_some_and(|t| t <= server_time) { return Err(Error::AuthRejected); }
    let app_id = match obj.get("app_id") {
        Some(Value::Null) | None => None,
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => return Err(Error::InvalidResponse),
    };
    Ok(VerifiedLogin { key: req.key.clone(), app_id, expires_at, server_time,
        logout: proof(&obj)?, tier: get_str(&obj,"tier")?.to_owned() })
}
pub fn verify_stats(raw: &[u8], req: &Request, key: &TrustedKey) -> Result<Zeroizing<String>> {
    let obj = key.verified_object(raw)?;
    bound(&obj, req)?;
    get_time(&obj, "server_time")?;
    let cap = get_str(&obj,"stats_capability")?;
    if !short_token(cap) { return Err(Error::StatsUnavailable); }
    Ok(Zeroizing::new(cap.into()))
}
pub fn terminal_code(s: &str) -> bool {
    matches!(s,"NOT_FOUND"|"LICENSE_INACTIVE"|"LICENSE_EXPIRED"|"APP_NOT_FOUND"|"APP_INACTIVE"|"DEVICE_UNBOUND"|"DEVICE_BLOCKED"|"DEVICE_LEASE_EXPIRED")
}
pub fn verify_heartbeat(status: u16, raw: &[u8], req: &Request, key: &TrustedKey) -> Result<VerifiedHeartbeat> {
    if status == 200 {
        let obj = key.verified_object(raw)?;
        if obj.get("valid").and_then(Value::as_bool) != Some(true) || get_str(&obj,"status")? != "active"
            || get_str(&obj,"nonce")? != req.nonce { return Err(Error::BindingFailed); }
        return Ok(VerifiedHeartbeat { server_time: get_time(&obj,"server_time")?, logout: proof(&obj)? });
    }
    if matches!(status, 403|404) {
        return Err(if verified_denial_code(status,raw,req,key).is_ok() { Error::TerminalDenial } else { Error::DenialUnverified });
    }
    Err(match status { 408=>Error::Timeout, 429=>Error::RateLimited, 500..=599=>Error::ServiceUnavailable, _=>Error::InvalidResponse })
}

pub fn verified_denial_code(status:u16,raw:&[u8],req:&Request,key:&TrustedKey)->Result<String>{
    let verify=||->Result<String>{
        if !matches!(status,403|404){return Err(Error::DenialUnverified);}
        let original=parse_flat(raw)?;
        let code=get_str(&original,"code")?;
        if !terminal_code(code)||original.get("valid").and_then(Value::as_bool)!=Some(false){return Err(Error::DenialUnverified);}
        let mut signed=Map::new();
        for field in ["valid","code","nonce","request_binding","server_time","signature"]{
            signed.insert(field.into(),original.get(field).ok_or(Error::DenialUnverified)?.clone());
        }
        let obj=key.verified_object(&serde_json::to_vec(&signed).map_err(|_|Error::DenialUnverified)?)?;
        if get_str(&obj,"nonce")?!=req.nonce||get_str(&obj,"request_binding")?!=req.binding()?{return Err(Error::DenialUnverified);}
        get_time(&obj,"server_time")?;
        Ok(code.to_owned())
    };
    verify().map_err(|_|Error::DenialUnverified)
}
