# Configuration

Config is the shared literal JSON shape; options are passed separately to Client.create or registerBackground.

| Field | Value |
|---|---|
| server_url | HTTPS origin only; exact port/origin pinned; optional trailing /api normalized |
| public_key_pem | owner-verified SPKI RSA 2048–4096 or Ed25519 PEM |
| app_name / app_version | exact trimmed slug / actual host version, 1–128 bytes |
| ping_interval_seconds | 60–1200, default 1200 |
| offline_grace_seconds | 0–3600, default 0; no offline initial login |
| request_timeout_seconds | 1–35, default 10, ping max 20 |
| useWebSocket | false or omitted; true returns UNSUPPORTED_TRANSPORT |
| options.retainSession | false default; true requires restricted storage.session |
| popupPath | exact trusted extension popup path, default popup.html |

Use the browser trust store; no extra CA or TLS bypass API. Match pattern https://hostname/* scopes a host (browser-specific port behavior); Fetch pins exact configured origin including port. The SDK will not request broad permissions automatically. Do not include secrets in config.
