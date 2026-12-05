# Integration examples

Copy dist into the packaged extension root. See examples/chrome and examples/firefox for separate runnable MV3 manifests and popup. Set background.js public config and exact HTTPS host; use local imports only.

```js
import {registerBackground} from "./dist/index.js";
registerBackground(config, {retainSession: false}, "popup.html");
```

In trusted popup (never an externally connectable page):
```js
const api = globalThis.browser ?? globalThis.chrome;
const reply = await api.runtime.sendMessage({action: "status"});
if (reply.ok && reply.status.authorized) {
  // Enable a local licensed action only for this current verified decision.
}
```

For a custom background, Client.create(config,{retainSession:true}) plus await client.recover(); register alarms and permission removal and own exactly one serialized Client. Do not run multiple owners for the same app. For explicit telemetry use reportStats({jobs_completed:3}); no secrets or identifiers. On logout inspect outcome and retry RemoteUnconfirmed. Use dedicated noncustomer fixture keys only for test, never embed keys in code.
