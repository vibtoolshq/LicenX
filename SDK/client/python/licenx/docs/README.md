# LicenX Python SDK Documentation

**Current release:** `licenx==1.2.9` — [GitHub release](https://github.com/vibtoolshq/LicenX/releases/tag/python-sdk-v1.2.9) and [PyPI](https://pypi.org/project/licenx/1.2.9/), published 2026-11-20. New integrations must use a literal application-root `licenx.config.py`. Admin JSON is export/interchange material; legacy JSON loaders remain for existing integrations, not new-app runtime configuration. The separate diagnostic console still selects JSON explicitly. Updated repository documentation is not a replacement for already-published wheel/ZIP bytes.

**Single supported Python SDK:** `licenx`, using literal app-root `licenx.config.py` and a verified wheel or primary source kit.

This directory is packaged with the **primary `licenx` Python SDK** at `SDK/client/python/licenx/`.

- [English guide](GUIDE_EN.md)
- [বাংলা guide](GUIDE_BN.md)

The package-level `README.md`, repository developer references at `SDK/client/python/docs/`, and the historical `docs/SDK feature/` audit notes belong to the **source checkout**, not the installed wheel's documented data payload. The generated source ZIP includes the package README but intentionally excludes `SDK feature/`. Use the two packaged language guides above after installation.

