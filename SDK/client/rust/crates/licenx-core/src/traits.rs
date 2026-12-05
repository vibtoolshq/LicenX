use crate::Result;
pub trait Clock { fn monotonic_ms(&self) -> u64; }
pub trait NonceSource { fn next_nonce(&mut self) -> Result<String>; }
