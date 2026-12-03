# LicenX Python SDK — Public API Reference

**Single supported Python SDK:** `licenx`, using literal app-root `licenx.config.py` and a verified wheel or primary source kit.


```python
from licenx import SDKConfig, XLicenseClient, LoginResult

client = XLicenseClient()  # Discover app-root licenx.config.py
result: LoginResult = client.login("YOUR_LICENSE_KEY")
if result.success:
    print(client.get_tier())
    client.ping()  # Optional; background heartbeat starts on successful login
    client.logout()
```

| Name | Responsibility |
| --- | --- |
| `SDKConfig` | Config model; `from_discovered_file()` and `from_python_file(path)` for Python-first config |
| `XLicenseClient(config=...)` | Create client with explicit config, or use default discovery |
| `client.login(key)` | Online, signed license validation and device authorization |
| `client.auto_login()` | Retry saved session if available; this SDK does not persist license keys |
| `client.ping()` | Send a signed-challenge heartbeat |
| `client.logout()` | Request remote release of device binding |
| `client.get_tier()`, `client.get_hwid()` | License tier and bound HWID information |
| `LoginResult` | `success`, `status_code`, `message`, `code`, `hwid`, optional `request_id` |

**Trust boundary:** Configure the real client `app_version` and an administrator-provided `public_key_pem`; do not accept signing keys from the same unauthenticated response you are trying to verify. Initial login requires online verification. The customer PIN is not needed for the client login route.

Full integration docs: [English](../licenx/docs/GUIDE_EN.md) · [বাংলা](../licenx/docs/GUIDE_BN.md).

## Complete package-root export inventory (source v1.2.9)

`licenx/__init__.py` lists **12** public names in `__all__`. The following aliases are the same underlying classes, not independent implementations.

| Import name | Implementation | Consumer responsibility |
| --- | --- | --- |
| `XLicenseClient` | `client.py:XLicenseClient` | Recommended facade; online signed login, status and cleanup |
| `SDKConfig` | `config.py:SDKConfig` | Configuration model/loaders |
| `DeviceManager` | `device.py:DeviceManager` | Deterministic local HWID and opt-in telemetry |
| `ServerCommunicator` / `ServerClient` | `server.py` | Low-level signed HTTP transport; `ServerClient` is an alias |
| `BackgroundLicenseWorker` / `LicenseStorage` | `storage.py` | Background heartbeat + in-memory lease/grace; alias, no key persistence |
| `OfflineGuard` / `OfflineLicenseManager` | `offline.py` | Local clock check and online-policy helper; alias, **not** an offline login mode |
| `LoginManager` / `LoginResult` | `login.py` | Lower-level online login manager and result dataclass |
| `LogoutManager` | `logout.py` | Logout/release and best-effort exit hooks |

`SDKConfigError` is **not exported by the root package**; import it using `from licenx.config import SDKConfigError`. `RealtimeLicenseWorker` and `SafeDiagnosticBuffer` are importable implementation modules but not in the root `__all__`; applications normally use the facade. All methods below are **synchronous**; realtime/heartbeats use daemon threads internally.

## `XLicenseClient` exact constructor

```text
XLicenseClient(
    config_path=None, config=None, app_name=None, server_url=None,
    public_key_pem=None, auto_logout_on_exit=None, auto_save_session=None,
    enable_background_heartbeat=None, ping_interval_seconds=None,
    offline_grace_seconds=None, on_license_revoked=None, app_version=None,
    useWebSocket=None, on_connection_state_change=None,
)
```

`config_path` accepts a path or an `SDKConfig` instance (legacy positional form); `config=` takes an `SDKConfig` object. If neither is provided, discovery searches the working directory, application entry-point directory and supported executable location. Supplying `app_name` or `server_url` without a config constructs a fresh `SDKConfig`, using remaining constructor options. When an existing config is supplied, `app_version=` and `useWebSocket=` explicitly override its respective attributes; other optional constructor flags are **not all applied as overrides** to an existing config. Set those fields on the `SDKConfig` object instead. `useWebSocket` must be an actual Boolean.

`on_license_revoked(reason: str)` is an optional application callback; `on_connection_state_change(state: str)` is meaningful in opted-in realtime mode. These callbacks may run from background workers. In Qt/Tkinter/other GUI hosts, dispatch UI changes to the main thread.

## Facade methods, parameters and results

