# Session Storage and Heartbeat Worker

Source: `SDK/client/python/licenx/storage.py`

## Persistence Policy

`BackgroundLicenseWorker` owns the session lifecycle and monitoring thread. It currently rejects persistent license-key storage: `save_session()` clears instead of writing, while `load_saved_session()` deletes any legacy temp session and returns `None`. `clear_session()` removes the app-specific temp file best-effort. This is why auto-login cannot restore a license after restart; a secure OS credential-store implementation is not present.

## Heartbeat Scheduling

The worker validates interval (60–1200 seconds) and grace (0–3600 seconds) before use. `start_monitoring()` replaces an old worker, records the communicator/key/HWID and starts a daemon thread. The thread waits the configured interval, sends a signed challenge ping, and stops on invalidation or explicit stop. Shutdown avoids joining the worker from itself.

## Grace Semantics

Offline grace defaults to zero. For both HTTP-only and WSS-opted-in clients, a transient transport outage may retain the in-memory UI session. Only recognized transient errors can use the configured bounded grace; a TLS/signature/protocol failure pauses authorization without granting grace. Grace expiry pauses protected operations, not necessarily the UI login. A freshly verified signed heartbeat can recover authorization; only a verified terminal denial ends the session automatically. Check `is_authenticated()` / `is_valid()` before protected work, not `has_login_session()`, the tier, or a cached payload. HTTP-only `get_connection_state()` returns `HTTP_ONLY` even while authorization is paused. The worker keeps retrying signed verification; terminal denial triggers invalidation and cleanup.

Set `enable_background_heartbeat=False` only when the integrating app accepts that automatic server heartbeat checks are disabled in HTTP mode (manual signed checks remain necessary). A successful login by itself does not provide continuous authorization.
