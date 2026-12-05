# সম্পূর্ণ বাংলা Integration Guide

## Installation ও configuration
Reviewed candidate ZIP extract করে dist folder অক্ষত রাখুন। manifest.json-এ exact HTTPS host pattern এবং background.js-এ server_url, app_name, actual app_version, independently owner-verified public PEM বসান। Chrome/Chromium MV3 module service worker এবং Firefox MV3 nonpersistent module background example আলাদা। storage/alarms ছাড়া অপ্রয়োজনীয় permission দেবেন না। Browser developer page থেকে unpacked/temporary extension load করুন; store signing বা official registry release আলাদা।

## Device identity ও key
প্রতিটি server origin + app slug + installation-এর জন্য CSPRNG দিয়ে random 128-bit ID তৈরি হয়। Durable storage.local-এ শুধু ID, license key/proof/token/authorization নয়। Reset/uninstall-এর পর ID বদলাতে পারে, নতুন device slot লাগতে পারে; আগে logout করুন। Python/native HWID automatic migration নেই। Default RAM-only। retainSession:true দিলে browser-supported restricted storage.session-এ active/pending key hint রাখা যায়; এটি encrypted vault নয়, trusted extension code/user দেখতে পারে। storage.sync/local-এ key রাখবেন না।

## Login ও protected action
Local dist/index.js থেকে registerBackground import করে manifest-এর background-এ ব্যবহার করুন। Configured popup-এর runtime.sendMessage({action:"login",key}) দিয়ে login; input clear করুন। WASM shared Rust core RSA/Ed25519 signature, nonce এবং app/key/installation binding verify করে; server response-এর public_key trust নয়। status.authorized true না হলে protected কাজ চলবে না; hasLoginSession শুধু UI hint। প্রতি protected কাজের আগে fresh status check করুন; server resource-এর authorization server নিজেই করবে।

## Worker suspension, heartbeat ও recovery
Startup/install/alarm/message listener synchronous registration হয়। Browser sleep/throttle করলে alarm দেরি হতে পারে; monotonic freshness/signed expiry পেরোলে authorization বন্ধ। retainSession:true থাকলে restarted worker প্রথমে fresh signed active ping, তারপর signed validation করে; cached status দিয়ে unlock নয়। Opt-in না থাকলে worker suspend-এর পরে আবার key দিন। Signed terminal denial local session clear করে; TLS/signature/permission failure pause করে। Default grace 0, শুধু নির্দিষ্ট transient failure-তে bounded configured grace। Offline first login নেই।

## Replacement, statistics ও logout
Candidate key আগে verify, তারপর পুরোনো binding v2 proof দিয়ে release। Same-key revalidation নিজের slot release করে না। পুরোনো release unconfirmed হলে candidate cleanup চেষ্টা, old UI paused; pending cleanup reconcile না হলে নতুন binding নয়। reportStats explicit non-sensitive scalar metric পাঠায় signed capability নিয়ে; report নিজে lease renew করে না, automatic collection নেই। Logout local auth বন্ধ করে; Released = confirmed HTTPS success; AlreadyLoggedOut = active binding নিশ্চিত নেই; RemoteUnconfirmed = remote release নিশ্চিত নয়, retry করুন। Browser crash/uninstall-এ release guarantee নেই। Storage error হলে আগে ঠিক করুন; orphan slot-এর জন্য operator control প্রয়োজন হতে পারে।

## Security ও compatibility
HTTPS Fetch, browser TLS/hostname check, exact host permission, no redirect/cookie/referrer; local WASM এবং CSP-তে শুধু wasm-unsafe-eval। Browser WSS unsupported: useWebSocket:true reject হয়; existing server Origin/Bearer guard বদলানো হয়নি। Content script বা arbitrary website-এর জন্য generic request proxy করবেন না। কোনো private signing key, Admin token বা license key source/log-এ রাখবেন না। Local WASM tamper-proof নয়। API_REFERENCE, SECURITY, LIFECYCLE, CONFIGURATION ও TROUBLESHOOTING পড়ুন।
