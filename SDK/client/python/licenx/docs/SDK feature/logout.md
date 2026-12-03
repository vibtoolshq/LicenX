# Logout and Process Exit Hooks

Source: `SDK/client/python/licenx/logout.py`

## Explicit Logout

`LogoutManager.logout()` stops the heartbeat worker, optionally clears local legacy session data, and sends a server unbind request for the active key/HWID. The return value reports whether the remote logout was confirmed (or there was no key to send). `XLicenseClient.logout()` also clears its in-memory authenticated state regardless of remote success, so callers should inspect the boolean and report failed unbinding appropriately.

## Graceful Exit

When `auto_logout_on_exit=True`, the manager registers an `atexit` hook and attempts to wrap `SIGINT`/`SIGTERM`. It runs cleanup once, preserves and invokes callable prior handlers, respects `SIG_IGN`, and restores default termination semantics for default handlers. Signal installation can fail outside the main thread; the atexit hook remains registered.

Exit cleanup does not clear session data as a logout does, but current storage has no persisted key. A process kill, power loss, or network failure can prevent the server from receiving unbind; the server lease is the fallback, not a guarantee of immediate slot release.

Disable `auto_logout_on_exit` when the host application owns signal handling and will explicitly coordinate shutdown. Do not assume a local hook runs for every termination mode.

## Pending release (v1.2.9)

A failed explicit release retains the original key/HWID and proof context in RAM for retry. `has_pending_release()` / `retry_pending_logout()` are maintenance interfaces; calling the facade `logout()` again reconciles the release without rebinding. A pending release blocks a new binding until confirmed. Remote logout uses proof-bound v2 only, never anonymous legacy v1. An unverified network failure is not an automatic logout.