| Method | Actual return | Important behavior |
| --- | --- | --- |
| `login(license_key: str, pin: Optional[str] = None)` | `LoginResult` | Online signed validate; may bind device; legacy `pin` is **accepted but ignored** |
| `auto_login()` | `LoginResult` | Usually `NO_SAVED_SESSION` (404); no disk key persistence |
| `logout(clear_saved_license: bool = True)` | `bool` | Stops monitoring/WSS, clears local auth, requests v2 remote release; `False` means remote unbind not confirmed |
| `ping()` | `Dict[str, Any]` | Nonce-bound signed heartbeat response or failure dict; without key returns `{"valid": False, "code": "NOT_AUTHENTICATED", ...}` |
| `is_authenticated()`, `is_valid()` | `bool` | Both modes check current authorization/grace; HTTP-only uses remaining monotonic grace and pause flag; never use cached tier/payload as permission |
| `has_login_session()` | `bool` | **UI-only in-memory continuity**, not permission for licensed operations |
| `get_connection_state()` | `str` | `HTTP_ONLY` when WSS off; opt-in states may include initial `HTTP_ONLY`, `CONNECTING`, `CONNECTED`, `RECONNECTING`, `HTTP_FALLBACK`, `OFFLINE_GRACE`, `PAUSED_UNVERIFIED`, `INVALIDATED` |
| `get_license_info()` | `Optional[Dict[str, Any]]` | Last verified response payload; WSS denies it while unauthorized, HTTP-only may retain cached data. Never an authorization gate |
| `get_tier()` | `str` | Tier from last payload (default `Standard`); string `None` if unavailable. HTTP-only may retain stale display metadata while paused |
| `get_hwid()` | `str` | Current process-cached local hardware fingerprint |
| `get_device_telemetry()` | `Dict[str, Any]` | Local device info without optional public-IP lookup by default; treat as sensitive |
| `report_stats(stats: Dict[str, Any])` | `Dict[str, Any]` | Explicit nonsecret flat stats; requires authorization and a signed RAM-only report capability; returns safe failure codes |
| `get_current_key()` | `Optional[str]` | **Raw active license credential** in process memory; never log or upload |

An active-session replacement validates the candidate first using a separate communicator. Failed validation preserves the existing session and worker. A different verified key is installed only after confirmed proof-bound release of the old slot; if release is unconfirmed, the existing UI session is retained, authorization requires signed re-verification, and candidate cleanup is best-effort. Same-key revalidation does not unbind the current device. A late reply for a changed session is rejected. A pending release from explicit logout must be reconciled before a new binding; `PREVIOUS_SESSION_LOGOUT_FAILED` (503) can block login.

### `LoginResult` dataclass

```text
LoginResult(
    success: bool,
    status_code: int,
    message: str,
    code: str,
    license_data: Optional[Dict[str, Any]] = None,
    hwid: Optional[str] = None,
    license_key: Optional[str] = None,
    request_id: Optional[str] = None,
)
```

Use `success` for the initial login decision, and `is_authenticated()` / `is_valid()` before subsequent protected operations. On denied results, `status_code` is HTTP-style and `code` is a sanitized machine-readable identifier; optional `request_id` is for support correlation, **not** authentication. Both `license_data` and `license_key` may contain sensitive values.

## Configuration and lower-level class contracts

