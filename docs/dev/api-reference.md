---
title: "REST API reference — source-derived route inventory"
order: 40
draft: false
---

# REST API reference — source-derived route inventory

The Node server mounts `apiRouter` under **`/api`**; it also retains a compatibility `/v1` mount (see `server.ts:91-95`). Paths below are shown in canonical `/api` form. Routes marked **admin session** use `requireAdminAuth` (session cookie and CSRF on browser mutations); **scoped key** uses the permission-specific API key middleware. See `src/server/api.ts`, `src/server/backupControl.ts`, `server.ts`. Exact field constraints and every error response are defined by those handlers; this guide does **not** imply full OpenAPI schema coverage.

## Health and bootstrap

| Method | Endpoint | Access | Contract overview |
| --- | --- | --- | --- |
| GET | `/api/health` | Public | Liveness: `status: online` |
| GET | `/api/ready` | Public | DB/storage readiness: 200 ready; 503 not_ready |
| GET | `/api/setup/status` | Public | Whether initial admin exists and whether setup needs owner claim |
| POST | `/api/setup/init` | First-run | Owner-code verified on PostgreSQL; username/password; optional R2 |
| GET | `/api/auth/csrf` | Browser | CSRF bootstrap cookie |
| POST | `/api/auth/login` | Username/password | Admin session, subject to throttling |
| POST | `/api/auth/logout` | Browser session | Logout and invalidation |
| GET | `/api/auth/me` | Admin session | User and public key |
| POST | `/api/auth/update-credentials` | Admin session | Credential change; session rotation |

## Application, license and device administration

| Method | Endpoint | Access |
| --- | --- | --- |
| GET, POST | `/api/apps` | Admin session |
| PATCH, DELETE | `/api/apps/:id` | Admin session |
| POST | `/api/apps/bulk-action` | Admin session |
| GET | `/api/apps/:id/config` | Admin session |
| GET, POST | `/api/license-groups` | Admin session; list/create organizational labels |
| PATCH, DELETE | `/api/license-groups/:id` | Admin session; rename/archive, not hard deletion |
| GET, POST | `/api/licenses` | Admin session |
| POST | `/api/licenses/bulk` | Admin session |
| PATCH, DELETE | `/api/licenses/:id` | Admin session |
| POST | `/api/licenses/bulk-action` | Admin session |
| GET, DELETE | `/api/licenses/:id/devices` | Admin session |
| GET | `/api/licenses/:id/device-stats` | Admin session; private statistics readout |
| GET, DELETE | `/api/devices` and `/api/devices/:id` respectively | Admin session |
| GET | `/api/stats`, `/api/logs` | Admin session |
| DELETE | `/api/logs` | Admin session |
| GET | `/api/realtime/presence`, `/api/monitoring/devices` | Admin session |

## SDK and public license service

| Method | Endpoint | Access / effect |
| --- | --- | --- |
| GET | `/api/v1/public-key` | Public verification key (no private key) |
| POST | `/api/v1/license/validate` | SDK/client; signed validation, may bind device |
| POST | `/api/v1/license/ping` | SDK/client; active heartbeat |
| POST | `/api/v2/license/logout` | Single-use proof-bound Bearer; releases only the claimed active device |
| POST | `/api/v1/license/logout`, `/api/v1/license/deactivate` | Legacy refusal: 403 `LOGOUT_PROOF_REQUIRED`; no binding mutation |
| POST | `/api/v1/device/stats` | Report-only Bearer; explicit opt-in latest per-device snapshot |
| POST | `/api/v1/user/license/check` | Public portal; can mark expired status |
| POST | `/api/v1/user/control/open` | Public key + PIN; device inspection |
| POST | `/api/v1/user/control/reset` | Public key + PIN; mutates bindings |
| POST | `/api/v1/public/license/check` | Approved backend only; read-only membership, quotas |
| GET | `/api/sdk/download/python` | Maintained Python SDK archive |

### License groups and device statistics

`POST /api/license-groups` and `PATCH /api/license-groups/:id` accept `{name}` (normalized 1–80 characters, duplicate names 409). `DELETE` archives the group; `GET /api/licenses?group_id=unassigned` filters unassigned rows, or use the group ID. `POST /api/licenses/bulk` accepts optional `group_id` only for an existing active group. Group labels do not grant app permissions.

