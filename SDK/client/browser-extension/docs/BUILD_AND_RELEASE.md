# Build and package

Qualification uses authorized GitHub-hosted runner only. Rust 1.93.0, wasm32-unknown-unknown, wasm-bindgen crate/CLI 0.2.130, Cargo.lock, Node 22 and npm lock. From SDK/client/browser-extension on approved build environment:

```sh
npm ci
npm run build
npm run package
```

Build creates local dist/ JS, TypeScript declarations and optimized WASM (custom wasm-release profile, LTO/size/strip), build-info.json raw/gzip bytes and SHA256. Package creates ignored pkg/ Chrome/Firefox ZIPs and npm tarball with SHA256SUMS; no publish. 500 KiB optimization target is not a hard gate; report actual bytes. Qualification uses generated public vectors from frozen Node signer, ephemeral local HTTPS certificates and installed Chromium/Firefox extensions. Fixture configuration/test scripts are not in package artifacts. No live license/customer data. Registry ownership, final dependency/SBOM/license audit and release are separate Phase-03 approval.
