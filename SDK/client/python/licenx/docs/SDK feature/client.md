# High-Level Client Facade

Source: `SDK/client/python/licenx/client.py`

## Role and Construction

`XLicenseClient` is the application-facing facade. It composes `SDKConfig`, `ServerCommunicator`, `LoginManager`, `BackgroundLicenseWorker`, and `LogoutManager`. Construct with an explicit `SDKConfig`, a config path, a config object in the legacy `config_path` position, or the supported `app_name`/`server_url` options. `app_version=` overrides the loaded config value; it must identify the actual running app release.

```python
from licenx import XLicenseClient

# Requires an app-root licenx.config.py with a trusted public key and
# the real installed app_version; this does not work with placeholder PEM.
client = XLicenseClient()
result = client.login(input("License key: ").strip())
if not result.success:
    raise SystemExit(result.message)

try:
    print("Licensed tier:", client.get_tier())
    # Invoke the host application's protected features here.
finally:
    confirmed = client.logout()
    if not confirmed:
        print("Remote device release was not confirmed")
```

## Lifecycle Methods

- `login(license_key, pin=None)` validates a candidate before releasing an old session. The legacy PIN parameter is accepted but ignored. An active-session replacement validates the candidate first using a separate communicator. Failed validation preserves the existing session and worker. A different verified key is installed only after confirmed proof-bound release of the old slot; if release is unconfirmed, the existing UI session is retained, authorization requires signed re-verification, and candidate cleanup is best-effort. Same-key revalidation does not unbind the current device. A late reply for a changed session is rejected. A pending release from explicit logout must be reconciled before a new binding; `PREVIOUS_SESSION_LOGOUT_FAILED` (503) can block login.
- `auto_login()` asks the login manager to validate a saved key online. Current session storage intentionally persists no key, so this normally returns `NO_SAVED_SESSION` after restart.
- `logout(clear_saved_license=True)` stops the heartbeat worker, clears legacy session data when requested, and requests server unbinding.
- `ping()` checks the current key (or a legacy saved session) immediately and applies the worker's transient-outage policy. It returns the response dictionary.
- `is_authenticated()`, `is_valid()`, `get_license_info()`, `get_tier()`, `get_hwid()`, `get_device_telemetry()`, and `get_current_key()` expose current client state or local device information.

## Important Integration Notes

Use the revocation callback to disable protected features promptly. Keep license keys out of logs and telemetry; `get_current_key()` returns the active credential. On successful authentication, the client starts background monitoring only when configured. A host application should still handle process shutdown and network failures according to its own UX and must not treat a local flag as server authorization.

`ping()` may invoke the revocation callback for a failure that the worker policy treats as invalidating. Do not call it concurrently with lifecycle changes unless the application coordinates those operations.

For both HTTP-only and WSS-opted-in clients, a transient transport outage may retain the in-memory UI session. Only recognized transient errors can use the configured bounded grace; a TLS/signature/protocol failure pauses authorization without granting grace. Grace expiry pauses protected operations, not necessarily the UI login. A freshly verified signed heartbeat can recover authorization; only a verified terminal denial ends the session automatically. Check `is_authenticated()` / `is_valid()` before protected work, not `has_login_session()`, the tier, or a cached payload. HTTP-only `get_connection_state()` returns `HTTP_ONLY` even while authorization is paused.

`report_stats(stats)` is explicit and requires a verified current authorization; see [API reference](../../../docs/API_REFERENCE.md).
