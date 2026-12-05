use licenx_core::{canonical::{canonical_bytes,parse_flat},crypto::TrustedKey,protocol::{self,Request},Error};
use serde_json::{json,Value};
fn vectors()->Value{serde_json::from_str(&std::fs::read_to_string(std::env::var("LICENX_VECTORS").expect("generate shared vectors first")).unwrap()).unwrap()}
fn packet(v:&Value)->Vec<u8>{let mut o=v["payload"].clone();o["signature"]=v["signature"].clone();serde_json::to_vec(&o).unwrap()}
fn request(v:&Value)->Request{let r=&v["request"];Request::new(r["license_key"].as_str().unwrap(),r["hwid"].as_str().unwrap(),r["app_name"].as_str().unwrap(),r["nonce"].as_str().unwrap().into()).unwrap()}
#[test]fn exact_node_python_canonical_and_signature_bytes(){
    let v=vectors();
    for s in v["canonical_cases"].as_array().unwrap(){assert_eq!(canonical_bytes(s["payload"].as_object().unwrap()).unwrap(),s["canonical"].as_str().unwrap().as_bytes());}
    for a in v["algorithms"].as_array().unwrap(){
        let k=TrustedKey::from_pem(a["public_key"].as_str().unwrap()).unwrap();
        for p in a["packets"].as_object().unwrap().values(){
            let bytes=canonical_bytes(p["payload"].as_object().unwrap()).unwrap();
            assert_eq!(bytes,p["canonical"].as_str().unwrap().as_bytes());
            assert!(k.verify(&bytes,p["signature"].as_str().unwrap()).is_ok());
            let mut altered=bytes.clone();altered.push(b' ');
            assert_eq!(k.verify(&altered,p["signature"].as_str().unwrap()),Err(Error::SignatureFailed));
        }
    }
}
#[test]fn rejects_ambiguous_wire(){
    for s in vectors()["invalid_wire"].as_array().unwrap(){assert!(parse_flat(s.as_str().unwrap().as_bytes()).is_err());}
}
#[test]fn binding_terminal_and_capability_proofs(){
    let v=vectors();let r=request(&v);
    for a in v["algorithms"].as_array().unwrap(){
        let k=TrustedKey::from_pem(a["public_key"].as_str().unwrap()).unwrap();
        let p=&a["packets"];
        let login=protocol::verify_login(&packet(&p["login"]),&r,&k).unwrap();
        assert_eq!(login.license_key(),"TEST-ONLY");assert!(login.release_proof().is_some());
        for name in ["wrong_nonce","wrong_hwid","wrong_app"]{assert_eq!(protocol::verify_login(&packet(&p[name]),&r,&k).err(),Some(Error::BindingFailed));}
        let mut replaced:Value=serde_json::from_slice(&packet(&p["login"])).unwrap();
        replaced["public_key"]=json!("untrusted injected key");
        assert!(protocol::verify_login(&serde_json::to_vec(&replaced).unwrap(),&r,&k).is_ok());
        replaced["tier"]=json!("tampered");
        assert_eq!(protocol::verify_login(&serde_json::to_vec(&replaced).unwrap(),&r,&k).err(),Some(Error::SignatureFailed));
        assert!(protocol::verify_heartbeat(200,&packet(&p["heartbeat"]),&r,&k).is_ok());
        assert_eq!(protocol::verify_heartbeat(403,&packet(&p["denial"]),&r,&k).err(),Some(Error::TerminalDenial));
        assert_eq!(protocol::verify_heartbeat(403,&packet(&p["wrong_denial"]),&r,&k).err(),Some(Error::DenialUnverified));
        assert_eq!(protocol::verify_heartbeat(403,br#"{"valid":false,"code":"DEVICE_UNBOUND"}"#,&r,&k).err(),Some(Error::DenialUnverified));
        assert!(protocol::verify_stats(&packet(&p["stats"]),&r,&k).is_ok());
    }
    let first=&v["algorithms"][0];let second=&v["algorithms"][1];
    assert!(protocol::verify_login(&packet(&first["packets"]["login"]),&r,&TrustedKey::from_pem(second["public_key"].as_str().unwrap()).unwrap()).is_err());
}
