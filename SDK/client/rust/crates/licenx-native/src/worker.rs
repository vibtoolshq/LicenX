use crate::{client::{Client,Shared},realtime};
use std::{sync::Weak,time::Duration};
use licenx_core::session::State;
pub(crate) fn start(weak:Weak<Shared>){
    let heartbeat=weak.clone();
    tokio::spawn(async move{
        let mut delay=Duration::from_secs(1);
        loop {
            tokio::time::sleep(delay).await;
            let Some(shared)=heartbeat.upgrade()else{break};
            let interval=shared.config.ping_interval_seconds;
            let client=Client{shared};
            if client.has_login_session().await {
                let result=client.ping().await;
                delay=Duration::from_secs(if result.is_ok(){interval}else{5});
            }else{delay=Duration::from_secs(1);}
        }
    });
    tokio::spawn(async move {
        let mut cursor=None;
        loop {
            let Some(shared)=weak.upgrade()else{break};
            if !shared.config.use_websocket{break;}
            let client=Client{shared};
            if client.has_login_session().await{
                let _=realtime::run_once(&client,&mut cursor).await;
            }
            let delay=if client.connection_state().await==State::Connected{1}else{5};
            drop(client);
            tokio::time::sleep(Duration::from_secs(delay)).await;
        }
    });
}
