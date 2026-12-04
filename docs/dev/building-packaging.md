---
title: "Build, packaging, deployment and release"
order: 70
draft: false
---

# Build, packaging, deployment and release

## Node/web artifact composition

`package.json` declares `prebuild` → `npm run build:sdk-archive`, `build` → `vite build && npm run build:server`, and `build:server` bundles `server.ts` and `src/server/fullBackupWorker.ts` with esbuild. The runtime command is `node build/server.js`. The SDK ZIP is generated from the maintained Python source kit by `scripts/buildPythonSdkArchive.mjs`.

```mermaid
flowchart TD
  SRC[React / Express / SDK source] --> NPM[npm ci]
  NPM --> SDKZIP[Build Python SDK archive]
  SDKZIP --> VITE[Vite static dist]
  VITE --> ESBUILD[esbuild Node server + backup worker]
  ESBUILD --> IMAGE[Dockerfile app image]
  IMAGE --> COMPOSE[Compose app service]
  COMPOSE --> DB[(Persistent PostgreSQL volume)]
  COMPOSE --> FILES[(Persistent app-storage volume)]
  CADDY[Optional Caddy standalone HTTPS] --> COMPOSE
```

## Docker and HTTPS

`compose.yaml`: Postgres 17.6 image, Node `app` with internal backend network and persistent local storage, optional Caddy 2.10.2 under `standalone-https`. Host secrets are injected from private environment variables; the app listens on port 3000 inside Compose, Caddy terminates HTTPS when selected. `deploy/compose.existing-proxy.yaml` supports a separately managed proxy environment.

`scripts/install-vps.sh` requires Ubuntu 24.04 LTS and supports `--check`, `--mode standalone` and `--mode existing-proxy`. Do not invent a one-line installer that overwrites existing volumes/credentials; use the documented installer preflight.

## Continuous integration

Declared workflows in `.github/workflows/` include `phase03-docker.yml`, `phase04-installer.yml`, `phase05-security.yml`, `pn01-public-catalog.yml`, `admin-realtime-e2e.yml`, `backup-system.yml`, `sd01-server-diagnostics.yml`, `release-python-sdk.yml` and `start-python-sdk-release.yml`. A workflow file being present does not imply the latest commit has passed every job.

The existing `rg01-nx01-ci.yml` is restricted to `rg01/nx01-release-candidate` and verifies Public Tools UI, SDK live-config and signed realtime, TypeScript/build and SDK ZIP parity. On 2026-12-04, [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) passed at `aee51b1a9cd717fbcf656575a6c06d307877fc03`: five applicable jobs, zero failures; Node 236 PASS / 7 SKIPPED (243 total), Python 227/227 PASS, four portability jobs PASS. Real installer free/occupied-port tests, loopback Compose mappings, trusted Caddy HTTPS/WSS, actual Python signed login and WSS, 100 direct concurrent clients, one proxied client before and after restart, signed HTTP-only rollback, disposable SQL/storage restore, persistence and cleanup passed. This is isolated CI evidence, not production approval or sustained/proxied 100-client capacity.

Python SDK release is a separately controlled version/tag operation; normal source pushes do not imply PyPI publication. Inspect `SDK/PRIMARY_SDK_MIGRATION.md` and the actual workflow triggers before any release.

## Production safety

Any production update requires independent approval, checked target SHA, backup/recovery readiness, rollback image, disk/health baseline, app-only recreate where applicable, and live smoke/browser acceptance. The standalone guarded `scripts/release-app-only.sh --check --sha FULL_40_HEX_SHA` validates a clean exact checkout and running services. `--apply` requires explicit `--owner-approved --owner-recovery-confirmed`, retains an old image tag, and supplies `LICENX_SOURCE_REVISION` for the OCI revision label. It expects the standalone Caddy stack; existing-proxy deployment needs its own reviewed procedure. CI or docs pushes do not update the VPS.

**Source:** `package.json`, `Dockerfile`, `compose.yaml`, `deploy/Caddyfile`, `scripts/install-vps.sh`, `.github/workflows/`, `README.md`.