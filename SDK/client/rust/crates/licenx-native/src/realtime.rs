use crate::client::Client;
use licenx_core::{canonical::parse_flat,policy::Policy,protocol::{self,short_token},realtime::RealtimeCursor,Error,Result};
use serde_json::{json,Value};
use futures_util::{SinkExt,StreamExt};
use tokio_tungstenite::tungstenite::Message;
use zeroize::Zeroizing;
use std::time::Duration;

pub(crate) async fn run_once(client:&Client, previous:&mut Option<(u64,RealtimeCursor)>)->Result<()>{
    let s=&client.shared;
    let (generation,key,app)={
        let inner=s.inner.lock().await;
        let Some(login)=inner.session.login()else{return Err(Error::NotAuthorized)};
        let Some(app)=login.app_id()else{return Err(Error::RealtimeUnavailable)};
        (inner.session.generation(),Zeroizing::new(login.license_key().to_owned()),app.to_owned())
    };
    if previous.as_ref().is_none_or(|(g,_)|*g!=generation){*previous=Some((generation,RealtimeCursor::new(&app)));}
    let cursor=&mut previous.as_mut().ok_or(Error::RealtimeProof)?.1;
    let result=connection(client,generation,key.as_str(),cursor).await;
    if result!=Err(Error::SessionChanged){
        let error=result.err().unwrap_or(Error::RealtimeUnavailable);
        if client.pause(generation,error).await.is_ok(){let _=client.ping_generation(Some(generation)).await;}
    }
    result
}
async fn server_now(client:&Client,generation:u64)->Result<u64>{
    let inner=client.shared.inner.lock().await;
    if inner.session.generation()!=generation{return Err(Error::SessionChanged);}
    Policy::server_now(inner.session.anchor().ok_or(Error::RealtimeProof)?,client.shared.now())
}
async fn connection(client:&Client,generation:u64,key:&str,cursor:&mut RealtimeCursor)->Result<()>{
    let s=&client.shared;
    let response=s.transport.post(protocol::TICKET,json!({"license_key":key,"hwid":s.hwid,"app_name":s.config.app_name}),None).await?;
    if response.status!=200{return Err(Error::RealtimeUnavailable);}
    let obj=parse_flat(&response.body)?;
    let token=obj.get("ticket").and_then(Value::as_str).filter(|v|short_token(v)).ok_or(Error::RealtimeProof)?;
    if obj.get("expires_in_seconds").and_then(Value::as_u64)!=Some(30){return Err(Error::RealtimeProof);}
    let mut socket=s.transport.websocket(token).await?;
    socket.send(Message::Text("{\"type\":\"license.hello\"}".into())).await.map_err(|_|Error::RealtimeUnavailable)?;
    tokio::time::timeout(Duration::from_secs(8),async{
        loop{
            let message=socket.next().await.ok_or(Error::RealtimeUnavailable)?.map_err(|_|Error::RealtimeUnavailable)?;
            match message{
                Message::Text(raw)=>{
                    let packet=parse_flat(raw.as_bytes())?;
                    if matches!(packet.get("type").and_then(Value::as_str),Some("connected"|"welcome")){continue;}
                    cursor.snapshot(&s.key,raw.as_bytes(),server_now(client,generation).await?)?;
                    break;
                },
                Message::Ping(_)=>{socket.flush().await.map_err(|_|Error::RealtimeUnavailable)?;},
                _=>return Err(Error::RealtimeProof),
            }
        }
        Ok::<(),Error>(())
    }).await.map_err(|_|Error::RealtimeUnavailable)??;
    if !client.is_authenticated().await{client.ping_generation(Some(generation)).await?;}
    s.inner.lock().await.session.connected(generation,s.now())?;
    let mut next_ping=tokio::time::Instant::now()+Duration::from_secs(30);
    let mut pong:Option<(Vec<u8>,tokio::time::Instant)>=None;
    let mut ticker=tokio::time::interval(Duration::from_secs(1));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop{
        // Short periodic wake detects session replacement or logout even when idle.
        tokio::select!{
            biased;
            _=ticker.tick()=>{
                server_now(client,generation).await?;
                let now=tokio::time::Instant::now();
                if pong.as_ref().is_some_and(|(_,deadline)|now>=*deadline){return Err(Error::RealtimeProof);}
                if pong.is_none()&&now>=next_ping{
                    let mut random=vec![0u8;16];getrandom::fill(&mut random).map_err(|_|Error::RandomUnavailable)?;
                    socket.send(Message::Ping(random.clone().into())).await.map_err(|_|Error::RealtimeUnavailable)?;
                    pong=Some((random,now+Duration::from_secs(12)));
                }
                // When no host handle remains, close rather than retain the client indefinitely.
                if std::sync::Arc::strong_count(&client.shared)==1 {return Err(Error::RealtimeUnavailable);}
            },
            item=socket.next()=>{
                match item.ok_or(Error::RealtimeUnavailable)?.map_err(|_|Error::RealtimeUnavailable)?{
                    Message::Text(raw)=>{
                        if cursor.event(&s.key,raw.as_bytes(),server_now(client,generation).await?)?{
                            client.pause(generation,Error::RealtimeUnavailable).await?;
                            client.ping_generation(Some(generation)).await?;
                            let packet=parse_flat(raw.as_bytes())?;
                            if packet.get("event_type").and_then(Value::as_str)==Some("app.changed"){return Ok(());}
                            s.inner.lock().await.session.connected(generation,s.now())?;
                        }
                    },
                    Message::Pong(bytes)=>{
                        if pong.as_ref().is_some_and(|(expected,_)|expected.as_slice()==bytes.as_ref()){
                            pong=None;next_ping=tokio::time::Instant::now()+Duration::from_secs(30);
                        }
                    },
                    Message::Ping(_)=>{socket.flush().await.map_err(|_|Error::RealtimeUnavailable)?;},
                    Message::Close(_)=>return Err(Error::RealtimeUnavailable),
                    _=>return Err(Error::RealtimeProof),
                }
            }
        }
    }
}
