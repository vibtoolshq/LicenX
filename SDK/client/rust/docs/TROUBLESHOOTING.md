# Errors and troubleshooting

| Code / Error | Action |
|---|---|
| CONFIG_INVALID | Correct HTTPS origin, trusted public PEM, app/version and bounds |
| IDENTITY_UNAVAILABLE / RANDOM_UNAVAILABLE | Supply stable owner-managed ID or restore OS CSPRNG; never generic fallback |
| AUTH_REJECTED | Check App, license status/version/device limits with operator; no offline bypass |
| SIGNATURE_FAILED / VALIDATION_BINDING_FAILED / INVALID_RESPONSE | Pause; check signing-key continuity and protocol; never trust response key |
| DENIAL_UNVERIFIED / TLS_OR_TRANSPORT_UNVERIFIED | Do not authorize; repair CA/hostname/network and request fresh signed proof |
| LICENSE_TERMINATED | Signed terminal denial; require new login |
| TIMEOUT / SERVER_UNREACHABLE / SERVICE_UNAVAILABLE / RATE_LIMITED | Bounded retry; grace only existing authorized session and configured limit |
| NOT_AUTHORIZED / SESSION_CHANGED | Recheck current session, discard stale result |
| PREVIOUS_SESSION_LOGOUT_FAILED / INVALID_LOGOUT_PROOF | Retry explicit logout/reconciliation online; inspect RemoteUnconfirmed, no v1 fallback |
| REALTIME_UNAVAILABLE / REALTIME_PROOF_INVALID | Check App/server flags and TLS; signed HTTPS fallback; no socket-based auth |
| INVALID_STATS / STATS_UNAVAILABLE | Explicit bounded non-sensitive scalar map, no auto retry or auth change |

Diagnostics are local stage/code records, max 32. Never print the raw key, hardware identity, proof, ticket, token or server payload.
