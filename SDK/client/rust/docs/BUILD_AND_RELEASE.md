# Build and release (v1.0.0 candidate)

Authorized GitHub-hosted qualification uses Rust 1.93.0 and frozen Cargo.lock. Cargo packages licenx-core and licenx-native together, and the final workflow installs the exact archive bytes in a disposable consumer. The private WASM bridge is not a registry package. Final evidence includes dependency notices, SHA256, SBOM and unsigned source/toolchain provenance. No local PC/RDP build or production contact.

The SDK-specific release preflight is read-only and tag-scoped. Verify crates.io name/version and authenticated publishing authority; owner approval and exact package bytes are mandatory. Core must be published before native, only after separate authorization. No automatic merge, tag, publication or deployment. Python v1.2.9 remains unchanged.

[English guide](GUIDE_EN.md) · [বাংলা গাইড](GUIDE_BN.md) · [Compatibility](COMPATIBILITY.md)
