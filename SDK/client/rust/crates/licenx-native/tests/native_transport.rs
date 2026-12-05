use licenx_native::{Client,Config,Error};
fn config()->Config{Config{server_url:std::env::var("LICENX_MOCK_URL").unwrap(),public_key_pem:std::fs::read_to_string(std::env::var("LICENX_MOCK_KEY").unwrap()).unwrap(),app_name:"fixture".into(),app_version:"1.0.0".into(),ping_interval_seconds:60,offline_grace_seconds:0,request_timeout_seconds:3,use_websocket:false}}
fn ca()->Vec<u8>{std::fs::read(std::env::var("LICENX_MOCK_CA").unwrap()).unwrap()}
#[tokio::test]async fn strict_https_trust_and_hostname(){
    let c=config();let no_ca=Client::new(c.clone(),Some("fixture-untrusted")).await.unwrap();
    assert_eq!(no_ca.login("FIXTURE-TRUST").await,Err(Error::TransportUnverified));
    let mut wrong=c.clone();wrong.server_url=wrong.server_url.replace("localhost","127.0.0.1");
    let wrong=Client::with_ca(wrong,Some("fixture-wrong-host"),Some(&ca())).await.unwrap();
    assert_eq!(wrong.login("FIXTURE-TRUST").await,Err(Error::TransportUnverified));
    let client=Client::with_ca(c,Some("fixture-tls"),Some(&ca())).await.unwrap();
    client.login("FIXTURE-TRUST").await.unwrap();assert!(client.is_authenticated().await);
    assert_eq!(client.logout().await.unwrap(),licenx_native::LogoutOutcome::Released);
}
#[test]fn no_insecure_origin_or_invalid_config(){
    let mut c=config();c.server_url="http://localhost:1234".into();assert!(c.validate().is_err());
    c.server_url="https://user:pass@localhost".into();assert!(c.validate().is_err());
    c.server_url="https://localhost?x=1".into();assert!(c.validate().is_err());
    c.server_url="https://localhost".into();c.app_version.clear();assert!(c.validate().is_err());
}
