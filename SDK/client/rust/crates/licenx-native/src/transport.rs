use licenx_core::{canonical::MAX_FRAME, Config, Error, Result};
use serde_json::Value;
use std::{sync::Arc,time::Duration};
use rustls::pki_types::{CertificateDer, pem::PemObject};
use tokio_tungstenite::{Connector,WebSocketStream,MaybeTlsStream};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest,http::HeaderValue,protocol::WebSocketConfig};
use url::Url;

#[derive(Clone)]
pub struct Transport { client:reqwest::Client, base:Url, tls:Arc<rustls::ClientConfig>, timeout:Duration }
pub(crate) type Socket=WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
pub(crate) struct Reply { pub status:u16, pub body:Vec<u8> }
impl Transport {
    pub fn new(config:&Config, additional_ca_pem:Option<&[u8]>)->Result<Self>{
        config.validate()?;
        let timeout=Duration::from_secs(config.request_timeout_seconds);
        let mut builder=reqwest::Client::builder().use_rustls_tls().https_only(true)
            .redirect(reqwest::redirect::Policy::none()).no_proxy().timeout(timeout)
            .connect_timeout(timeout.min(Duration::from_secs(10)));
        let mut roots=rustls::RootCertStore::empty();
        roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let native=rustls_native_certs::load_native_certs();
        roots.add_parsable_certificates(native.certs);
        if let Some(pem)=additional_ca_pem {
            let ca=reqwest::Certificate::from_pem(pem).map_err(|_|Error::ConfigInvalid)?;
            builder=builder.add_root_certificate(ca);
            let certificates=CertificateDer::pem_slice_iter(pem).collect::<std::result::Result<Vec<_>,_>>().map_err(|_|Error::ConfigInvalid)?;
            if certificates.is_empty(){return Err(Error::ConfigInvalid);}
            for cert in certificates { roots.add(cert).map_err(|_|Error::ConfigInvalid)?; }
        }
        let tls=rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions().map_err(|_|Error::ConfigInvalid)?
            .with_root_certificates(roots).with_no_client_auth();
        Ok(Self{client:builder.build().map_err(|_|Error::ConfigInvalid)?,base:config.base_url()?,tls:Arc::new(tls),timeout})
    }
    fn endpoint(&self,path:&str)->Result<Url>{
        if !matches!(path,"/api/v1/license/validate"|"/api/v1/license/ping"|"/api/v2/license/logout"|"/api/v1/realtime/ticket"|"/api/v1/device/stats"|"/api/realtime"){return Err(Error::ConfigInvalid);}
        self.base.join(path).map_err(|_|Error::ConfigInvalid)
    }
    pub(crate) async fn post(&self,path:&str,body:Value,bearer:Option<&str>)->Result<Reply>{
        let limit=if path=="/api/v1/license/ping"{self.timeout.min(Duration::from_secs(20))}else{self.timeout};
        let mut request=self.client.post(self.endpoint(path)?).timeout(limit).json(&body);
        if let Some(token)=bearer{request=request.bearer_auth(token);}
        let mut response=request.send().await.map_err(http_error)?;
        let status=response.status().as_u16();
        if response.content_length().is_some_and(|l|l>MAX_FRAME as u64){return Err(Error::InvalidResponse);}
        let mut body=Vec::new();
        while let Some(chunk)=response.chunk().await.map_err(http_error)?{
            if body.len().saturating_add(chunk.len())>MAX_FRAME{return Err(Error::InvalidResponse);}
            body.extend_from_slice(&chunk);
        }
        Ok(Reply{status,body})
    }
    pub(crate) async fn websocket(&self,ticket:&str)->Result<Socket>{
        if !licenx_core::protocol::short_token(ticket){return Err(Error::RealtimeProof);}
        let mut url=self.endpoint("/api/realtime")?;
        url.set_scheme("wss").map_err(|_|Error::ConfigInvalid)?;
        let mut request=url.as_str().into_client_request().map_err(|_|Error::RealtimeUnavailable)?;
        let mut auth=HeaderValue::from_str(&format!("Bearer {ticket}")).map_err(|_|Error::RealtimeProof)?;
        auth.set_sensitive(true);
        request.headers_mut().insert("authorization",auth);
        let config=WebSocketConfig::default().max_message_size(Some(MAX_FRAME)).max_frame_size(Some(MAX_FRAME));
        let (socket,_)=tokio::time::timeout(Duration::from_secs(8),tokio_tungstenite::connect_async_tls_with_config(
            request,Some(config),false,Some(Connector::Rustls(self.tls.clone()))))
            .await.map_err(|_|Error::TransportUnverified)?.map_err(|_|Error::TransportUnverified)?;
        Ok(socket)
    }
}
fn http_error(e:reqwest::Error)->Error{
    // A connect error can be TLS, DNS or TCP. Never grant grace on ambiguity.
    if e.is_connect(){Error::TransportUnverified}
    else if e.is_timeout(){Error::Timeout}
    else{Error::TransportUnverified}
}

