# LicenX Python SDK — Integration Guide (বাংলা)

**একটি supported SDK:** `licenx`। Config: `licenx.config.py`; install: verified wheel অথবা primary source kit।


## ১. Install

Python 3.8+ দিয়ে official pinned release install করুন:

```bash
python -m pip install "licenx==1.2.9"
# Optional strict WSS support:
python -m pip install "licenx[realtime]==1.2.9"
```

Repository source checkout থেকে বিকল্প install:

```bash
python -m pip install ./SDK/client/python/licenx
```

সঠিক package import হবে `from licenx import XLicenseClient`। Signed license response যাচাইয়ের জন্য `cryptography` প্রয়োজন। HTTP transport-এর `requests` optional; standard-library `urllib` fallback আছে। Official v1.2.9 GitHub Release ও PyPI-তে ২০ নভেম্বর ২০২৬ প্রকাশিত। সাধারণ push নতুন package publish করে না; explicit release request ও successful CI প্রয়োজন।

## ২. Application config

আপনার application-এর root-এ `licenx.config.py` তৈরি করুন:

```python
app_config = {
    "server_url": "https://license.example.com",
    "app_name": "my_app_slug",
    "app_version": "1.0.0",
    "public_key_pem": "-----BEGIN PUBLIC KEY-----\n...\n-----END PUBLIC KEY-----",
    "ping_interval_seconds": 1200,
    "offline_grace_seconds": 0,
    "auto_logout_on_exit": True,
    "enable_background_heartbeat": True,
}
```

`server_url`, `app_name`, `app_version` এবং `public_key_pem`-এ নিজের approved value ব্যবহার করুন। **`app_version` হলো running client-এর প্রকৃত version; server policy `min_version` নয়।** Private signing key কখনো client-এ রাখবেন না। Config file data-only হিসেবে parse হয়; এটি execute করা হয় না। নতুন integration-এ literal Python `licenx.config.py` বাধ্যতামূলক। Admin JSON শুধু export/interchange; পুরোনো integration-এর runtime JSON compatibility বজায় আছে। পৃথক diagnostic console এখনও explicit JSON ব্যবহার করে।

## ৩. Login ও app protection

```python
from licenx import XLicenseClient

client = XLicenseClient()
result = client.login(input("License key: ").strip())
if not result.success:
    raise SystemExit(f"License denied: {result.message} ({result.code})")

try:
    print("Tier:", client.get_tier())
    if client.is_authenticated():
        # এখানে license-protected app logic চলবে।
        pass
finally:
    if not client.logout():
        print("Warning: remote device release was not confirmed")
```

SDK license key স্বয়ংক্রিয়ভাবে local file-এ save করে না। তাই restart-এর পর সাধারণত আবার key প্রয়োজন হয়। `auto_login()`-এর জন্য persistent saved session আশা করবেন না। License key/PIN/secret debug log-এ print করবেন না।

## ৪. Validation ও session lifecycle

- Online `login()` server-এর সঙ্গে যোগাযোগ করে; app/HWID/device limit এবং signed response যাচাই করে। Wrong signature, identity বা challenge হলে access deny হয়।
- Login সফল হলে background heartbeat শুরু হতে পারে (default 1,200 সেকেন্ড; configured সীমা 60–1,200)।
- প্রয়োজন হলে `client.ping()` এবং কাজ শেষে `client.logout()` চালান। Exit hooks best-effort; force kill/network failure-এ server unbind নিশ্চিত নয়।
- Initial login **offline নয়**। পূর্বে verified session-এর কিছু transient outage-এ configured 0–3,600 সেকেন্ড grace প্রযোজ্য হতে পারে; explicit denial বা signature failure-এ নয়।
- Client SDK login-এর জন্য **customer PIN লাগে না**। PIN হলো অনুমোদিত self-service device-control/reset flow-এর credential।
- Support diagnosis-এর জন্য `LoginResult.request_id` optional sanitized request ID দিতে পারে; license key expose করবেন না।

## ৫. Reference বনাম primary

| ব্যবহার | Path / import |
| --- | --- |
| নতুন production integration | `SDK/client/python/licenx/` → `import licenx` |

বিস্তারিত configuration ও API reference **শুধু repository source checkout-এ** আছে: `SDK/client/python/docs/CONFIGURATION.md` এবং `SDK/client/python/docs/API_REFERENCE.md`। Package README-ও source checkout/source ZIP-এ পাওয়া যায়; installed wheel-এর তিনটি packaged Markdown-এর মধ্যে সেটি নেই। Installed SDK-তে [bundled documentation index](README.md) এবং এই English/Bangla guide ব্যবহার করুন।

## ৬. Safe testing

```bash
# In a disposable virtual environment, from repository root:
python -m pip install "./SDK/client/python/licenx[realtime,requests]"
python -m unittest discover -s SDK/client/python/licenx/test -p "test_*.py"
```

Diagnostic console-এ live hostname/license দিলে server-side binding/log তৈরি হতে পারে। Production credentials দিয়ে পরীক্ষা করবেন না; isolated authorized test data ব্যবহার করুন। Local tests production readiness-এর প্রমাণ নয়।

## ৭. Optional realtime এবং authorization বনাম UI continuity (v1.2.9)

