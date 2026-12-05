# Compatibility — candidate

Browser target: Chromium MV3 module service worker, Firefox MV3 nonpersistent module background. Supported exact browser versions require observed hosted test receipts; no Edge/Brave/Safari/store-distribution assertion. Temporary Firefox add-on installation is development testing only. storage.session support required for opt-in; otherwise default RAM-only. Browser trust store supplies TLS roots, no custom insecure options. Local WebAssembly and CSP support required.

No browser WebSocket under current native ticket contract; signed HTTPS only. No native hardware fingerprint or automatic Python/Rust native device equivalence. Actual existing backend integration, store/registry package distribution and production parity are separate gates. Existing Python v1.2.9 and native WSS unchanged.