- `SDKConfig` has source-defined dataclass fields/defaults in `config.py:SDKConfig`; details and error codes are in [Configuration](CONFIGURATION.md).
- `SDKConfig.from_discovered_file()`, `from_config_path(config_path=None)`, `from_python_file(config_path)`, `from_json_file(config_path)`, legacy `from_file(config_path=None)`, and `export_to_file(file_path)` are available. Missing discovery returns defaults with **no trusted key**, not a licensed session.
- `DeviceManager.get_hwid()`, `get_device_telemetry(include_public_ip=False)`, `get_validation_telemetry()`, `get_full_telemetry()`, `get_public_ip()`, and platform-probe helpers are synchronous class methods. Full telemetry explicitly contacts a third-party IP service and may fall back to a LAN IP value labeled `public_ip`.
- `ServerCommunicator(config: SDKConfig)` exposes `validate_license(license_key, hwid, telemetry, pin=None) -> (bool, int, dict)`, `ping_heartbeat(license_key, hwid) -> (bool, dict)`, `send_logout(license_key, hwid) -> bool`, `verify_signature(payload, signature_b64) -> bool`, `canonical_json(data) -> str`, `request_stats_capability(license_key, hwid, telemetry) -> dict`, `send_stats(stats) -> dict`, `record_diagnostic(stage, code, attempt=0, verify_code=None)`, `send_diagnostic(bearer_token, stage, code, attempt=0, verify_code=None)` and bounded `get_diagnostics()`. The latter diagnostic interfaces are lower-level, not facade authorization APIs. The legacy `pin` argument is ignored in the signed license flow. `send_logout` uses **only signed-session-proof v2 logout**; no anonymous v1/deactivate fallback.
- `BackgroundLicenseWorker(app_name, ping_interval_seconds=1200, offline_grace_seconds=0, on_invalidated=None, on_heartbeat_success=None)` manages `start_monitoring(server_communicator, license_key, hwid)`, `stop_monitoring()`, `is_authorized()`, and opt-in realtime helpers. `save_session()` only clears, and `load_saved_session()` returns `None` after removing any legacy file.
- `LoginManager(config, communicator, storage)` provides `login(license_key, pin=None)` and `auto_login()`. `LogoutManager(communicator, storage, auto_logout_on_exit=True)` provides `logout(license_key=None, clear_saved_data=True)`, `has_pending_release()`, `retry_pending_logout()`, and process-exit hooks.
- `OfflineGuard.is_clock_tampered(server_time_ms, max_drift_minutes=15.0)`, `verify_clock(server_time_ms=0, max_drift_minutes=15.0)`, `check_online_policy(strict_online_only=True)` are helpers. They cannot authorize offline initial login; a missing timestamp is treated as no drift detected.

## Verified and non-verified errors

`SDKConfigError(code, message)` is a `ValueError` subclass raised by config file/schema/trust-anchor parsing. Observed codes: `CONFIG_FILE_NOT_FOUND`, `CONFIG_FILE_READ_ERROR`, `CONFIG_PARSE_ERROR`, `CONFIG_SCHEMA_ERROR`, `CONFIG_VALUE_ERROR`, `CONFIG_SOURCE_AMBIGUOUS`. Invalid policy integers and `useWebSocket` may raise plain `ValueError` when constructing `SDKConfig` directly. Transport failures are generally converted to safe response dictionaries such as `SSL_ERROR`, `TIMEOUT`, `SERVER_UNREACHABLE`, `REQUEST_ERROR`; signature and challenge rejection never authorize a session. `logout() == False` must be handled separately from `LoginResult.success`.

**Evidence:** `SDK/client/python/licenx/{__init__,client,config,login,logout,server,storage,device,offline,realtime}.py`, and targeted tests in `test/`. Signatures/defaults are checked against source. Constructor and dataclass blocks are signature notation, not executable snippets. Current README contract tests use mocked login; live examples are not production acceptance.

## Authorization, errors and recovery

For both HTTP-only and WSS-opted-in clients, a transient transport outage may retain the in-memory UI session. Only recognized transient errors can use the configured bounded grace; a TLS/signature/protocol failure pauses authorization without granting grace. Grace expiry pauses protected operations, not necessarily the UI login. A freshly verified signed heartbeat can recover authorization; only a verified terminal denial ends the session automatically. Check `is_authenticated()` / `is_valid()` before protected work, not `has_login_session()`, the tier, or a cached payload. HTTP-only `get_connection_state()` returns `HTTP_ONLY` even while authorization is paused.

`report_stats()` accepts a dictionary of 1–40 nonsecret labels (up to 64 characters), scalar JSON values (strings up to 256 characters, finite numbers, bool/null; integers within ±9007199254740991), up to 4096 UTF-8 bytes for the stats object (4608 for the wrapped body). Labels must be trimmed and nonempty; sensitive/reserved labels and control characters are rejected. Returns `STATS_ACCEPTED` on HTTP 202; failure codes include `NOT_AUTHENTICATED`, `INVALID_STATS`, `INVALID_STAT_LABEL`, `INVALID_STAT_VALUE`, `STATS_TOO_LARGE`, `STATS_RATE_LIMITED`, `STATS_NETWORK_ERROR`, `STATS_UNSUPPORTED`, `STATS_UNAVAILABLE`, `STATS_UNAUTHORIZED` and `STATS_ERROR`; never treat stats as billing or licensing proof. See `server.py:request_stats_capability/send_stats` and `test/test_device_stats.py`.

Additional source-confirmed recovery codes include `SESSION_CHANGED` for late ping or login results and `VALIDATION_UNAVAILABLE` for candidate validation exceptions. `logout()` may retain an explicit failed release in RAM for retry; force termination cannot guarantee server release.