Compatible application-এ literal `app_config`-এর `"useWebSocket": True` (সত্যিকারের Boolean) দিয়ে opt-in করুন, optional `licenx[realtime]==1.2.9` extra (`websocket-client` ও `certifi`) ব্যবহার করুন। Server operator-কে Node realtime gateway এবং সংশ্লিষ্ট App-এর WebSocket permission চালু করতে হবে। পুরোনো HTTP-only integration অপরিবর্তিত থাকবে। Global/unscoped license-এর জন্য device-bound WSS ticket তৈরি হয় না; সেক্ষেত্রে signed HTTPS চলবে।

Successful **signed online login**-এর পর SDK short-lived ticket নিয়ে trusted, signed, app/device-bound `license.snapshot` যাচাই করে। Socket connect, unsigned event বা UI hint কোনোভাবেই license permission দেয় না। `client.get_connection_state()` থেকে `CONNECTING`, `CONNECTED`, `RECONNECTING`, `HTTP_FALLBACK`, `OFFLINE_GRACE`, `PAUSED_UNVERIFIED`, `INVALIDATED` ইত্যাদি state পাওয়া যেতে পারে। `on_connection_state_change(state)` background thread-এ চলতে পারে; Qt/Tkinter UI-তে main thread-এ dispatch করুন।

Network failure-এ `offline_grace_seconds` শেষ হলে opted-in client-এর `has_login_session()` **শুধু UI-only in-memory hint** হিসেবে True থাকতে পারে, কিন্তু `is_authenticated()` ও `is_valid()` **False** থাকবে এবং protected কাজ বন্ধ রাখতে হবে। আবার authorization পেতে fresh, nonce-bound signed HTTPS heartbeat প্রয়োজন। Server-এর signed `keep_login_on_network_error` Boolean SDK store করে; তবে **v1.2.9 implementation-এ এর ON/OFF value অনুযায়ী UI hint retention বদলায় না**। তাই OFF থাকলেই visible login স্বয়ংক্রিয়ভাবে বন্ধ হবে—এমন দাবি করবেন না। HTTP-only এবং WSS উভয় mode-এ unverified failure বা grace expiry protected কাজ pause করে, UI session স্বয়ংক্রিয়ভাবে logout করে না। TLS/signature/protocol failure-এ grace নেই। Fresh verified signed heartbeat authorization ফিরিয়ে আনতে পারে। HTTP-only state `HTTP_ONLY`; tier, cached payload বা UI hint দিয়ে অনুমতি দেবেন না। Verified revoke/expiry/unbound denial সব সময় permission বাতিল করে।

## ৮. Error handling এবং নিরাপদ cleanup

- `LoginResult` fields হলো `success`, `status_code`, `message`, `code`, `license_data`, `hwid`, `license_key`, optional `request_id`। Key, PIN, HWID বা session তথ্য log করবেন না। Empty key → `EMPTY_KEY`; saved key না থাকলে `auto_login()` → `NO_SAVED_SESSION`; পূর্বের unconfirmed logout থাকলে নতুন login → `PREVIOUS_SESSION_LOGOUT_FAILED`।
- `client.login(key, pin=None)` পুরোনো `pin` argument গ্রহণ করলেও **ignore করে**। PIN web public-control-এর জন্য; SDK signed login-এর জন্য নয়।
- `client.logout()` Boolean দেয়। `False` মানে remote slot release **confirm হয়নি**। SDK local permission clear করে এবং RAM-এ pending-release information রাখে, যাতে explicit retry সম্ভব হয়। Force-kill-এ unbind নিশ্চিত নয়; anonymous legacy logout fallback নেই।
- `client.ping()` response dictionary দেয়; login key না থাকলে `NOT_AUTHENTICATED`। TLS/signature/security failure-কে normal transient network outage ধরে permission দেবেন না।
- বিস্তারিত [bundled docs index](README.md) ব্যবহার করুন। Repository-only extended `SDK/client/python/docs/API_REFERENCE.md` ও `CONFIGURATION.md` এবং historical source-map notes installed wheel-এর তিনটি packaged Markdown file-এর অংশ নয়।

**Evidence:** `licenx/client.py`, `realtime.py`, `storage.py`, `server.py`, `logout.py`, `test/test_realtime.py` এবং `pyproject.toml`। এই audit-এ source দেখে documentation মিলানো হয়েছে; নতুন wheel-install, GUI বা live network test চালানো হয়নি।

## ৯. বর্তমান integration-এর গুরুত্বপূর্ণ নিয়ম

WSS-এ system roots এবং certifi roots দিয়ে per-connection SSL context, certificate ও hostname verification বাধ্যতামূলক। CA bundle missing/corrupt, untrusted issuer বা hostname mismatch হলে WSS fail closed; fresh signed HTTPS heartbeat ছাড়া fallback authorization নয়। Global CA override বা TLS bypass করবেন না।

Active session-এর নতুন key আগে আলাদা communicator দিয়ে verify হয়; failed validation পুরোনো session/worker অক্ষত রাখে। আলাদা key commit করার আগে পুরোনো slot-এর proof-bound release confirm দরকার; release unconfirmed হলে পুরোনো UI session থাকে, authorization reverify করতে হয় এবং candidate cleanup best-effort। Same key revalidation-এ unbind নয়। Late result `SESSION_CHANGED` হতে পারে। Explicit logout pending থাকলে reconciliation ছাড়া নতুন binding নয়।

`client.report_stats({...})` দিয়ে অনুমোদিত session থেকে nonsecret flat snapshot (১–৪০ label; সর্বোচ্চ ৪০৯৬ UTF-8 bytes) পাঠানো যায়। Signed RAM-only report capability প্রয়োজন। `success`/`code` পরীক্ষা করুন; এটি automatic collection, billing proof বা permission grant নয়।
