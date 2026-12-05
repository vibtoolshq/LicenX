---
title: "Browser WASM SDK"
order: 52
draft: false
---

# Browser WASM SDK

Candidate v1.0.0 extension SDK uses local WASM shared Rust verification, typed background lifecycle, stable installation identity and signed HTTPS. Chromium MV3 and Firefox MV3 examples use narrow host permission, local CSP, RAM-only credentials by default and explicitly optional restricted session recovery. Browser WSS is not supported by the existing native ticket contract. Do not put license/private keys in config or use local checks as server authorization.

[Browser SDK integration guides](https://github.com/vibtoolshq/LicenX/tree/sdk/rust-wasm-01/SDK/client/browser-extension/docs). Official package publication and actual existing backend integration remain separately gated.
