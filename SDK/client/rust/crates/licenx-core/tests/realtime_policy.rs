use licenx_core::{crypto::TrustedKey,realtime::RealtimeCursor};
use serde_json::Value;
fn packet(v:&Value,name:&str)->Vec<u8>{let p=&v["packets"][name];let mut o=p["payload"].clone();o["signature"]=p["signature"].clone();serde_json::to_vec(&o).unwrap()}
#[test]fn signed_snapshot_event_scope_freshness_and_replay(){
    let v:Value=serde_json::from_str(&std::fs::read_to_string(std::env::var("LICENX_VECTORS").unwrap()).unwrap()).unwrap();
    let now=v["server_time"].as_u64().unwrap();
    for a in v["algorithms"].as_array().unwrap(){
        let k=TrustedKey::from_pem(a["public_key"].as_str().unwrap()).unwrap();
        let mut c=RealtimeCursor::new("app-fixture");
        assert!(c.event(&k,&packet(a,"event"),now+1000).is_err());
        assert!(c.snapshot(&k,&packet(a,"snapshot"),now).is_ok());
        assert!(!c.keep_login_hint());assert!(c.event(&k,&packet(a,"event"),now+1000).unwrap());
        assert!(!c.event(&k,&packet(a,"event"),now+1000).unwrap());
        assert!(c.event(&k,&packet(a,"wrong_scope"),now+1000).is_err());
        assert!(c.event(&k,&packet(a,"expired_event"),now+1000).is_err());
        assert!(c.snapshot(&k,&packet(a,"stale_snapshot"),now).is_err());
        assert!(c.snapshot(&k,&packet(a,"snapshot"),now+300001).is_err());
        assert!(RealtimeCursor::new("other-app").snapshot(&k,&packet(a,"snapshot"),now).is_err());
    }
}
