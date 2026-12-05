# Feature status, exclusions and verification limits

## Supported but gated or environment-specific

- **Realtime license transport and Admin WSS** are implemented in source but require separate environment/app policies. Default Compose flags are OFF; this audit did not read production flag values.
- **Cloudflare adapter** and **PostgreSQL VPS** are different runtime configurations. API compatibility and database parity cannot be assumed without target-specific tests.
- **R2 assets/full backups** require valid provider setup and private bucket permissions. A local backup archive does not prove R2 remote object integrity.
- **Partner license checks** require registered HTTPS domain, private scoped key and enabled global policy. Static browser JavaScript cannot safely hold that credential.

## Known absent or not established

- No built-in payment gateway/checkout was established; **Buy License** is a configurable navigation URL.
- No public self-service account registration flow was identified; the admin account is first-owner setup plus authenticated management.
- The historic `SDK/x_license_python/` reference source tree is absent; maintained Python package is `licenx`.
- Current public tools inventory may be empty even though publishing is implemented; last owner-provided production snapshot showed 0 published tool cards.
- A dependency name alone (e.g. `@google/genai`) is not proof of a product feature.

## Not independently tested in this forensic documentation pass

- Real production license key login/activation, device binding, SDK heartbeat/revocation end-to-end.
- Production encrypted archive decryption/restore, remote R2 object hash validation, current scheduling outcome.
- Production scale/latency, public-domain realtime WSS, Cloudflare live deployment parity, every state and error branch.
- Running a fresh installation using these docs, full suite test execution, or CI reruns.

## Current technical acceptance and remaining gates

On 2026-12-04, [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) passed at source `aee51b1a9cd717fbcf656575a6c06d307877fc03`: five applicable jobs, no failures. Node 236 PASS / 7 SKIPPED (243 total), Python 227/227 PASS; installer free/occupied ports, actual isolated Compose bindings, trusted HTTPS/WSS, Python signed login, 100 direct concurrent clients, one proxied client before/after restart, signed HTTP-only rollback, SQL/storage restore, persistence and cleanup passed. This is isolated CI, not live production or sustained/proxied 100-client capacity.

November 16 License Core release and November 20 RSG-01 VPS app-only acceptance are historical operator evidence. On 2026-12-05 the owner confirmed the existing production service is live and production-ready, with actual license login/heartbeat/logout, VPS image/runtime, live WebSocket/TLS/proxy and independent backup/restore all PASS. These are owner-confirmed operating results, not newly executed tests in this documentation pass. Exact image/revision receipts, signing-key continuity, specific Admin realtime security/capacity evidence and separate credential remediation, SocketCore redistribution authorization and Cloudflare parity if active are not established by that confirmation. No new rollout is authorized. The earlier stale public-tools publishing message was corrected in source. See current MEMORY.md; older entries remain historical.

See [Reconciliation](documentation-reconciliation.md), [Coverage](audit-coverage.md), and the source paths cited in relevant feature guides.