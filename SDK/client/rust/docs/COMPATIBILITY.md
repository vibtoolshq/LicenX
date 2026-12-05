# Compatibility (candidate)

Target: native Windows, Linux and macOS with Rust 1.93.0/Tokio and HTTPS/WSS. Exact hosted platform results must be attached to the candidate before claiming support. Native probe: Windows MachineGuid, Linux machine-id, macOS IOPlatformUUID; explicit host identity supported. This differs from Python motherboard/disk/CPU/MAC fingerprint; same-machine migration is not automatically compatible. Unsupported or missing IDs fail closed.

Wire: existing Node VPS API signed flat JSON with RSA/Ed25519 and optional WSS flags; Python remains v1.2.9. Cloudflare runtime and production server parity are not newly verified. Browser/WASM not implemented. No forward proxy support in candidate; OS/WebPKI/additional CA strict trust. No offline first login, no automatic durable key storage, no guaranteed process-exit logout, no broad OS/hardware parity claim. No official registry package before separate release approval.
