# Quick start

1. Obtain the reviewed candidate archive for Chromium or Firefox. Unzip it; keep the packaged dist directory intact.
2. In manifest.json replace https://license.example.invalid/* with your exact approved HTTPS host match pattern (no wildcard hostname). In background.js fill server_url, exact app_name, app_version and owner-verified public signing key PEM. Default retainSession:false, useWebSocket:false. Never embed a license key or private key.
3. Chromium: load the unpacked directory in the browser extensions developer page. Firefox: temporarily load manifest.json via about:debugging, This Firefox. Store distribution/signing is separate.
4. Open the example popup, enter a dedicated test key, choose Login, Verify, then Logout. Enable licensed operations only from a fresh background status.authorized; RemoteUnconfirmed means no confirmed remote slot release.
5. To integrate a custom background, copy dist and use the local module:

```js
import {registerBackground} from "./dist/index.js";
registerBackground(config,{retainSession:false},"popup.html");
```

The manifest's extension_pages CSP needs script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; never add unsafe-eval. Do not use a content script as a privileged license proxy. See the full guides for optional volatile recovery.
