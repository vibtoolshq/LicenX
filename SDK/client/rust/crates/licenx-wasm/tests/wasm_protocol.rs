use licenx_wasm::Bridge;
use serde_json::{json,Value};
#[test]
fn bridge_reuses_frozen_core_vectors(){
    let vectors:Value=serde_json::from_str(&std::fs::read_to_string(std::env::var("LICENX_VECTORS").unwrap()).unwrap()).unwrap();
    let r=&vectors["request"];
    // The fixture request uses the browser installation ID from the additional vector.
    for a in vectors["algorithms"].as_array().unwrap(){
        let mut b=Bridge::new(&json!({"server_url":"https://example.invalid","public_key_pem":a["public_key"],"app_name":r["app_name"],"app_version":"1.0.0"}).to_string(),"HWID-WB-0123456789abcdef0123456789abcdef").unwrap();
        let p=&a["packets"]["browser_login"];let mut body=p["payload"].clone();body["signature"]=p["signature"].clone();
        b.stage_login(r["license_key"].as_str().unwrap(),r["nonce"].as_str().unwrap(),&serde_json::to_vec(&body).unwrap()).unwrap();
        b.commit_login(0.0).unwrap();
        assert!(serde_json::from_str::<Value>(&b.status(1.0).unwrap()).unwrap()["authorized"].as_bool().unwrap());
        b.clear();assert!(!serde_json::from_str::<Value>(&b.status(2.0).unwrap()).unwrap()["authorized"].as_bool().unwrap());
    }
}
