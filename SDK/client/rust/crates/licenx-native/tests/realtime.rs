use licenx_native::{Client,Config,State};
use std::time::Duration;
async fn client(id:&str)->Client{let c=Config{server_url:std::env::var("LICENX_MOCK_URL").unwrap(),public_key_pem:std::fs::read_to_string(std::env::var("LICENX_MOCK_KEY").unwrap()).unwrap(),app_name:"fixture".into(),app_version:"1.0.0".into(),ping_interval_seconds:60,offline_grace_seconds:0,request_timeout_seconds:3,use_websocket:true};Client::with_ca(c,Some(id),Some(&std::fs::read(std::env::var("LICENX_MOCK_CA").unwrap()).unwrap())).await.unwrap()}
async fn wait(c:&Client,state:State){tokio::time::timeout(Duration::from_secs(12),async{loop{if c.connection_state().await==state{return;}tokio::time::sleep(Duration::from_millis(30)).await;}}).await.unwrap();}
#[tokio::test]async fn native_signed_wss_and_fresh_https_fallback(){
    let c=client("fixture-wss").await;c.login("FIXTURE-WSS").await.unwrap();
    wait(&c,State::Connected).await;assert!(c.is_authenticated().await);
    wait(&c,State::HttpFallback).await;assert!(c.is_authenticated().await);
    // A fresh ticket is required after the first connection closes. The mock
    // rejects reused tickets and advances the signed event cursor.
    wait(&c,State::Connected).await;assert!(c.is_authenticated().await);
    assert_eq!(c.logout().await.unwrap(),licenx_native::LogoutOutcome::Released);
}
#[tokio::test]async fn tampered_wss_snapshot_never_connects(){
    let c=client("fixture-wss-bad").await;c.login("FIXTURE-WSS-BAD").await.unwrap();
    let deadline=tokio::time::Instant::now()+Duration::from_secs(3);
    while tokio::time::Instant::now()<deadline{
        assert_ne!(c.connection_state().await,State::Connected);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!c.diagnostics().await.is_empty());let _=c.logout().await.unwrap();
}
