# Security

- Configured public key is trust anchor; response public_key ignored. RSA PKCS1v15 SHA256 and Ed25519 verification, nonce, key/app/HWID binding; strict signed terminal denial subset. Duplicate keys, nested/floating signed shapes, invalid UTF-8, oversized messages and unsafe integers rejected.
- HTTPS/WSS strict TLS CA and hostname checks; no HTTP production exception, redirects, insecure retry, secret in URL, or Origin spoofing. Tickets are 30s one-use server capabilities. No browser WSS.
- No offline initial login. Monotonic deadlines and signed time; unverified response pauses immediately. WSS events trigger signed HTTPS recheck; unsigned welcome and pong never authorize.
- No persistent license key, private key, proof, ticket, stats token or raw server error export. Host must avoid sensitive metric values and provide secure optional storage; memory redaction is best effort, not a hardened hardware vault.
- Logout uses one-use v2 bearer, not v1 fallback. Session replacement serialized; failed cleanup clearly pending. Forced process exit cannot guarantee remote release.
- SDK code and HWID can be modified by a hostile client. Real authorization belongs at the server; never use a local licensing check alone for protected server resources.

See [shared security contract](../../../protocol/SECURITY.md).
