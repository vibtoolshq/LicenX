---
title: "Integrating a Python application with LicenX"
order: 49
draft: false
---

# Integrating a Python application with LicenX

The maintained package is `SDK/client/python/licenx/`, version **1.2.9** in `SDK/client/python/licenx/pyproject.toml` and the flat-layout module `SDK/client/python/licenx/__init__.py`. The historic `SDK/x_license_python` tree is no longer present in this checkout.

## Install the official release

```bash
python -m pip install "licenx==1.2.9"
# Optional strict WSS support:
python -m pip install "licenx[realtime]==1.2.9"
```

New integrations must use a literal application-root `licenx.config.py`. Admin JSON is export/interchange material; legacy JSON loaders remain for existing integrations, not new-app runtime configuration. The separate diagnostic console still selects JSON explicitly.

## Install from source

```bash
python -m pip install ./SDK/client/python/licenx
```

Create an app-root `licenx.config.py` based on the maintained template. It must specify the registered application name, actual running `app_version`, HTTPS LicenX server origin, and administrator-trusted public verification key (do not retrieve it blindly at login). Check [SDK configuration](https://github.com/vibtoolshq/LicenX/blob/main/SDK/client/python/docs/CONFIGURATION.md) for the exact validated fields and discovery precedence.

## Client lifecycle

```python
from licenx import XLicenseClient

client = XLicenseClient()
result = client.login(input("License key: ").strip())
if not result.success:
    raise SystemExit(result.message)
try:
    print("Licensed tier:", client.get_tier())
finally:
    if not client.logout():
        print("Warning: remote device release was not confirmed")
```

`XLicenseClient.login` uses signed server validation, while `ping` and the heartbeat manager maintain lease policy; explicit `logout()` **requests** signed-session-proof v2 device release; its Boolean result indicates whether the remote release was confirmed. The SDK also exposes `is_authenticated`, `get_license_info`, `get_hwid` and diagnostics. The SDK intentionally does not persist customer license keys as a default auto-login mechanism; `auto_login` can report no saved session.

Optional realtime is gated by server policy and client opt-in. Network-unavailable “keep login” hints never authorize previously unverified licensed operations. Do not assume that a successful source test is a live deployment acceptance.

**Source:** `SDK/client/python/licenx/client.py`, `config.py`, `login.py`, `offline.py`, `realtime.py`, `README.md`, `SDK/client/python/docs/`, `src/server/api.ts`.

For both HTTP-only and WSS-opted-in clients, a transient transport outage may retain the in-memory UI session. Only recognized transient errors can use the configured bounded grace; a TLS/signature/protocol failure pauses authorization without granting grace. Grace expiry pauses protected operations, not necessarily the UI login. A freshly verified signed heartbeat can recover authorization; only a verified terminal denial ends the session automatically. Check `is_authenticated()` / `is_valid()` before protected work, not `has_login_session()`, the tier, or a cached payload. HTTP-only `get_connection_state()` returns `HTTP_ONLY` even while authorization is paused.

The realtime extra declares `websocket-client>=1.7,<2` and `certifi>=2024.2.2`. WSS uses a per-connection SSL context with system plus certifi roots, required certificates and hostname checks. Missing/corrupt CA data, untrusted chains and hostname errors fail closed; HTTPS fallback requires a fresh verified signed heartbeat. No global CA override or TLS bypass.

An active-session replacement validates the candidate first using a separate communicator. Failed validation preserves the existing session and worker. A different verified key is installed only after confirmed proof-bound release of the old slot; if release is unconfirmed, the existing UI session is retained, authorization requires signed re-verification, and candidate cleanup is best-effort. Same-key revalidation does not unbind the current device. A late reply for a changed session is rejected. A pending release from explicit logout must be reconciled before a new binding; `PREVIOUS_SESSION_LOGOUT_FAILED` (503) can block login.

See [current SDK API reference](https://github.com/vibtoolshq/LicenX/blob/main/SDK/client/python/docs/API_REFERENCE.md) for all facade methods including explicit opt-in `report_stats()`. Reports use a separate signed report-only capability; display them under [Manage Devices → App Statistics](devices-monitoring.md), not as a licensing signal. Legacy v1 logout/deactivate returns 403 `LOGOUT_PROOF_REQUIRED`; current SDK does not fall back to anonymous release.
