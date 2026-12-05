# LicenX wire contract (frozen server reference)

All endpoints use HTTPS, JSON and the configured public signing key. Native realtime is optional and uses WSS.

| Operation | Existing endpoint | Contract |
|---|---|---|
| Validate | POST /api/v1/license/validate | normalized license_key, hwid, app_name, app_version, device_name, os_info, CSPRNG nonce, logout_proof_version=2; require signed valid=true, status=active, matching nonce/request_app/license_key/hwid; ignore embedded public_key |
| Heartbeat | POST /api/v1/license/ping | normalized key, hwid, app_name, new nonce, v2 proof request; signed active/nonce/server_time, optional rotated proof |
| Terminal denial | HTTP 403/404 | verify signed subset valid=false, code, nonce, request_binding, server_time; binding SHA256 of canonical key/hwid/app_name; only known terminal code |
| Logout | POST /api/v2/license/logout | Authorization Bearer RAM-only bound proof, JSON {}; require HTTPS 200 and success=true; refresh proof via signed heartbeat once on 403; never v1 |
| Stats | POST /api/v1/license/validate then /api/v1/device/stats | explicit stats_capability_version=1, signed bound capability; POST {stats} with bearer; 202 only; report itself does not renew lease |
| Realtime ticket | POST /api/v1/realtime/ticket | license_key/hwid/app_name; no Origin; single-use 30-second bearer, existing flags and device eligibility |
| WSS | /api/realtime | Authorization Bearer ticket; send license.hello; signed license.snapshot then scoped versioned license.state_changed; fresh signed HTTP recheck; ping/pong liveness is transport-only |

Canonicalization: src/server/crypto.ts:79-109 sorts top-level keys and JSON.stringify signs UTF-8. Python server.py:135-173 uses sorted compact JSON and configured SPKI PEM. Rust restricts signed payloads to flat ASCII identifier keys and scalar values, safe integers, unique keys, bounded size. RSA PKCS1v1.5 SHA256 (2048–4096 bit) and Ed25519 verify; reject unsupported shape rather than normalize ambiguous data. No nested/floating point interoperability promise. Signed responses with arbitrary new schema need explicit qualification. Server public_key is not trust anchor.
Policy: default ping 1200s, allowable 60–1200; configured grace 0–3600 default 0; request timeout 1–35s, heartbeat bounded 20s. Freshness/deadline uses monotonic local elapsed time anchored by signed server time; expiry never extended by outage. Server's 72h field is not an offline authorization. Client freshness bounds are not proof of live server lease; deployment app policy must be compatible.
Native WSS origin denial and bearer-only authentication preserved. Browser cannot use native WSS contract; no browser bypass. See existing src/server/api.ts, server.ts, src/server/realtime/sessionTickets.ts and SDK/client/python/licenx/server.py and realtime.py. Existing production is not touched by this candidate.

## Browser adapter (Phase-02 candidate)
The accepted core is compiled to local wasm32-unknown-unknown via wasm-bindgen. Browser validates/pings/logs out/reports explicit stats through existing signed HTTPS endpoints only. Browser installation ID is random 128-bit app/origin scoped, persisted locally; no native HWID equivalence. Privileged background requires exact host permission, pinned origin, strict Fetch with omitted credentials/no redirect, local WASM CSP. useWebSocket:true rejected: no Origin spoofing, URL ticket or server change. Optional restricted storage.session stores only active/pending key hints, never authorization/proof/token; wake requires signed active ping before full signed validation. No offline first login. Real existing backend integration remains separate.
