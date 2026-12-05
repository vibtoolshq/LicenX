use crate::{Config, Error, Result};
#[derive(Clone, Copy)]
pub struct Policy { pub freshness_ms: u64, pub grace_ms: u64 }
impl Policy {
    pub fn from_config(c: &Config) -> Self {
        Self { freshness_ms: c.ping_interval_seconds * 1000 + c.request_timeout_seconds.min(20) * 1000,
            grace_ms: c.offline_grace_seconds * 1000 }
    }
    pub fn server_now(anchor: (u64,u64), now: u64) -> Result<u64> {
        anchor.0.checked_add(now.checked_sub(anchor.1).ok_or(Error::InvalidResponse)?).ok_or(Error::InvalidResponse)
    }
}
