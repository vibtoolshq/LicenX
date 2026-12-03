# API route inventory — extracted from implementation

> Originally generated 2026-11-18; literal registrations and line references refreshed 2026-12-04 at source `aee51b1a9cd717fbcf656575a6c06d307877fc03`. Only direct literal-string route registrations are enumerated below; dynamic `apiRouter.all(PUBLIC_LICENSE_CHECK_PATH)`, array paths, and route aliases are noted separately. This is not an OpenAPI schema and does not imply every route has identical Cloudflare behavior.

## Shared API router (canonical /api prefix)

| HTTP method | Route | File line |
| --- | --- | ---: |
| POST | **/api/admin/server-diagnostics/run** | src/server/api.ts:77 |
| POST | **/api/v1/diagnostics/report** | src/server/api.ts:95 |
| POST | **/api/diagnostics/admin** | src/server/api.ts:105 |
| GET | **/api/diagnostics** | src/server/api.ts:112 |
| GET | **/api/setup/status** | src/server/api.ts:248 |
| POST | **/api/setup/init** | src/server/api.ts:293 |
| GET | **/api/auth/csrf** | src/server/api.ts:391 |
| POST | **/api/admin/realtime/bootstrap** | src/server/api.ts:402 |
| POST | **/api/auth/logout** | src/server/api.ts:425 |
| POST | **/api/auth/login** | src/server/api.ts:436 |
| GET | **/api/auth/me** | src/server/api.ts:517 |
| POST | **/api/auth/update-credentials** | src/server/api.ts:541 |
| GET | **/api/apps** | src/server/api.ts:621 |
| POST | **/api/apps** | src/server/api.ts:683 |
| PATCH | **/api/apps/:id** | src/server/api.ts:767 |
| DELETE | **/api/apps/:id** | src/server/api.ts:891 |
| POST | **/api/apps/bulk-action** | src/server/api.ts:913 |
| GET | **/api/apps/:id/config** | src/server/api.ts:956 |
| GET | **/api/license-groups** | src/server/api.ts:1028 |
| POST | **/api/license-groups** | src/server/api.ts:1043 |
| PATCH | **/api/license-groups/:id** | src/server/api.ts:1065 |
| DELETE | **/api/license-groups/:id** | src/server/api.ts:1084 |
| GET | **/api/licenses** | src/server/api.ts:1099 |
| POST | **/api/licenses** | src/server/api.ts:1212 |
| POST | **/api/licenses/bulk** | src/server/api.ts:1288 |
| PATCH | **/api/licenses/:id** | src/server/api.ts:1416 |
| DELETE | **/api/licenses/:id** | src/server/api.ts:1494 |
| POST | **/api/licenses/bulk-action** | src/server/api.ts:1516 |
| GET | **/api/licenses/:id/devices** | src/server/api.ts:1604 |
| GET | **/api/licenses/:id/device-stats** | src/server/api.ts:1624 |
| DELETE | **/api/licenses/:id/devices** | src/server/api.ts:1634 |
| GET | **/api/realtime/presence** | src/server/api.ts:1655 |
| GET | **/api/monitoring/devices** | src/server/api.ts:1690 |
| GET | **/api/devices** | src/server/api.ts:1778 |
| DELETE | **/api/devices/:id** | src/server/api.ts:1845 |
| POST | **/api/v1/user/license/check** | src/server/api.ts:1887 |
| POST | **/api/v1/user/control/open** | src/server/api.ts:1942 |
| POST | **/api/v1/user/control/reset** | src/server/api.ts:2066 |
| GET | **/api/v1/public-key** | src/server/api.ts:2181 |
| POST | **/api/v1/license/validate** | src/server/api.ts:2210 |
| POST | **/api/v1/device/stats** | src/server/api.ts:2677 |
| POST | **/api/v1/license/ping** | src/server/api.ts:2703 |
| POST | **/api/v2/license/logout** | src/server/api.ts:2902 |
| POST | **/api/v1/license/logout** | src/server/api.ts:2961 |
| POST | **/api/v1/license/deactivate** | src/server/api.ts:2962 |
| GET | **/api/sdk/download/python** | src/server/api.ts:2968 |
| GET | **/api/stats** | src/server/api.ts:2991 |
| GET | **/api/logs** | src/server/api.ts:3031 |
| DELETE | **/api/logs** | src/server/api.ts:3079 |
| GET | **/api/settings** | src/server/api.ts:3097 |
| POST | **/api/settings/r2** | src/server/api.ts:3152 |
| POST | **/api/settings/r2/test** | src/server/api.ts:3227 |
| GET | **/api/r2/backups** | src/server/api.ts:3276 |
| POST | **/api/settings/crypto/rotate** | src/server/api.ts:3293 |
| GET | **/api/public/site-settings** | src/server/api.ts:3343 |
| GET | **/api/public/site-catalog** | src/server/api.ts:3370 |
| GET | **/api/settings/site** | src/server/api.ts:3380 |
| POST | **/api/settings/site** | src/server/api.ts:3421 |
| GET | **/api/admin/public-catalog** | src/server/api.ts:3439 |
| PUT | **/api/admin/public-catalog** | src/server/api.ts:3448 |
| POST | **/api/settings/upload** | src/server/api.ts:3462 |
| GET | **/api/storage/backups/:id** | src/server/api.ts:3474 |
| POST | **/api/v1/admin/licenses** | src/server/api.ts:3638 |
| GET | **/api/v1/admin/licenses/:key** | src/server/api.ts:3772 |
| POST | **/api/v1/admin/licenses/:key/reset** | src/server/api.ts:3853 |
| PATCH | **/api/v1/admin/licenses/:key/status** | src/server/api.ts:3903 |
| GET | **/api/public-license-api-control** | src/server/api.ts:3970 |
| PUT | **/api/public-license-api-control** | src/server/api.ts:3975 |
| POST | **/api/public-license-api-control/domains** | src/server/api.ts:3980 |
| PATCH | **/api/public-license-api-control/domains/:id** | src/server/api.ts:3985 |
| DELETE | **/api/public-license-api-control/domains/:id** | src/server/api.ts:3990 |
| GET | **/api/admin-api-keys** | src/server/api.ts:4000 |
| POST | **/api/admin-api-keys** | src/server/api.ts:4020 |
| DELETE | **/api/admin-api-keys/:id** | src/server/api.ts:4079 |

