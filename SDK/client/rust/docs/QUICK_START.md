# Quick start

Candidate source only; no crates.io package claim. Clone the reviewed candidate source and add a path dependency to the native crate in your application Cargo.toml:

```toml
[dependencies]
licenx-native = { path = "/path/to/LicenX/SDK/client/rust/crates/licenx-native" }
tokio = { version = "1", features = ["rt-multi-thread", "macros"] }
```

Copy ../licenx.config.example.json to licenx.config.json in your application; set the HTTPS origin, application slug, actual application version and independently trusted server public PEM. Do not copy a private key or API token. Default transport is signed HTTPS.
```rust
use licenx_native::{Client, Config, Result};
async fn run(config: &str, host_key: &str) -> Result<()> {
    let client = Client::new(Config::from_json(config)?, None).await?;
    client.login(host_key).await?;
    client.ping().await?;
    if client.is_authenticated().await {
        // Enable licensed operations in your host application.
    }
    let _outcome = client.logout().await?;
    Ok(())
}
```
Run inside a Tokio runtime. Always inspect LogoutOutcome; RemoteUnconfirmed is not a server slot-release receipt. Never grant access from has_login_session alone.
