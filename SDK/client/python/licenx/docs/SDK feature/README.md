# Primary LicenX SDK — Source and Feature Map

> **Repository-only source/audit map:** not included in the built source ZIP or the wheel's declared package data. Older dated per-module summaries may describe earlier versions; use the current 1.2.9 implementation and the maintained [API reference](../../../docs/API_REFERENCE.md) when they disagree.

**Single supported Python SDK:** `licenx`, using literal app-root `licenx.config.py` and a verified wheel or primary source kit.


## SDK modules

| Source | Responsibility |
| --- | --- |
| [`__init__.py`](package-init.md) | Public SDK exports and version |
| [`client.py`](client.md) | `XLicenseClient` application facade |
| [`config.py`](config.md) | Python-first/legacy configuration |
| [`server.py`](server.md) | HTTPS transport and signature verification |
| [`login.py`](login.md) | Online login and authorization |
| [`logout.py`](logout.md) | Best-effort device unbind |
| [`device.py`](device.md) | HWID and local device metadata |
| [`storage.py`](storage.md) | Heartbeat and nonpersistent session handling |
| [`offline.py`](offline.md) | Online and limited outage/clock policy |
| [`example_app.py`](example-app.md) | Minimal example app |
| [`requirements.txt`](requirements.md) | Dependencies |
| `realtime.py` | Optional WebSocket ticket, signed snapshot, event checks and signed HTTPS fallback; source-only feature overview (see repository `SDK/client/python/docs/CONFIGURATION.md`) |
| `diagnostics.py` | Bounded process-local diagnostics and allowlisted TLS metadata |

## Tests and diagnostics

- [Primary test/diagnostic console](diagnostic-console.md) and [test README](test-readme.md).
- [Login cleanup](test-login-cleanup.md), [heartbeat](test-heartbeat.md), [signature verification](test-signature-verification.md), [transport security](test-secure-transport.md), [session storage](test-storage-security.md) and [README contract](test-readme-quick-start.md).
- [Historical audit record](AUDIT_SUMMARY.md) documents prior evidence and may mention the older reference tree; it is **not** current production certification.

Run the primary tests from repository root:

```bash
# In a disposable virtual environment, from repository root:
python -m pip install "./SDK/client/python/licenx[realtime,requests]"
python -m unittest discover -s SDK/client/python/licenx/test -p "test_*.py"
```

## Additional current coverage

| Source/test | Responsibility |
| --- | --- |
| `realtime.py` / `test_realtime.py` / `test_wss_tls_trust.py` | Strict OS+certifi TLS, ticket/signed snapshot, negative TLS cases, reconnect |
| `diagnostics.py` / `test_safe_diagnostics.py` | Bounded 64-entry local safe diagnostics; numeric TLS metadata, no authorization |
| `test_network_recovery.py` / `test_lx_s02_lifecycle.py` | Both modes pause and recover after unverified outages; stale responses, retry and pending logout |
| `test_device_stats.py` | Explicit flat report capability, redaction and safe errors |
| `test_python_config.py` | Literal Python config parsing, validation and discovery |

See the maintained [API](../../../docs/API_REFERENCE.md) and [configuration](../../../docs/CONFIGURATION.md) references for signatures and defaults. Historical reports are not present-day CI receipts.
