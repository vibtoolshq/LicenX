# Troubleshooting

| Codes | Safe action |
|---|---|
| CONFIG_INVALID / UNSUPPORTED_TRANSPORT | HTTPS origin, exact app/version/public PEM; disable browser WSS |
| INITIALIZATION_FAILED | verify local generated WASM+JS, CSP and package integrity; no JS fallback |
| IDENTITY_UNAVAILABLE / RANDOM_UNAVAILABLE / STORAGE_UNAVAILABLE | restore trusted browser storage/CSPRNG; do not generate arbitrary fallback IDs |
| PERMISSION_DENIED | grant only configured HTTPS host permission; fresh signed proof required |
| MESSAGE_DENIED | use exact configured popup and supported action/schema |
| AUTH_REJECTED | check app/key/version/slot with operator |
| SIGNATURE_FAILED / VALIDATION_BINDING_FAILED / INVALID_RESPONSE / DENIAL_UNVERIFIED | pause, verify trusted signing key/protocol; no bypass |
| TLS_OR_TRANSPORT_UNVERIFIED | repair browser CA/hostname/network; no insecure retries |
| TIMEOUT / SERVER_UNREACHABLE / SERVICE_UNAVAILABLE / RATE_LIMITED | bounded retry, no offline initial auth |
| LICENSE_TERMINATED | signed terminal denial, explicit new login |
| NOT_AUTHORIZED / SESSION_CHANGED | refresh signed state, do not trust old UI |
| PREVIOUS_SESSION_LOGOUT_FAILED / INVALID_LOGOUT_PROOF | retry v2 reconciliation; RemoteUnconfirmed is not released |
| INVALID_STATS / STATS_UNAVAILABLE | explicit bounded scalar non-sensitive metrics |

If worker sleeps, re-open popup or rely on alarm; default RAM-only session requires re-entry, optional session storage must reverify. Never print key/proof/token or raw response.
