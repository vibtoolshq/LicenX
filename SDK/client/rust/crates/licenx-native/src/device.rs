//! App-scoped native identity. An explicit host-managed ID supports migration.
use licenx_core::{Error,Result};
use sha2::{Sha256,Digest};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use std::time::Duration;

pub fn random_nonce() -> Result<String> {
    let mut bytes=[0u8;32];
    getrandom::fill(&mut bytes).map_err(|_|Error::RandomUnavailable)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}
pub fn explicit_identity(value:&str)->Result<String> {
    if value.is_empty() || value.len()>256 || value.trim()!=value || value.chars().any(char::is_control) {
        return Err(Error::IdentityUnavailable);
    }
    Ok(value.to_owned())
}
pub fn from_machine_id(app:&str,raw:&str)->Result<String>{
    let normalized=raw.trim().to_ascii_lowercase().replace('-',"");
    if normalized.len()!=32 || !normalized.bytes().all(|b|b.is_ascii_hexdigit())
        || normalized.bytes().all(|b|b==b'0') || normalized.bytes().all(|b|b==b'f')
        || app.is_empty() { return Err(Error::IdentityUnavailable); }
    let mut h=Sha256::new();
    h.update(b"LicenX native identity v1\0"); h.update(app.as_bytes()); h.update(b"\0"); h.update(normalized.as_bytes());
    Ok(format!("HWID-RUST-{:X}",h.finalize()))
}
#[cfg(any(target_os="windows",target_os="macos"))]
async fn command(program:&str,args:&[&str])->Result<String>{
    let output=tokio::time::timeout(Duration::from_secs(3),tokio::process::Command::new(program)
        .args(args).kill_on_drop(true).output()).await.map_err(|_|Error::IdentityUnavailable)?
        .map_err(|_|Error::IdentityUnavailable)?;
    if !output.status.success() || output.stdout.len()>65536 {return Err(Error::IdentityUnavailable);}
    String::from_utf8(output.stdout).map_err(|_|Error::IdentityUnavailable)
}
pub async fn discover(app:&str)->Result<String>{
    #[cfg(target_os="linux")]
    {
        let _=Duration::from_secs(3);
        for path in ["/etc/machine-id","/var/lib/dbus/machine-id"]{
            if let Ok(raw)=std::fs::read_to_string(path) {
                if let Ok(id)=from_machine_id(app,&raw){return Ok(id);}
            }
        }
    }
    #[cfg(target_os="windows")]
    {
        let raw=command("reg.exe",&["query",r"HKLM\SOFTWARE\Microsoft\Cryptography","/v","MachineGuid","/reg:64"]).await?;
        for line in raw.lines(){if line.contains("MachineGuid"){if let Some(v)=line.split_whitespace().last(){return from_machine_id(app,v);}}}
    }
    #[cfg(target_os="macos")]
    {
        let raw=command("/usr/sbin/ioreg",&["-rd1","-c","IOPlatformExpertDevice"]).await?;
        for line in raw.lines(){if line.contains("\"IOPlatformUUID\""){if let Some((_,v))=line.split_once('='){return from_machine_id(app,v.trim().trim_matches('"'));}}}
    }
    Err(Error::IdentityUnavailable)
}
