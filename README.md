# LicenX

**Self-hosted software licensing, device authorization and Python application integration.**

LicenX provides a browser administration console, license and device lifecycle APIs, signed validation responses, PostgreSQL-backed VPS deployment and encrypted full-system backup/restore. The production deployment path is Docker Compose; a separate Cloudflare handler is retained for its supported runtime.

> **Python SDK:** **[`licenx`](SDK/client/python/licenx/README.md)** is the single supported Python package. Admin now offers `licenx-python-sdk.zip`, a pip-installable source kit; no second reference SDK is maintained.

## Start here

| Task | Documentation |
| --- | --- |
| Install LicenX on a VPS | [Installation](#vps-installation) |
| Configure the first administrator | [First login](#first-login-and-administration) |
| Integrate a Python application | [Primary Python SDK](#primary-python-sdk) |
| Review REST endpoints | [API surface](#api-surface) |
| Protect free tools with license membership | [Restricted tool backend example](examples/restricted-license-tool/README.md) |
| Configure encrypted backups | [Backup and restore](#backup-and-restore) |
| Understand product behavior | [Project guide](project/README.md) |
| Contribute or report security issues | [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) |

## System architecture

- **Admin console:** `/vcon`; apps, licenses, devices, settings, branding, diagnostics, Admin APIs and backup control.
- **License organization and reporting:** administrator-only license groups for bulk issuance/filtering; optional per-device App Statistics through explicit SDK reporting.
- **Server:** Node.js/Express on VPS; REST validation, scoped API keys, signed responses and device/heartbeat management.
- **Persistence:** PostgreSQL and private application storage on persistent Docker volumes. Do not delete named volumes during upgrades.
- **HTTPS:** existing reverse proxy (Coolify/Caddy/etc.) or the optional standalone Caddy service.
- **Cloudflare adapter:** separate Pages Functions-compatible handler; deployment behavior and data access differ from the VPS stack.
- **Python client:** installable `licenx` package (Python 3.8+) verifies signed responses, binds an app/device and manages heartbeats and logout.

## VPS installation

**Prerequisites:** Ubuntu 24.04 LTS (required by the installer), Git, OpenSSL, Docker Engine and Docker Compose; a domain under your control; working DNS and HTTPS routing. For the standalone mode, ports 80/443 must be free. Review [`scripts/install-vps.sh`](scripts/install-vps.sh), [`compose.yaml`](compose.yaml) and [`deploy/env.vps.example`](deploy/env.vps.example) before production installation.

```bash
git clone https://github.com/vibtoolshq/LicenX.git
cd LicenX

# Existing HTTPS proxy / Coolify already owns ports 80 and 443:
bash scripts/install-vps.sh --check --mode existing-proxy --domain license.example.com --email admin@example.com
bash scripts/install-vps.sh --mode existing-proxy --domain license.example.com --email admin@example.com
```

The `existing-proxy` mode binds the new app on **`127.0.0.1:13001` over HTTP** (unless `--host-port` selects another available loopback port). Configure your *existing* reverse proxy to publish the domain over HTTPS; the installer **does not** modify Coolify, public DNS, firewall or existing proxy configuration.

For a dedicated VPS with free public 80/443 and correct DNS, use standalone HTTPS instead:

```bash
bash scripts/install-vps.sh --check --mode standalone --domain license.example.com --email admin@example.com
bash scripts/install-vps.sh --mode standalone --domain license.example.com --email admin@example.com
```

On the first installation, the script creates a private `.env` with generated PostgreSQL settings and an owner-claim code in `.env.owner-setup` (both mode 0600). **Do not share those files or the code.** Use the same mode/domain/email when rerunning the installer; it is designed to preserve existing configuration and volumes. New deployments use the generated values rather than copying any old secrets.

### First login and administration

1. Open `https://YOUR_DOMAIN/vcon` after the HTTPS proxy is configured.
2. On first visit, provide the one-time owner setup code stored in `.env.owner-setup` and choose your own administrator username/password. There is **no production default admin password** to rely on.
3. Create an application, review its app slug/version policy and obtain its trusted public verification key.
4. Create licenses and configure optional app-scoped external API keys in **Admin APIs**.

Check deployment health without printing credentials:

```bash
docker compose ps
curl -fsS https://YOUR_DOMAIN/api/ready
```

A successful readiness response contains `{"status":"ready"}`; `/api/health` is a separate liveness endpoint. A successful health check does not replace authorized end-to-end authentication and backup/restore verification.

### Safe updates

For the standalone Caddy stack, first obtain separate approval for an exact source SHA, synchronize by fast-forward and verify independent off-host recovery. Confirm the checked-out HEAD is the approved SHA, then use the guarded read-only preflight:

```bash
bash scripts/release-app-only.sh --check --sha "$(git rev-parse HEAD)"
```

Actual `--apply` requires explicit operator approval and recovery confirmation. The script sets image revision provenance and preserves the rollback image. Existing-proxy installations require a separately reviewed app-only procedure; this guard expects the standalone Caddy stack. See [deployment and release](docs/dev/building-packaging.md).

Preserve the PostgreSQL and app-storage volumes, private `.env`, setup credentials, reverse-proxy TLS state and off-server backups. **Never run `docker compose down -v` on production.**

## Primary Python SDK

**Source:** [`SDK/client/python/licenx/`](SDK/client/python/licenx/README.md) · **Import:** `licenx` · **Package version:** 1.2.9 (official published SDK; requires compatible server and separate production acceptance).

```bash
python -m pip install "licenx==1.2.9"
# Optional strict WSS support:
python -m pip install "licenx[realtime]==1.2.9"
```

For development from the source checkout:

```bash
python -m pip install ./SDK/client/python/licenx
```

Create an app-root `licenx.config.py` with a literal `app_config` dictionary that includes the actual running `app_version`, licensed `app_name`, HTTPS `server_url` and a **trusted** `public_key_pem` obtained through the administrator. See the [configuration guide](SDK/client/python/docs/CONFIGURATION.md).

```python
from licenx import XLicenseClient

client = XLicenseClient()  # discovers your app-root licenx.config.py
result = client.login(input("License key: ").strip())
if not result.success:
    raise SystemExit(f"License denied: {result.message} ({result.code})")
try:
    print("License active:", client.get_tier())
    if client.is_authenticated():
        # Run licensed application features.
        pass
finally:
    if not client.logout():
        print("Warning: remote device release was not confirmed")
```

The SDK does not persist license keys automatically. Login requires online validation; signed responses require `cryptography`. Official v1.2.9 is published on GitHub and PyPI. The explicit authorized SDK release-request workflow publishes verified wheel/sdist; ordinary pushes do not publish. See the [English guide](SDK/client/python/docs/GUIDE_EN.md) or [বাংলা guide](SDK/client/python/docs/GUIDE_BN.md).

**Python SDK download:** `/api/sdk/download/python` keeps the same URL but serves the primary `licenx-python-sdk.zip`, generated from the maintained SDK and literal `licenx.config.py` template. Extract and run `python -m pip install .`, or install a verified wheel from an authorized GitHub Release. New PyPI publication remains a separate owner-approved action. Current SDK v1.2.9 uses proof-bound `POST /api/v2/license/logout`, not anonymous v1 logout. See [primary SDK migration](SDK/PRIMARY_SDK_MIGRATION.md).

## API surface

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/api/health`, `/api/ready` | Liveness and readiness |
| GET | `/api/setup/status` | First-run initialization status |
| POST | `/api/setup/init` | One-time owner-verified initialization |
| POST | `/api/v1/license/validate` | License validation, signed response and device binding |
| POST | `/api/v1/license/ping` | Session heartbeat |
| POST | `/api/v2/license/logout` | Proof-bound device release using a single-use Bearer |
| POST | `/api/v1/license/logout`, `/api/v1/license/deactivate` | Legacy refusal: 403 `LOGOUT_PROOF_REQUIRED`; no binding mutation |
| POST | `/api/v1/public/license/check` | Restricted consumer-backend read-only check; default disabled |
| GET/POST/DELETE | `/api/admin-api-keys` | Authenticated administrator key management |
| POST | `/api/v1/admin/licenses` | Scoped API-key license issuance |
| GET | `/api/v1/admin/licenses/:key` | Scoped license inspection |
| POST | `/api/v1/admin/licenses/:key/reset` | Scoped device reset |
| PATCH | `/api/v1/admin/licenses/:key/status` | Scoped license status update |

Admin routes require a session or a scope-authorized Bearer key; do not expose tokens in browser logs or code repositories. Use **Admin Panel → Admin APIs → Public API** to approve HTTPS websites, issue one-time private credentials and enable/disable or revoke domain access. **No LicenX application is selected:** an approved tool backend can check a license from **any LicenX app** and receive the originating app name/slug, effective status, validity type/value and remaining time. The Public API global switch remains OFF unless explicitly enabled; `PUBLIC_LICENSE_CHECK_ENABLED=false` is the operator emergency override. The restricted membership check requires a unique, registered-domain `licenses:check`-only key kept on the **tool backend**; CORS, an `Origin` header or a claimed domain alone are not authentication. Prior app-scoped domain credentials are not silently upgraded: revoke and re-register them for global lookup. See the [backend integration guide](examples/restricted-license-tool/README.md).

## Backup and restore

The **Administration → Backup** feature on the Node/PostgreSQL VPS supports local backups and encrypted Cloudflare R2 archives. Full-system `.lxbackup` archives cover manifest-listed database tables and app-managed public/private assets, not host `.env`, proxy certificates or arbitrary external secrets. Protect the separately supplied recovery key **offline**.

Create the first encrypted backup manually, verify its completion, and practice restore **only in an isolated environment** before relying on scheduled backups. Keep older backup formats and keys separately. The current worker writes v3 and accepts exact historical v1/v2 manifests; unrelated or mismatched archives are rejected. See [backups](docs/users/features/backups.md). Follow your defined retention/storage policy; avoid storing backups in public buckets.

## Development and verification

```bash
npm ci
npm run lint
npm test
npm run build
# In a disposable virtual environment, from repository root:
python -m pip install "./SDK/client/python/licenx[realtime,requests]"
python -m unittest discover -s SDK/client/python/licenx/test -p "test_*.py"
```

Tests must use disposable datasets. A successful isolated CI workflow does not itself prove a live production restore.

## Security and project policy

Keep admin credentials, license keys, signing keys, backup recovery keys and private storage outside Git. Use HTTPS, least-privilege API scopes and regular encrypted backups. Report vulnerabilities via [SECURITY.md](SECURITY.md). The project's non-negotiable development rules remain in [AGENTS.md](AGENTS.md) and [AI_INSTRUCTIONS.md](AI_INSTRUCTIONS.md).

**License:** [MIT](LICENSE).

## Realtime license WS-05 release gate (no automatic VPS deployment)

The optional realtime stack uses the existing HTTPS listener and is **OFF by default** through both `LICENX_REALTIME_TRANSPORT_ENABLED=false` (Docker Compose) and each App's `realtime_websocket_enabled=false`. New Python SDKs must opt in; old SDKs keep using signed HTTPS.

The saved Admin **Keep Login on Network Error** switch is now delivered **only** in a trusted signed realtime snapshot. If the SDK has no trusted snapshot, the safe default is OFF. In current SDK v1.2.9, the signed ON/OFF metadata does not change WSS UI-hint retention. Both HTTP-only and WSS clients pause unauthorized work on unverified failures and bounded grace expiry; verified terminal denial ends login. UI hints never grant permissions.

WS-05 adds disposable trusted-localhost Caddy WSS, real Python WS client, bounded synthetic-load, restart and HTTP-only rollback gates to GitHub Phase-05 CI. **Successful CI is not approval for live deployment or 1k–10k devices.** See [WS-05 release, preflight, operational risks and rollback](deploy/WS05_RELEASE_GATE.md). The isolated gate passed on 2026-12-04 in [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) at `aee51b1a9cd717fbcf656575a6c06d307877fc03`; no customer database/DNS/VPS was touched. Production gates remain independent.

**PyPI release workflow:** After a reviewed versioned SDK commit is on `main`, a separately approved `SDK/release-requests/python-sdk-vX.Y.Z.txt` request creates the immutable tag and triggers the existing GitHub Actions wheel/sdist release pipeline and final PyPI upload using repository secret `PYPI_API_TOKEN`. See [release and PyPI guide](SDK/PRIMARY_SDK_MIGRATION.md). No automatic publish on ordinary pushes.

## 2026-11-16 — Historical License Core production baseline freeze

The historical 2026-11-16 Node/VPS License Core freeze recorded [`server-prod-2026.11.16`](https://github.com/vibtoolshq/LicenX/releases/tag/server-prod-2026.11.16) (source SHA `2fb5d32976292d8ec86e88eb1b3c322e47210ae1`). At that historical freeze the separately published Python SDK `licenx==1.2.6` and its [`python-sdk-v1.2.6` release](https://github.com/vibtoolshq/LicenX/releases/tag/python-sdk-v1.2.6) remain unchanged.

Read the exact evidence, SHA256 checksums, protected rollback references and **explicitly pending** full Admin Realtime/lifecycle criteria in [License Core Production Baseline](deploy/PRODUCTION_BASELINE_2026-11-16.md). This documentation freeze did not deploy a new server or republish any SDK package.
