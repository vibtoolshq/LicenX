use licenx_core::{crypto::TrustedKey,protocol::{self,Request},session::{Session,State},policy::Policy,Error};
use serde_json::Value;
fn data()->(Value,Request,TrustedKey){let v:Value=serde_json::from_str(&std::fs::read_to_string(std::env::var("LICENX_VECTORS").unwrap()).unwrap()).unwrap();let r=&v["request"];let req=Request::new(r["license_key"].as_str().unwrap(),r["hwid"].as_str().unwrap(),r["app_name"].as_str().unwrap(),r["nonce"].as_str().unwrap().into()).unwrap();let k=TrustedKey::from_pem(v["algorithms"][0]["public_key"].as_str().unwrap()).unwrap();(v,req,k)}
fn packet(v:&Value,name:&str)->Vec<u8>{let p=&v["algorithms"][0]["packets"][name];let mut o=p["payload"].clone();o["signature"]=p["signature"].clone();serde_json::to_vec(&o).unwrap()}
#[test]fn bounded_grace_requires_verified_login_and_never_resumes_from_error(){
    let(v,r,k)=data();let mut s=Session::new(Policy{freshness_ms:10000,grace_ms:3000});
    assert!(!s.can_authorize(0));s.accept_login(protocol::verify_login(&packet(&v,"login"),&r,&k).unwrap(),10);
    let g=s.generation();assert!(s.can_authorize(11));
    assert_eq!(s.failed(g,Error::Timeout,100),Err(Error::Timeout));assert_eq!(s.state(101),State::OfflineGrace);
    assert!(!s.can_authorize(3100));assert!(s.has_login_session());
    assert_eq!(s.failed(g,Error::Timeout,3100),Err(Error::Timeout));assert!(!s.can_authorize(3101));
    s.heartbeat(g,protocol::verify_heartbeat(200,&packet(&v,"heartbeat"),&r,&k).unwrap(),3200).unwrap();
    assert!(s.can_authorize(3201));s.failed(g,Error::SignatureFailed,3300).unwrap_err();assert!(!s.can_authorize(3301));
    s.failed(g,Error::Timeout,3400).unwrap_err();assert!(!s.can_authorize(3401));
    s.failed(g,Error::TerminalDenial,3500).unwrap_err();assert!(!s.has_login_session());
    assert_eq!(s.heartbeat(g,protocol::verify_heartbeat(200,&packet(&v,"heartbeat"),&r,&k).unwrap(),3600),Err(Error::SessionChanged));
}
#[test]fn monotonic_deadline_and_generation(){
    let(v,r,k)=data();let mut s=Session::new(Policy{freshness_ms:1000,grace_ms:0});
    s.accept_login(protocol::verify_login(&packet(&v,"login"),&r,&k).unwrap(),100);
    let old=s.generation();assert!(!s.can_authorize(99));assert!(!s.can_authorize(1100));
    s.accept_login(protocol::verify_login(&packet(&v,"login"),&r,&k).unwrap(),2000);
    assert_eq!(s.pause(old),Err(Error::SessionChanged));assert!(s.can_authorize(2001));
    s.clear();assert!(!s.has_login_session());assert!(!s.can_authorize(2002));
}
