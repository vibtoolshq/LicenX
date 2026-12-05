# Configuration

Literal JSON only; no executable configuration. Config::from_json rejects unknown or invalid fields. Direct Config construction is validated by Client.

| Field | Requirement / default |
|---|---|
| server_url | HTTPS origin, no userinfo/query/fragment/path; from_json normalizes trailing slash or /api |
| public_key_pem | Independently verified SPKI RSA 2048–4096 or Ed25519 public PEM; literal newline or escaped newline |
| app_name | Exact app slug, trimmed 1–128 bytes |
| app_version | Actual host application version, trimmed 1–128 bytes |
| ping_interval_seconds | integer 60–1200, default 1200 |
| offline_grace_seconds | integer 0–3600, default 0; bounded existing session only |
| request_timeout_seconds | integer 1–35, default 10; heartbeat capped at 20 |
| useWebSocket | boolean, default false |

TLS uses OS roots plus WebPKI; optional Client::with_ca adds an explicit CA, never disables verification. Native transport does not follow redirects or inherit forward proxy settings; an HTTPS reverse proxy is normal. Do not set grace longer than App lease permits. The server's historic 72-hour grace field is not offline authorization.
