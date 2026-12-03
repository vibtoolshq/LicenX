"""WS-05 disposable CI-only real Python SDK WSS smoke. Never against live VPS."""
import os
import pathlib
import re
import time

if os.environ.get("WS05_CI_RUN") != "1" or os.environ.get("GITHUB_ACTIONS") != "true":
    raise SystemExit("WS05 Python smoke may only run in disposable GitHub Actions")

from licenx.config import SDKConfig
from licenx.server import ServerCommunicator
from licenx.storage import BackgroundLicenseWorker
from licenx.realtime import RealtimeLicenseWorker

ca = pathlib.Path(os.environ["WS05_CA_FILE"]).resolve()
public_key = pathlib.Path(os.environ["WS05_PUBLIC_KEY_FILE"]).read_text(encoding="utf-8")
assert ca.is_file(), "Local CI CA is required"
# Keep SDK TLS verification intact: both HTTPS and WSS use the runner-only CA.
for variable in ("SSL_CERT_FILE", "REQUESTS_CA_BUNDLE"):
    assert os.environ.get(variable) and pathlib.Path(os.environ[variable]).resolve() == ca, (
        "WS05 CI CA is not configured for " + variable
    )

origin = os.environ.get("WS05_HTTPS_ORIGIN", "")
match = re.fullmatch(r"https://localhost:([1-9][0-9]{3,4})", origin)
assert match is not None and 1024 <= int(match.group(1)) <= 65535, (
    "WS05_HTTPS_ORIGIN must be an explicit localhost HTTPS high port"
)

config = SDKConfig(
    app_name="ws05-ci-app",
    server_url=origin,
    public_key_pem=public_key,
    app_version="1.0.0",
    useWebSocket=True,
    offline_grace_seconds=1200,
    auto_logout_on_exit=False,
)
communicator = ServerCommunicator(config)
license_key, hwid = "WS05-KEY-000002", "WS05-HWID-000002"

# Establish the same nonce-bound signed login proof used by a real SDK client.
# Never synthesize server_time or substitute the local wall clock.
valid, status, signed_login_data = communicator.validate_license(
    license_key, hwid, {"device_name": "WS05 CI", "os_info": "CI"},
)
assert valid and status == 200, "WS05 signed login failed (HTTP %d)" % status
assert signed_login_data.get("app_id") == config.app_name, "WS05 signed app mismatch"
server_time = signed_login_data.get("server_time")
assert type(server_time) is int and 0 < server_time <= 2**53 - 1, "WS05 signed server time missing"

storage = BackgroundLicenseWorker("ws05-py-ci", offline_grace_seconds=1200)
storage.enable_realtime()
invalidated_codes = []
storage.on_invalidated = invalidated_codes.append
worker = RealtimeLicenseWorker(
    communicator, storage, license_key, hwid, signed_login_data,
)
try:
    storage.start_monitoring(communicator, license_key, hwid)
    worker.start()
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        state = storage.get_realtime_state()
        if state == "CONNECTED":
            assert storage._keep_login_on_network_error is True
            assert storage.is_authorized()
            print("WS05_PYTHON_SDK_REAL_WSS=PASS signed_policy=ON secure_TLS=CA_VALIDATED")
            break
        if state == "INVALIDATED":
            raise AssertionError("Python realtime worker invalidated: " + (invalidated_codes[-1] if invalidated_codes else "UNKNOWN"))
        time.sleep(0.2)
    else:
        raise AssertionError("Python SDK did not authenticate over trusted Caddy WSS; state=" + storage.get_realtime_state())
finally:
    worker.stop()
    storage.stop_monitoring()
