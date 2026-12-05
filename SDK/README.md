# LicenX SDKs

- [Python SDK](client/python/) — existing maintained v1.2.9; unchanged.
- [Rust SDK](client/rust/README.md) — v1.0.0 candidate source, not released.
- [Shared protocol](protocol/CONTRACT.md) — frozen API and verification contract.

Rust native uses a platform-neutral core. [Browser extension WASM SDK](client/browser-extension/README.md) — candidate adapter, signed HTTPS only. No production service change is required for native integration.

Browser SDK uses the same Rust core. No official Rust/browser package release yet.
## Final distribution boundary

Final hosted qualification prepares two crate archives and browser NPM/ZIP packages with checksums, notices, SBOM and provenance. Registry authority and exact v1.0.0 availability must be confirmed before separately authorized publication. Publish core before native. See [native release guide](client/rust/docs/BUILD_AND_RELEASE.md) and [browser release guide](client/browser-extension/docs/BUILD_AND_RELEASE.md). No official new SDK release has been made.