#[cfg(test)]
mod qualification {
    use super::*;
    use licenx_core::{crypto::TrustedKey,protocol::{self,Request}};
    use serde_json::json;

    fn config()->Config {
        Config{server_url:std::env::var("LICENX_MOCK_URL").unwrap(),
            public_key_pem:std::fs::read_to_string(std::env::var("LICENX_MOCK_KEY").unwrap()).unwrap(),
            app_name:"fixture".into(),app_version:"1.0.0".into(),ping_interval_seconds:60,
            offline_grace_seconds:0,request_timeout_seconds:3,use_websocket:false}
    }
    fn ca()->Vec<u8>{std::fs::read(std::env::var("LICENX_MOCK_CA").unwrap()).unwrap()}
    async fn validate(t:&Transport,c:&Config,key:&str,hwid:&str){
        let r=Request::new(key,hwid,&c.app_name,crate::device::random_nonce().unwrap()).unwrap();
        let reply=t.post(protocol::VALIDATE,r.validate_body(&c.app_version,false),None).await.unwrap();
        assert_eq!(reply.status,200);
        assert!(protocol::verify_login(&reply.body,&r,&TrustedKey::from_pem(&c.public_key_pem).unwrap()).is_ok());
    }
    async fn ticket(t:&Transport,c:&Config,key:&str,hwid:&str)->String{
        let r=t.post(protocol::TICKET,json!({"license_key":key,"hwid":hwid,"app_name":c.app_name}),None).await.unwrap();
        assert_eq!(r.status,200);
        let v=licenx_core::canonical::parse_flat(&r.body).unwrap();
        assert_eq!(v["expires_in_seconds"].as_u64(),Some(30));
        v["ticket"].as_str().unwrap().to_owned()
    }
    async fn release(t:&Transport,c:&Config,key:&str,hwid:&str){
        let r=Request::new(key,hwid,&c.app_name,crate::device::random_nonce().unwrap()).unwrap();
        let reply=t.post(protocol::PING,r.ping_body(),None).await.unwrap();
        let p=protocol::verify_heartbeat(reply.status,&reply.body,&r,&TrustedKey::from_pem(&c.public_key_pem).unwrap()).unwrap();
        let response=t.post(protocol::LOGOUT,json!({}),p.release_proof()).await.unwrap();
        assert_eq!(response.status,200);
        assert_eq!(licenx_core::canonical::parse_flat(&response.body).unwrap()["success"].as_bool(),Some(true));
    }
    #[tokio::test]
    async fn ticket_single_use_expiry_and_direct_wss_tls_negative(){
        let c=config();let t=Transport::new(&c,Some(&ca())).unwrap();
        let key="FIXTURE-TICKET";let hwid="fixture-ticket-security";
        validate(&t,&c,key,hwid).await;
        let first=ticket(&t,&c,key,hwid).await;
        let untrusted=Transport::new(&c,None).unwrap();
        assert!(untrusted.websocket(&first).await.is_err(),"untrusted CA must fail WSS");
        let mut wrong=c.clone();wrong.server_url=wrong.server_url.replace("localhost","127.0.0.1");
        let wrong=Transport::new(&wrong,Some(&ca())).unwrap();
        assert!(wrong.websocket(&first).await.is_err(),"wrong hostname must fail WSS");
        drop(t.websocket(&first).await.unwrap());
        assert!(t.websocket(&first).await.is_err(),"consumed ticket replay must fail");
        let expired=ticket(&t,&c,key,hwid).await;
        tokio::time::sleep(Duration::from_secs(31)).await;
        assert!(t.websocket(&expired).await.is_err(),"expired ticket must fail");
        let fresh=ticket(&t,&c,key,hwid).await;
        assert_ne!(fresh,expired);
        drop(t.websocket(&fresh).await.unwrap());
        release(&t,&c,key,hwid).await;
    }
    #[tokio::test]
    async fn actual_https_timeout_then_fresh_signed_recovery(){
        let c=config();let t=Transport::new(&c,Some(&ca())).unwrap();
        let key="FIXTURE-TIMEOUT";let hwid="fixture-transport-timeout";
        validate(&t,&c,key,hwid).await;
        let r=Request::new(key,hwid,&c.app_name,crate::device::random_nonce().unwrap()).unwrap();
        let delayed=t.post(protocol::PING,r.ping_body(),None).await;
        assert_eq!(delayed.err(),Some(Error::Timeout));
        let fresh=Request::new(key,hwid,&c.app_name,crate::device::random_nonce().unwrap()).unwrap();
        let response=t.post(protocol::PING,fresh.ping_body(),None).await.unwrap();
        assert!(protocol::verify_heartbeat(response.status,&response.body,&fresh,&TrustedKey::from_pem(&c.public_key_pem).unwrap()).is_ok());
        release(&t,&c,key,hwid).await;
    }
}
