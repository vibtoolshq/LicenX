use licenx_native::{Client,Config,Error,Result,LogoutOutcome};
use tokio::io::{AsyncBufReadExt,BufReader};
use zeroize::Zeroizing;

#[tokio::main]
async fn main(){
    if let Err(e)=run().await{eprintln!("{e}");std::process::exit(1);}
}
async fn run()->Result<()>{
    let path=std::env::args().nth(1).ok_or(Error::ConfigInvalid)?;
    let config=Config::from_json(&std::fs::read_to_string(path).map_err(|_|Error::ConfigInvalid)?)?;
    let ca=std::env::args().nth(2).map(std::fs::read).transpose().map_err(|_|Error::ConfigInvalid)?;
    let client=Client::with_ca(config,None,ca.as_deref()).await?;
    // Input from a host-owned pipe; never pass a license key as CLI argument.
    let mut key=Zeroizing::new(String::new());
    let mut input=BufReader::new(tokio::io::stdin());
    input.read_line(&mut key).await.map_err(|_|Error::ConfigInvalid)?;
    client.login(key.trim()).await?;
    client.ping().await?;
    if !client.is_authenticated().await{return Err(Error::NotAuthorized);}
    println!("LICENSE_VERIFIED");
    if client.logout().await?!=LogoutOutcome::Released{return Err(Error::PendingRelease);}
    println!("DEVICE_RELEASED");Ok(())
}
