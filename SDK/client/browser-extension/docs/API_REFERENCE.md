# JS/TypeScript public API

The local package exports Client, registerBackground, LicenXError and types Config, Options, Status, State, Stats, StatValue, LogoutOutcome, ErrorCode. All network/lifecycle methods are async. Only a single privileged background should own a Client.

| Method | Meaning |
|---|---|
| Client.create(config, options?) | validates config/permission, stable installation ID, local WASM; does not grant auth |
| client.login(key) / autoLogin(key) | fresh online verification, candidate-first replacement |
| client.recover() | fresh signed proof for optional saved active hint; pending reconciliation |
| client.ping() | signed heartbeat |
| client.tick() | alarm callback, recover/ping/reconcile |
| client.status() | current Status, permission checked; stale state reverified |
| client.isAuthenticated() / isValid() | current verified decision |
| client.hasLoginSession() | UI hint only |
| client.deviceIdentity | opaque app-install ID; do not log/export |
| client.logout() | Released, AlreadyLoggedOut or RemoteUnconfirmed |
| client.reportStats(stats) | explicit non-sensitive scalar metric report |
| client.invalidatePermission() | pause and invalidate current permission epoch |
| registerBackground(config, options?, popupPath?) | synchronous listener registration; singleton lifecycle |

Popup messages: {action:"login",key}, {action:"status"}, {action:"ping"}, {action:"logout"}, {action:"reportStats",stats}. Replies contain only ok/status/outcome or ok:false/code, not key/proof/token. Status contains authorized, hasLoginSession, state, tier (null unless authorized), pendingRelease. State: LoggedOut, Online, HttpFallback, OfflineGrace, PausedUnverified. No browser WSS state. Errors are stable typed codes; no raw network body/secret.
