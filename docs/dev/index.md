---
title: "LicenX Developer Guide"
order: 0
draft: false
description: "Developer and operator reference for the LicenX server architecture, REST APIs, Python SDK integration, database, security, deployment and testing."
---

# Developer and operator reference

LicenX's implementation is a React browser UI, shared TypeScript server logic, an Express/Node VPS runtime, a separate Cloudflare adapter, and one maintained Python SDK. Use the source evidence links when modifying it.

| Topic | Document |
| --- | --- |
| Runtime topology, data and auth flows | [Architecture](architecture.md) |
| Source directory and code ownership | [Codebase structure](codebase-structure.md) |
| Local development | [Local setup](local-setup.md) |
| REST route families and contracts | [API reference](api-reference.md) |
| PostgreSQL tables and migrations | [Database schema](database-schema.md) |
| Authentication, keys and trust boundaries | [Security](security.md) |
| Docker, package and release pipeline | [Build/packaging/deployment](building-packaging.md) |
| Tests, fixtures and CI | [Testing](testing.md) |
| Contribution and docs maintenance | [Contributing](contributing.md) |

For exact runtime switches and environment variable names see [Configuration reference](https://github.com/vibtoolshq/LicenX/blob/main/docs/reference/configuration-reference.md). For the current audit coverage and non-verified areas see [Coverage](https://github.com/vibtoolshq/LicenX/blob/main/docs/reference/audit-coverage.md).

## Additional SDK candidates

[Native Rust integration](https://github.com/vibtoolshq/LicenX/tree/sdk/rust-wasm-01/SDK/client/rust/docs) and [browser extension WASM integration](https://github.com/vibtoolshq/LicenX/tree/sdk/rust-wasm-01/SDK/client/browser-extension/docs) reuse a shared signed verifier. Candidate only; separate registry and production approval required.
