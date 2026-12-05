---
title: "Tests and verification"
order: 80
draft: false
---

# Tests and verification

## Declared commands

```bash
npm run lint
npm test
npm run build
# In a disposable virtual environment, from the repository root:
python -m pip install "./SDK/client/python/licenx[realtime,requests]"
python -m unittest discover -s SDK/client/python/licenx/test -p "test_*.py"
```

`npm run lint` is the TypeScript no-emit type check; `npm test` uses Node's test runner via `tsx`, with serial concurrency on `tests/*.test.ts` and `tests/*.test.mjs`. Prefer relevant targeted files during a scope-locked change. `tests/e2e/` contains disposable browser/network scenarios called by specific CI workflows.

## Coverage domains observed in source

| Test area | Source and examples |
| --- | --- |
| Admin auth, cookies, API input and rate limit | `tests/adminAuth.test.ts`, `adminApiEndpoints.test.ts` |
| Application/license/device policy | `tests/deviceBinding.test.ts`, `licenseHeartbeat.test.ts` |
| License groups and opt-in statistics | `tests/licenseGroups.test.ts`, `tests/deviceStats.test.ts`, SDK `test_device_stats.py` |
| Versioned encrypted archive compatibility | `tests/backupSystemDocker.mjs` (v1/v2/v3 fixtures; separate workflow) |
| Public site and catalog | `tests/publicCatalogApi.test.ts`, `publicCatalogUi.test.ts` |
| Restricted partner check | `tests/publicLicenseApi*.test.ts` (inspect actual file set) |
| Backup and schedule | `tests/backupScheduleTiming.test.ts`, `backupSystemDocker.mjs` |
| Realtime transport/security | `tests/adminRealtime*.test.ts`, SDK integration test files |
| Installer, schema, DB setup | `tests/installer.test.ts`, `dbConfiguration.test.ts` |
| Python SDK | `SDK/client/python/licenx/test/` |

A passing TypeScript build is not proof that a live license/device workflow succeeds. Disposable CI WSS load and backup restore tests are **environment-limited** and do not certify production with customer records.

## Testing safely

- Never point automated tests to live customer license keys, the real PostgreSQL database or public R2 bucket.
- Use a dedicated disposable PostgreSQL database with the test prefix enforced by the test harness.
- Keep public-domain browser acceptance and real SDK/device-binding checks separately authorized and evidenced.
- For documentation changes use link/path validation and Markdown structure checks rather than invoking full app suites.

## Audit state for this suite

The documentation task performed read-only source inspection and documentation QA only. It did **not** rerun the app test suite, a live VPS installer, a restore or SDK license activation. [Audit report](https://github.com/vibtoolshq/LicenX/blob/main/docs/reference/audit-coverage.md).

## Latest accepted hosted technical gate — 2026-12-04

On 2026-12-04, [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) passed at `aee51b1a9cd717fbcf656575a6c06d307877fc03`: five applicable jobs, zero failures; Node 236 PASS / 7 SKIPPED (243 total), Python 227/227 PASS, four portability jobs PASS. Real installer free/occupied-port tests, loopback Compose mappings, trusted Caddy HTTPS/WSS, actual Python signed login and WSS, 100 direct concurrent clients, one proxied client before and after restart, signed HTTP-only rollback, disposable SQL/storage restore, persistence and cleanup passed. This is isolated CI evidence, not production approval or sustained/proxied 100-client capacity.

The seven Node skips and original PR-only gate condition are preserved. No new CI was requested by this documentation audit. Phase-05 restore is a disposable SQL/storage roundtrip, not the separate encrypted full-backup compatibility suite.
## Rust/browser final qualification

Final hosted integration uses the unchanged Node/PostgreSQL backend through loopback-only trusted Caddy HTTPS/WSS. Synthetic Python, native Rust and installed Chromium/Firefox extension clients exercise signed lifecycle, device limit, release/replay, denial, lease isolation and stats. A failed required assertion blocks release readiness. Prior native and browser fixture evidence is reused where inputs remain exact. No production calls or customer data.