## Backup controller routes (registered into API router)

| HTTP method | Route | File line |
| --- | --- | ---: |
| GET | **/api/backup/status** | src/server/backupControl.ts:176 |
| GET | **/api/backup/recovery-key** | src/server/backupControl.ts:185 |
| POST | **/api/backup/recovery-key/import** | src/server/backupControl.ts:193 |
| POST | **/api/backup/accounts** | src/server/backupControl.ts:215 |
| PUT | **/api/backup/accounts/:id** | src/server/backupControl.ts:225 |
| POST | **/api/backup/accounts/:id/test** | src/server/backupControl.ts:235 |
| POST | **/api/backup/schedule** | src/server/backupControl.ts:241 |
| POST | **/api/backup/run** | src/server/backupControl.ts:252 |
| GET | **/api/backup/download/:id** | src/server/backupControl.ts:256 |
| POST | **/api/backup/restore/upload** | src/server/backupControl.ts:263 |
| POST | **/api/backup/restore/start** | src/server/backupControl.ts:278 |
| POST | **/api/backup/restore/r2** | src/server/backupControl.ts:297 |

## Direct Node Express routes (already fully qualified)

| HTTP method | Route | File line |
| --- | --- | ---: |
| GET | **/api/health** | server.ts:52 |
| GET | **/api/ready** | server.ts:53 |
| POST | **/api/v1/realtime/ticket** | server.ts:67 |
| GET | `*` (SPA fallback; not an API endpoint) | server.ts:134 |

## Special registration and caveats

- The restricted partner membership checker is registered as `apiRouter.all(PUBLIC_LICENSE_CHECK_PATH)` in `src/server/api.ts`; its canonical path constant is `/v1/public/license/check`, with **POST** allowed and method/Origin restrictions enforced by `src/server/restrictedPublicLicenseCheck.ts`.
- `src/server/api.ts` also registers array-path public asset aliases `/public/assets/*` and `/storage/file/*`. They are accessible through the canonical `/api` mount and follow the storage proxy authorization logic.
- `server.ts` additionally mounts the `apiRouter` on `/v1` as a compatibility layer, and intercepts unknown API requests. Do not treat all combinations as independent documented endpoints.
- The optional websocket upgrade paths `/api/realtime` and `/api/admin/realtime` are **not HTTP REST registrations** and are documented in [Realtime](../users/features/realtime.md).
- The table is an inventory of declarations. Sensitive handlers require admin session, API key, PIN, ticket or other enforcement. Review [API contracts](../dev/api-reference.md) and code before making requests.

**Literal route declarations extracted:** 90 (74 shared API, 12 backup, 4 direct Node including SPA fallback). Dynamic/array routes are separate.

Legacy v1 logout/deactivate registrations return 403 LOGOUT_PROOF_REQUIRED; the functional proof-bound release route is v2.