`POST /api/v1/device/stats` accepts exactly `{"stats": {...}}` plus a report-only `Authorization: Bearer` token issued through signed opt-in validation. The flat object has 1–40 labels, scalar values, max 4096 UTF-8 JSON bytes; labels and values are bounded and secret-like labels rejected. Success is HTTP 202 `STATS_ACCEPTED`. `GET /api/licenses/:id/device-stats` returns `{devices: [...]}` with `device_id`, `stats`, `reported_at`, `active` for at most 500 snapshots, without the report token. See `src/server/deviceStats.ts`.

For v2 logout the SDK obtains a one-use device-bound proof in nonce-bound signed validation/heartbeat, sends it as Bearer to `/api/v2/license/logout`, and checks `success`. No legacy fallback or release based on license key and HWID alone. See `src/server/realtime/logoutProof.ts` and [SDK API](https://github.com/vibtoolshq/LicenX/blob/main/SDK/client/python/docs/API_REFERENCE.md).

### Verified public self-service examples

The browser sends the license key as `license_key` for quick status; successful response includes `status`, `device_limit`, `active_device_count`. A control-open request adds `pin`; successful response includes `license` and `devices`. **Do not send real keys/PINs in untrusted demos**. Server evidence `src/server/api.ts`.

Restricted partner request is `POST /api/v1/public/license/check` with JSON `{"license_key":"TEST-KEY"}`, an active **private** `Authorization: Bearer` credential, and `X-Licenx-Tool-Origin` matching a registered HTTPS origin. Browser `Origin` is rejected. Treat this as a backend-only integration, never a public webpage example.

## Catalog and site settings

| Method | Endpoint | Access |
| --- | --- | --- |
| GET | `/api/public/site-settings` | Public safe projection |
| GET | `/api/public/site-catalog` | Public enabled links/cards |
| GET, POST | `/api/settings/site` | Admin session; editable 17-field settings |
| GET, PUT | `/api/admin/public-catalog` | Admin session; versioned catalog updates |
| POST | `/api/settings/upload` | Admin session; branded asset upload |
| GET | `/api/public/assets/*`, `/api/storage/file/*` | Public safe file proxy |
| GET | `/api/storage/backups/:id` | Admin session; private legacy archive |

Catalog update requires `{version, section:"navigation"|"tools", items:[...]}`. Allowed safe URLs and concurrent conflict behavior are implemented in `src/server/publicCatalog.ts`.

## Admin APIs, configuration, diagnostics and backup

| Method | Endpoint family | Access |
| --- | --- | --- |
| GET, POST, DELETE | `/api/admin-api-keys`, `/api/admin-api-keys/:id` | Admin session |
| POST | `/api/v1/admin/licenses` | Scoped key `licenses:create` |
| GET | `/api/v1/admin/licenses/:key` | Scoped key `licenses:read` |
| POST | `/api/v1/admin/licenses/:key/reset` | Scoped reset permission |
| PATCH | `/api/v1/admin/licenses/:key/status` | Scoped status permission |
| GET, PUT | `/api/public-license-api-control` | Admin session |
| POST, PATCH, DELETE | `/api/public-license-api-control/domains[/:id]` | Admin session |
| GET | `/api/settings`, `/api/r2/backups` | Admin session |
| POST | `/api/settings/r2`, `/api/settings/r2/test`, `/api/settings/crypto/rotate` | Admin session |
| POST | `/api/admin/server-diagnostics/run` | Admin session |
| GET, POST | `/api/diagnostics`, `/api/diagnostics/admin` | Admin session |
| POST | `/api/v1/diagnostics/report` | Short-lived diagnostic capability |
| GET | `/api/backup/status`, `/api/backup/recovery-key` | Admin session |
| POST, PUT | `/api/backup/accounts[/:id]` | Admin session |
| POST | `/api/backup/accounts/:id/test`, `/api/backup/schedule`, `/api/backup/run` | Admin session |
| GET | `/api/backup/download/:id` | Admin session |
| POST | `/api/backup/recovery-key/import`, `/api/backup/restore/upload`, `/api/backup/restore/start`, `/api/backup/restore/r2` | Admin session |
| POST | `/api/v1/realtime/ticket`, `/api/admin/realtime/bootstrap` | Protected optional realtime workflows |

**Reference completeness:** Route families above reflect actual Node handlers and should be used with `src/services/apiClient.ts` for active browser callers. Cloudflare handling is separate, not assumed identical. Full method-by-method input JSON Schema, detailed status code matrix and SDK cryptographic signatures are **not independently generated here**; inspect code before client generation. [Security](security.md) · [Source inventory](https://github.com/vibtoolshq/LicenX/blob/main/docs/reference/source-inventory.md).