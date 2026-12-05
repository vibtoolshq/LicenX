# Integration examples

Runnable workspace CLI: cargo run --locked -p licenx-example-cli -- /path/config.json [trusted-ca.pem]. Pass license key through host-owned stdin pipe, not CLI arguments. See examples/cli/src/main.rs. Do not put real keys in shell history, source, CI, or logs.

Desktop/Tauri host integration pattern (framework-independent, not a bundled desktop application):
```rust
use licenx_native::Client;
async fn protected_action(client: &Client) -> bool {
    client.is_authenticated().await
}
async fn connection_label(client: &Client) -> String {
    format!("{:?}", client.connection_state().await)
}
```
Store a Client handle in host state, use async commands to call login/logout/ping, check authorization on every protected operation, do not expose raw key/proof to untrusted renderer. For automatic login the host retrieves its own encrypted saved key and calls auto_login; the SDK has no disk vault. For realtime set useWebSocket=true and provision server App flag separately. For explicit stats use serde_json::json!({"jobs_completed": 3}) with report_stats; no secrets or identifiers. For errors display the stable Error code, not key material.
