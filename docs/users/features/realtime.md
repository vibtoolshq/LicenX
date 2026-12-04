---
title: "Optional realtime license and admin updates"
order: 50
draft: false
---

# Optional realtime license and admin updates

Two independent realtime subsystems exist in the Node deployment.

**License/session transport:** `LICENX_REALTIME_TRANSPORT_ENABLED=true` enables an optional SocketCore path under `/api/realtime` and short-lived ticket issue through `POST /api/v1/realtime/ticket`. Connection identity is bound to a validated licensed device; group subscription is restricted to that app or license. Signed HTTP validate/ping/logout remains the fallback contract.

**Admin transport:** `LICENX_ADMIN_REALTIME_ENABLED=true` enables `/api/admin/realtime`, with authenticated same-origin bootstrap `POST /api/admin/realtime/bootstrap`. The gateway bounds pending/connected clients, checks session validity and sends sanitized presence/resource invalidation events. Browser UI can fall back to ordinary HTTP refresh.

Both environment switches default **false** in `compose.yaml`; individual app flags such as `realtime_websocket_enabled` are also required for license transport. Do not infer either system is enabled in current production from a component existing in source. Treat old CI load measurements as bounded disposable tests, not a production SLA.

For SDK v1.2.9, a fresh bound signed snapshot supplies policy metadata; an in-memory UI session is not authorization. Transient failures may use configured bounded grace, but TLS/signature/protocol failures and grace expiry pause licensed operations. A verified signed heartbeat can recover authorization; verified terminal denial ends login. See [Python SDK](python-sdk.md).

On 2026-12-04, [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) passed at source `aee51b1a9cd717fbcf656575a6c06d307877fc03`: five applicable jobs, no failures. Node 236 PASS / 7 SKIPPED (243 total), Python 227/227 PASS; installer free/occupied ports, actual isolated Compose bindings, trusted HTTPS/WSS, Python signed login, 100 direct concurrent clients, one proxied client before/after restart, signed HTTP-only rollback, SQL/storage restore, persistence and cleanup passed. This is isolated CI, not live production or sustained/proxied 100-client capacity.

**Source:** `server.ts:106-210`, `src/server/realtime/adminGateway.ts`, `adminEventBridge.ts`, `sessionTickets.ts`, `leaseManager.ts`, `src/services/apiClient.ts`, `engine/socketcore/`, `compose.yaml`.