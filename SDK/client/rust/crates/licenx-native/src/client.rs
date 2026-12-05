use crate::{device,diagnostics::{Diagnostic,Diagnostics},transport::Transport,worker};
use licenx_core::{Config,Error,Result,crypto::TrustedKey,policy::Policy,protocol::{self,Request,VerifiedLogin},session::{Session,State},stats::validate_stats};
use serde_json::{json,Value};
use std::{sync::{Arc,atomic::{AtomicBool,Ordering}},time::Instant};
use tokio::sync::Mutex;
use zeroize::Zeroizing;

#[derive(Clone)]
pub struct Client { pub(crate) shared:Arc<Shared> }
pub(crate) struct Shared {
    pub config:Config, pub key:TrustedKey, pub transport:Transport, pub hwid:String,
    pub inner:Mutex<Inner>, pub start:Instant, started:AtomicBool,
}
pub(crate) struct Inner { pub session:Session, pending:Vec<Pending>, diagnostics:Diagnostics }
struct Pending { key:Zeroizing<String>, proof:Option<Zeroizing<String>> }
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub enum LogoutOutcome { Released, AlreadyLoggedOut, RemoteUnconfirmed }
impl Shared {
    pub fn now(&self)->u64{self.start.elapsed().as_millis().min(u64::MAX as u128) as u64}
    pub fn request(&self,key:&str)->Result<Request>{Request::new(key,&self.hwid,&self.config.app_name,device::random_nonce()?)}
    async fn validate(&self,key:&str)->Result<VerifiedLogin>{
        let req=self.request(key)?;
        let reply=self.transport.post(protocol::VALIDATE,req.validate_body(&self.config.app_version,false),None).await?;
        if reply.status!=200 {return Err(match reply.status{408=>Error::Timeout,429=>Error::RateLimited,500..=599=>Error::ServiceUnavailable,_=>Error::AuthRejected});}
        protocol::verify_login(&reply.body,&req,&self.key)
    }
    async fn release(&self,pending:&mut Pending)->Result<bool>{
        // Refresh only through a newly signed challenge; no v1 fallback.
        for attempt in 0..2{
            if pending.proof.is_none(){
                let req=self.request(pending.key.as_str())?;
                let response=self.transport.post(protocol::PING,req.ping_body(),None).await?;
                if protocol::verified_denial_code(response.status,&response.body,&req,&self.key).as_deref()==Ok("DEVICE_UNBOUND"){return Ok(false);}
                let p=protocol::verify_heartbeat(response.status,&response.body,&req,&self.key)?;
                pending.proof=p.release_proof().map(|s|Zeroizing::new(s.to_owned()));
            }
            let token=pending.proof.as_ref().ok_or(Error::LogoutProof)?;
            let reply=self.transport.post(protocol::LOGOUT,json!({}),Some(token.as_str())).await?;
            if reply.status==200 {
                let v=licenx_core::canonical::parse_flat(&reply.body)?;
                if v.get("success").and_then(Value::as_bool)==Some(true){return Ok(true);}
                return Err(Error::InvalidResponse);
            }
            if reply.status==403 && attempt==0{pending.proof=None;continue;}
            return Err(Error::PendingRelease);
        }
        Err(Error::PendingRelease)
    }
}
impl Pending {
    fn from(login:&VerifiedLogin)->Self{Self{key:Zeroizing::new(login.license_key().to_owned()),proof:login.release_proof().map(|s|Zeroizing::new(s.to_owned()))}}
}
impl Client {
    pub async fn new(config:Config,identity:Option<&str>)->Result<Self>{
        Self::with_ca(config,identity,None).await
    }
    /// Add a caller-provisioned CA, without disabling certificate or hostname validation.
    pub async fn with_ca(config:Config,identity:Option<&str>,ca:Option<&[u8]>)->Result<Self>{
        config.validate()?;
        let hwid=match identity{Some(v)=>device::explicit_identity(v)?,None=>device::discover(&config.app_name).await?};
        let transport=Transport::new(&config,ca)?;
        let key=TrustedKey::from_pem(&config.public_key_pem)?;
        let policy=Policy::from_config(&config);
        Ok(Self{shared:Arc::new(Shared{config,key,transport,hwid,inner:Mutex::new(Inner{session:Session::new(policy),pending:Vec::new(),diagnostics:Diagnostics::default()}),start:Instant::now(),started:AtomicBool::new(false)})})
    }
    pub fn device_identity(&self)->&str{&self.shared.hwid}
    pub async fn has_login_session(&self)->bool{self.shared.inner.lock().await.session.has_login_session()}
    pub async fn is_authenticated(&self)->bool{self.shared.inner.lock().await.session.can_authorize(self.shared.now())}
    pub async fn is_valid(&self)->bool{self.is_authenticated().await}
    pub async fn connection_state(&self)->State{self.shared.inner.lock().await.session.state(self.shared.now())}
    pub async fn tier(&self)->Option<String>{
        let inner=self.shared.inner.lock().await;
        if inner.session.can_authorize(self.shared.now()){inner.session.login().map(|v|v.tier().to_owned())}else{None}
    }
    pub async fn diagnostics(&self)->Vec<Diagnostic>{self.shared.inner.lock().await.diagnostics.snapshot()}
    pub async fn login(&self,key:&str)->Result<()>{
        let owned=Zeroizing::new(key.to_owned());let client=self.clone();
        // Dropping a caller future does not cancel a remote mutation halfway.
        tokio::spawn(async move{client.login_inner(owned.as_str()).await}).await.map_err(|_|Error::SessionChanged)?
    }
    pub async fn auto_login(&self,host_owned_key:&str)->Result<()>{self.login(host_owned_key).await}
    async fn login_inner(&self,key:&str)->Result<()>{
        let s=&self.shared;let mut inner=s.inner.lock().await;
        while let Some(mut pending)=inner.pending.pop(){
            if s.release(&mut pending).await.is_err(){inner.pending.push(pending);return Err(Error::PendingRelease);}
        }
        let candidate=match s.validate(key).await{Ok(v)=>v,Err(e)=>{inner.diagnostics.record("login",e);return Err(e);}};
        if let Some(old)=inner.session.login(){
            if old.license_key()!=candidate.license_key(){
                let mut previous=Pending::from(old);
                if s.release(&mut previous).await.is_err(){
                    let mut candidate_release=Pending::from(&candidate);
                    if s.release(&mut candidate_release).await.is_err(){inner.pending.push(candidate_release);}
                    let generation=inner.session.generation();
                    inner.session.pause(generation)?;
                    inner.diagnostics.record("replacement",Error::PendingRelease);
                    return Err(Error::PendingRelease);
                }
            }
        }
        inner.session.accept_login(candidate,s.now());drop(inner);
        if !s.started.swap(true,Ordering::AcqRel){worker::start(Arc::downgrade(s));}
        Ok(())
    }
    pub async fn ping(&self)->Result<()> { self.ping_generation(None).await }
    pub(crate) async fn ping_generation(&self,expected:Option<u64>)->Result<()>{
        let s=&self.shared;let mut inner=s.inner.lock().await;
        let generation=inner.session.generation();
        if expected.is_some_and(|v|v!=generation){return Err(Error::SessionChanged);}
        let login=inner.session.login().ok_or(Error::NotAuthorized)?;
        let req=s.request(login.license_key())?;
        let result=match s.transport.post(protocol::PING,req.ping_body(),None).await{
            Ok(reply)=>protocol::verify_heartbeat(reply.status,&reply.body,&req,&s.key),
            Err(e)=>Err(e),
        };
        match result {
            Ok(proof)=>inner.session.heartbeat(generation,proof,s.now()),
            Err(e)=>{inner.diagnostics.record("heartbeat",e);inner.session.failed(generation,e,s.now())}
        }
    }
    pub async fn logout(&self)->Result<LogoutOutcome>{
        let client=self.clone();
        tokio::spawn(async move{client.logout_inner().await}).await.map_err(|_|Error::SessionChanged)?
    }
    async fn logout_inner(&self)->Result<LogoutOutcome>{
        let s=&self.shared;let mut inner=s.inner.lock().await;
        let active=inner.session.login().map(Pending::from);
        inner.session.clear(); // Immediately deny protected operations.
        if let Some(active)=active{inner.pending.push(active);}
        if inner.pending.is_empty(){return Ok(LogoutOutcome::AlreadyLoggedOut);}
        let mut released=false;
        while let Some(mut pending)=inner.pending.pop(){
            match s.release(&mut pending).await{
                Ok(was_released)=>released|=was_released,
                Err(_)=>{inner.pending.push(pending);inner.diagnostics.record("logout",Error::PendingRelease);return Ok(LogoutOutcome::RemoteUnconfirmed);}
            }
        }
        Ok(if released{LogoutOutcome::Released}else{LogoutOutcome::AlreadyLoggedOut})
    }
    pub async fn report_stats(&self,stats:Value)->Result<()>{
        validate_stats(&stats)?;
        let s=&self.shared;let inner=s.inner.lock().await;
        if !inner.session.can_authorize(s.now()){return Err(Error::NotAuthorized);}
        let req=s.request(inner.session.login().ok_or(Error::NotAuthorized)?.license_key())?;
        let response=s.transport.post(protocol::VALIDATE,req.validate_body(&s.config.app_version,true),None).await?;
        if response.status!=200{return Err(Error::StatsUnavailable);}
        let cap=protocol::verify_stats(&response.body,&req,&s.key)?;
        let response=s.transport.post(protocol::STATS,json!({"stats":stats}),Some(cap.as_str())).await?;
        if response.status==202{Ok(())}else{Err(Error::StatsUnavailable)}
    }
    pub(crate) async fn pause(&self,generation:u64,error:Error)->Result<()>{
        let mut inner=self.shared.inner.lock().await;
        inner.session.pause(generation)?;
        inner.diagnostics.record("realtime",error);Ok(())
    }
}
