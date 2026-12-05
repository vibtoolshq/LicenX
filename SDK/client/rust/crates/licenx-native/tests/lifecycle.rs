use licenx_native::{Client,Config,Error,LogoutOutcome};
use serde_json::json;
async fn client(id:&str)->Client{let c=Config{server_url:std::env::var("LICENX_MOCK_URL").unwrap(),public_key_pem:std::fs::read_to_string(std::env::var("LICENX_MOCK_KEY").unwrap()).unwrap(),app_name:"fixture".into(),app_version:"1.0.0".into(),ping_interval_seconds:60,offline_grace_seconds:0,request_timeout_seconds:3,use_websocket:false};Client::with_ca(c,Some(id),Some(&std::fs::read(std::env::var("LICENX_MOCK_CA").unwrap()).unwrap())).await.unwrap()}
#[tokio::test]async fn online_candidate_same_key_and_proof_logout(){
    let c=client("fixture-lifecycle").await;
    assert!(!c.is_authenticated().await);
    c.login("FIXTURE-OLD").await.unwrap();
    assert_eq!(c.login("FIXTURE-REJECT").await,Err(Error::AuthRejected));
    assert!(c.is_authenticated().await);
    c.login("fixture-old").await.unwrap();c.ping().await.unwrap();
    assert_eq!(c.report_stats(json!({"token":"not-allowed"})).await,Err(Error::InvalidStats));
    c.report_stats(json!({"count":7})).await.unwrap();
    c.login("FIXTURE-NEW").await.unwrap();
    assert!(c.is_authenticated().await);assert_eq!(c.logout().await.unwrap(),LogoutOutcome::Released);
    assert!(!c.has_login_session().await);assert!(!c.is_authenticated().await);
    assert_eq!(c.logout().await.unwrap(),LogoutOutcome::AlreadyLoggedOut);
}
#[tokio::test]async fn signed_terminal_denial_vs_unverified_failure(){
    let c=client("fixture-terminal").await;c.login("FIXTURE-DENY").await.unwrap();
    assert_eq!(c.ping().await,Err(Error::TerminalDenial));assert!(!c.has_login_session().await);
    let c=client("fixture-unverified").await;c.login("FIXTURE-UNSIGNED").await.unwrap();
    assert_eq!(c.ping().await,Err(Error::DenialUnverified));assert!(c.has_login_session().await);assert!(!c.is_authenticated().await);
}
#[tokio::test]async fn unconfirmed_previous_release_does_not_activate_candidate(){
    let c=client("fixture-pending").await;c.login("FIXTURE-OLD-FAIL").await.unwrap();
    assert_eq!(c.login("FIXTURE-CANDIDATE").await,Err(Error::PendingRelease));
    assert!(c.has_login_session().await);assert!(!c.is_authenticated().await);
    assert_eq!(c.logout().await.unwrap(),LogoutOutcome::RemoteUnconfirmed);
    assert!(!c.is_authenticated().await);
}
