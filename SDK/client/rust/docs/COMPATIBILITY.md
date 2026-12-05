# Compatibility (candidate)

Target: native Windows, Linux and macOS with Rust 1.93.0/Tokio and HTTPS/WSS. Exact hosted platform results must be attached to the candidate before claiming support. Native probe: Windows MachineGuid, Linux machine-id, macOS IOPlatformUUID; explicit host identity supported. This differs from Python motherboard/disk/CPU/MAC fingerprint; same-machine migration is not automatically compatible. Unsupported or missing IDs fail closed.

Wire: existing Node VPS API signed flat JSON with RSA/Ed25519 and optional WSS flags; Python remains v1.2.9. Cloudflare runtime and production server parity are not newly verified. Browser/WASM is a separate signed HTTPS candidate; browser WSS is unsupported. No forward proxy support in candidate; OS/WebPKI/additional CA strict trust. No offline first login, no automatic durable key storage, no guaranteed process-exit logout, no broad OS/hardware parity claim. No official registry package before separate release approval.

Prior accepted native fixture matrix: Linux x64, Windows x64, macOS ARM64. Final package consumer and actual backend qualification require separate receipts.


## Qualified build boundary

Native Rust source distributions are qualified with stable Rust 1.93.0 and the exact tested dependency graph. Nightly/AVX-512 curve25519-dalek 4.1.3 builds are outside qualification (RUSTSEC-2026-0620). The SDK uses RSA public-key signature verification only; private-key signing/decryption and independent downstream RSA uses are outside the Marvin advisory applicability decision. Retain the raw advisory report; this is not a blanket vulnerability-free claim. Tokio 1.51.6 and maintained rustls PEM parsing require hosted verification before release.
