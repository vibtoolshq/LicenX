# LicenX Rust SDK (v1.0.0 candidate)

Native asynchronous licensing SDK for existing LicenX HTTPS/WSS endpoints. This branch is a development candidate, not an official released package. Rust 1.93.0, Tokio runtime; no Python or server changes.

Start with [Quick start](docs/QUICK_START.md), [English guide](docs/GUIDE_EN.md) or [বাংলা গাইড](docs/GUIDE_BN.md). See [API](docs/API_REFERENCE.md), [security](docs/SECURITY.md) and [compatibility](docs/COMPATIBILITY.md).

Workspace:
- crates/licenx-core: flat signed protocol, policy, canonical bytes, public-key verification and session state.
- crates/licenx-native: HTTPS/WSS, identity, worker, redacted diagnostics and explicit stats.
- examples/cli: host-piped key; validates, pings, then explicitly releases.

The SDK is not a trusted enforcement boundary against a modified client. Never distribute a server private key. No plaintext license-key persistence or automatic migration from Python HWID. The separate [browser extension adapter](../browser-extension/README.md) is included in the Phase-02 candidate; native WSS remains unchanged.
