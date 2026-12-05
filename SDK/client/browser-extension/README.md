# LicenX browser extension SDK — v1.0.0 candidate

A local WebAssembly build of the accepted Rust core, with a typed JS/TS adapter for Chromium MV3 service workers and Firefox MV3 event pages. Signed HTTPS only; no native browser WSS, remote code, hardware fingerprint, or automatic persistent license storage. This is candidate source, not a registry release.

[Quick start](docs/QUICK_START.md) · [English](docs/GUIDE_EN.md) · [বাংলা](docs/GUIDE_BN.md) · [API](docs/API_REFERENCE.md) · [Security](docs/SECURITY.md) · [Lifecycle](docs/LIFECYCLE.md).

Use a privileged extension background, not a content script or arbitrary web page. Host permission must be exact, local WASM CSP must allow WebAssembly only, and server-side authorization remains authoritative. See examples/chrome and examples/firefox for standalone manifests. Use only reviewed qualification artifacts; fill the public config and exact HTTPS host in the manifest yourself. No real keys in source.
