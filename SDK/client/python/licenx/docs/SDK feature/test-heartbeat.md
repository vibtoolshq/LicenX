# Heartbeat and Grace Tests

Test source: `SDK/client/python/licenx/test/test_heartbeat.py`

This suite verifies signed heartbeat behavior and worker lifecycle. Coverage includes RSA/Ed25519 nonce-bound responses, missing/tampered/wrong nonces, unsafe server-supplied transient labels, TLS and security failures, transient outage grace expiry and reset on success, worker transport failure, stopping from a callback without self-join, and on-demand `client.ping()` invalidation/grace behavior.

Current source: verified terminal denial invalidates, whereas an unverifiable response pauses authorization without UI logout. Only recognized transient outage codes can use bounded grace. The network-recovery suite covers these additional current contracts. Tests use generated or mocked keys and transport, not a live service. Run with `python -m unittest discover -s SDK/client/python/licenx/test -p "test_heartbeat.py"` from repository root after installing the source SDK in an isolated environment.
