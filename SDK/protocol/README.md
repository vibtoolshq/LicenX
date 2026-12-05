# Shared protocol

[Contract](CONTRACT.md) and [security](SECURITY.md) describe the existing server/Python wire contract used by the Rust candidate. [Golden vector harness](test-vectors/README.md) imports the actual frozen Node signer; [mock server](tests/mock-server.mjs) is a synthetic HTTPS/WSS fixture only. Existing server and Python source remain authoritative. No production keys or live calls are used in qualification.
