# LicenX documentation

> Source-verified documentation for the LicenX software licensing platform. Audience: product administrators, license holders, application developers, and VPS operators. Original audit: 2026-11-18; current source/contract reconciliation: 2026-12-04. Source and isolated CI evidence are **not** a substitute for fresh production checks.

LicenX is a browser-managed license, application, device and signing service with a Python client SDK. It provides public license self-service, restricted partner membership checks, admin controls, optional realtime transports, and encrypted backups.

## Choose your path

| I want to… | Read |
| --- | --- |
| Use a license key or recover a device slot | [Public license portal](users/features/public-portal.md) |
| Install the server or create the first admin | [Installation](users/installation.md) and [Getting started](users/getting-started.md) |
| Manage applications, licenses and devices | [Administration](users/features/admin-console.md), [Licenses](users/features/licenses-applications.md) |
| Publish navigation links and tools | [Public catalog](users/features/public-catalog.md) |
| Integrate a Python application | [Python SDK](users/features/python-sdk.md) |
| Manage APIs and domain approvals | [Admin and partner APIs](users/features/admin-apis.md) |
| Configure and restore backups | [Backups](users/features/backups.md) |
| Understand implementation | [Architecture](dev/architecture.md), [API reference](dev/api-reference.md), [Database](dev/database-schema.md) |
| Audit supported vs unverified behavior | [Audit coverage](reference/audit-coverage.md) |

## Documentation map

[User guides](users/index.md) · [Developer reference](dev/index.md) · [Technical reference](reference/index.md) · [Document manifest](MANIFEST.md)

**Evidence policy.** Each major feature links to implementation paths. Production states are qualified. HF-01 is historical owner-reported evidence. [Phase-05 run #47222451367](https://github.com/vibtoolshq/LicenX/actions/runs/47222451367) passed the isolated technical recovery; live SDK activation, current VPS state and independent production backup recovery remain separate. Do not paste live credentials into examples.

**Scope.** These files describe the inspected workspace. No application, schema, dependency, production deployment or configuration is changed by the documentation synchronization; publication is docs-only.

## Vib Docs Engine portals

The repository uses one [Vib Docs Engine configuration](../.vibtools/docs.config.json) for two audiences: docs/users for the user portal and docs/dev for the developer portal. Each target has its own ordered landing page. The root documentation index, manifest and docs/reference/ remain repository-level references; links that leave an individual portal target point to the canonical GitHub repository because only the selected target is synchronized.
