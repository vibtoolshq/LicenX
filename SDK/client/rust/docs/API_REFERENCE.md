# Native public API

All async methods run on Tokio. Errors are typed, safe codes, not raw network error text.

| Method | Return / meaning |
|---|---|
| Config::from_json(&str) | Result<Config>, validates JSON |
| Client::new(Config, Option<&str>) | Result<Client>, discover/explicit device ID |
| Client::with_ca(Config, Option<&str>, Option<&[u8]>) | Result<Client>, optional additional trusted CA PEM |
| login(&str), auto_login(&str) | Result<()>, fresh online validation, candidate-first replacement |
| ping() | Result<()>, signed heartbeat |
| logout() | Result<LogoutOutcome>, Released / AlreadyLoggedOut / RemoteUnconfirmed |
| is_authenticated(), is_valid() | bool, time-bounded current authorization |
| has_login_session() | bool, UI hint only |
| connection_state() | State enum |
| tier() | Option<String>, authorized tier |
| device_identity() | &str, opaque stable ID; do not log |
| report_stats(Value) | Result<()>, explicit report-only capability |
| diagnostics() | Vec<Diagnostic>, bounded local stage and typed Error |

Client is cloneable; shared state serialized. Login/logout tasks finish remote transitions if caller future is dropped; an abruptly terminated runtime cannot guarantee completion. Key and capabilities remain memory-only; core adapter proof types are not intended as host-facing API. No PIN or Admin API support. For errors see TROUBLESHOOTING.