The realtime extra declares `websocket-client>=1.7,<2` and `certifi>=2024.2.2`. WSS uses a per-connection SSL context with system plus certifi roots, required certificates and hostname checks. Missing/corrupt CA data, untrusted chains and hostname errors fail closed; HTTPS fallback requires a fresh verified signed heartbeat. No global CA override or TLS bypass.

## Lower-level maintenance signature index

These are source-derived signatures (excluding self/cls); use the facade for ordinary applications. Aliases share the same implementation. Worker/transport methods are lifecycle internals for advanced integrations, not independent permission checks. Coordinate host calls across threads; no blanket thread-safety guarantee.

### SDKConfig

Source: `config.py`.

```text
from_file(config_path: Optional[str]=None) -> 'SDKConfig'
from_json_file(config_path: str) -> 'SDKConfig'
from_config_path(config_path: Optional[str]=None) -> 'SDKConfig'
from_discovered_file() -> 'SDKConfig'
from_python_file(config_path: str) -> 'SDKConfig'
export_to_file(file_path: str) -> None
```

### DeviceManager

Source: `device.py`.

```text
get_motherboard_uuid() -> str
get_disk_serial() -> str
get_mac_address() -> str
get_cpu_info() -> str
get_local_ip() -> str
get_public_ip() -> str
get_hwid() -> str
get_device_telemetry(include_public_ip: bool=False) -> Dict[str, Any]
get_validation_telemetry() -> Dict[str, str]
get_full_telemetry() -> Dict[str, Any]
```

### LoginManager

Source: `login.py`.

```text
__init__(config: SDKConfig, communicator: ServerCommunicator, storage: BackgroundLicenseWorker)
login(license_key: str, pin: Optional[str]=None) -> LoginResult
auto_login() -> LoginResult
```

### LogoutManager

Source: `logout.py`.

```text
__init__(communicator: ServerCommunicator, storage: BackgroundLicenseWorker, auto_logout_on_exit: bool=True)
set_realtime_stop_callback(callback: Callable[[], None]) -> None
set_active_session(license_key: Optional[str], hwid: Optional[str]=None) -> None
has_pending_release() -> bool
retry_pending_logout() -> bool
logout(license_key: Optional[str]=None, clear_saved_data: bool=True) -> bool
```

### OfflineGuard

Source: `offline.py`.

```text
is_clock_tampered(server_time_ms: int, max_drift_minutes: float=15.0) -> bool
verify_clock(server_time_ms: int=0, max_drift_minutes: float=15.0) -> bool
check_online_policy(strict_online_only: bool=True) -> bool
```

### ServerCommunicator

Source: `server.py`.

```text
__init__(config: SDKConfig)
record_diagnostic(stage, code, attempt=0, verify_code=None)
get_diagnostics()
send_diagnostic(bearer_token, stage, code, attempt=0, verify_code=None)
canonical_json(data: Dict[str, Any]) -> str
verify_signature(payload: Dict[str, Any], signature_b64: str) -> bool
validate_license(license_key: str, hwid: str, telemetry: Dict[str, Any], pin: Optional[str]=None) -> Tuple[bool, int, Dict[str, Any]]
ping_heartbeat(license_key: str, hwid: str) -> Tuple[bool, Dict[str, Any]]
request_stats_capability(license_key: str, hwid: str, telemetry: Dict[str, Any]) -> Dict[str, Any]
send_stats(stats: Dict[str, Any]) -> Dict[str, Any]
send_logout(license_key: str, hwid: str) -> bool
```

### BackgroundLicenseWorker

Source: `storage.py`.

```text
__init__(app_name: str, ping_interval_seconds: int=1200, offline_grace_seconds: int=0, on_invalidated: Optional[Callable[[str], None]]=None, on_heartbeat_success: Optional[Callable[[Dict[str, Any]], None]]=None)
save_session(license_key: str, license_data: Dict[str, Any]) -> None
load_saved_session() -> Optional[str]
clear_session() -> None
start_monitoring(server_communicator, license_key: str, hwid: str) -> None
stop_monitoring() -> None
enable_realtime(on_state_change: Optional[Callable[[str], None]]=None) -> None
apply_signed_realtime_policy(keep_login: bool) -> None
get_realtime_state() -> str
is_authorized() -> bool
pause_for_signed_reverification() -> bool
enter_signed_http_fallback() -> bool
set_realtime_connected(connected: bool) -> bool
realtime_signed_heartbeat(valid: bool, data: Dict[str, Any]) -> bool
should_invalidate_for_heartbeat_failure(data: Dict[str, Any]) -> bool
record_heartbeat_success() -> None
```
