# Transport and Signed Protocol

Source: `SDK/client/python/licenx/server.py`

## Transport

`ServerCommunicator` normalizes the configured base URL and builds `/api/v1/license/*` endpoints. Remote HTTP is rejected before credentials are sent; HTTP is allowed only for localhost/loopback development targets. TLS certificate verification uses the platform defaults and is not disabled.

If installed, `requests` is preferred. Otherwise, POST and GET use `urllib` with JSON bodies, explicit timeouts, and a default SSL context. Install `cryptography` for response signature verification; missing crypto support causes signed responses to fail closed. `requests` is optional for HTTP transport.

## Validation and Heartbeat

`validate_license()` requires nonblank `config.app_version`, sends the normalized key, HWID, minimal device metadata, app scope, client timestamp, and client version, then verifies a successful signed payload using only configured `public_key_pem`. Any `public_key` in the server response is discarded as untrusted.

`ping_heartbeat()` adds a fresh random nonce and accepts only an active, correctly signed response echoing that nonce. Transient service/network failures are classified for the worker's grace policy; TLS errors, malformed responses, and failed signatures do not receive that grace; they pause authorization rather than proving a terminal denial. A verified terminal denial ends the session.

`send_logout()` uses **only** a RAM-held, signed-session-bound one-use Bearer proof with `POST /api/v2/license/logout`. If the proof is missing it may obtain one via a fresh verified heartbeat; HTTP 403 allows one proof renewal via another verified heartbeat. The client does **not** fall back to anonymous `/api/v1/license/logout` or `/api/v1/license/deactivate`. `_safe_response()` strips backend details from failed responses and preserves a request ID only when it matches UUID syntax. Public `LoginResult.request_id` exposes this safe correlation value; no diagnostic header is sent.

## Cryptographic Format

The signature payload is canonical sorted compact JSON (`sort_keys=True`, separators `(',', ':')`). The client supports RSA PKCS#1 v1.5 with SHA-256 and Ed25519, through `cryptography`. Keep the matching public key in trusted config and rotate it through a trusted distribution process.

## Optional integrations

`request_stats_capability(license_key, hwid, telemetry)` obtains a signed RAM-only report capability, and `send_stats(stats)` submits a bounded flat snapshot. `get_diagnostics()` returns a bounded process-local list; `record_diagnostic` / `send_diagnostic` are lower-level safe-code helpers, never authorization decisions. The realtime extra declares `websocket-client>=1.7,<2` and `certifi>=2024.2.2`. WSS uses a per-connection SSL context with system plus certifi roots, required certificates and hostname checks. Missing/corrupt CA data, untrusted chains and hostname errors fail closed; HTTPS fallback requires a fresh verified signed heartbeat. No global CA override or TLS bypass.
