#![forbid(unsafe_code)]
mod client;
pub mod device;
pub mod diagnostics;
mod realtime;
pub mod transport;
mod worker;
pub use client::{Client, LogoutOutcome};
pub use licenx_core::{Config, Error, Result, session::State};
