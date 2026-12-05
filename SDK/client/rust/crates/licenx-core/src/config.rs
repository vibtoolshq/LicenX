use crate::{crypto::TrustedKey, Error, Result};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub server_url: String,
    pub public_key_pem: String,
    pub app_name: String,
    pub app_version: String,
    #[serde(default = "default_ping")]
    pub ping_interval_seconds: u64,
    #[serde(default)]
    pub offline_grace_seconds: u64,
    #[serde(default = "default_timeout")]
    pub request_timeout_seconds: u64,
    #[serde(default, rename = "useWebSocket")]
    pub use_websocket: bool,
}
fn default_ping() -> u64 { 1200 }
fn default_timeout() -> u64 { 10 }
impl Config {
    pub fn from_json(raw: &str) -> Result<Self> {
        let mut value: Self = serde_json::from_str(raw).map_err(|_| Error::ConfigInvalid)?;
        value.app_name = value.app_name.trim().to_owned();
        value.app_version = value.app_version.trim().to_owned();
        value.server_url = value.server_url.trim().trim_end_matches('/').trim_end_matches("/api").to_owned();
        value.validate()?;
        Ok(value)
    }
    pub fn validate(&self) -> Result<()> {
        self.base_url()?;
        TrustedKey::from_pem(&self.public_key_pem)?;
        if self.app_name.trim() != self.app_name || self.app_name.is_empty() || self.app_name.len() > 128
            || self.app_version.trim() != self.app_version || self.app_version.is_empty() || self.app_version.len() > 128
            || !(60..=1200).contains(&self.ping_interval_seconds)
            || self.offline_grace_seconds > 3600 || !(1..=35).contains(&self.request_timeout_seconds) {
            return Err(Error::ConfigInvalid);
        }
        Ok(())
    }
    pub fn base_url(&self) -> Result<Url> {
        let url = Url::parse(&self.server_url).map_err(|_| Error::ConfigInvalid)?;
        if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty()
            || url.password().is_some() || url.query().is_some() || url.fragment().is_some()
            || url.path() != "/" {
            return Err(Error::ConfigInvalid);
        }
        Ok(url)
    }
}
