"""Independent parity check using existing Python SDK; no writes to SDK."""
import json
import pathlib
import sys
root = pathlib.Path(__file__).resolve().parents[3]
sys.path.insert(0, str(root / "SDK/client/python"))
from licenx.config import SDKConfig
from licenx.server import ServerCommunicator
vectors = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
count = 0
for sample in vectors["canonical_cases"]:
    assert ServerCommunicator.canonical_json(sample["payload"]) == sample["canonical"]
for alg in vectors["algorithms"]:
    client = ServerCommunicator(SDKConfig(server_url="https://localhost",
        public_key_pem=alg["public_key"], app_name="fixture", app_version="1.0.0"))
    for packet in alg["packets"].values():
        assert client.canonical_json(packet["payload"]) == packet["canonical"]
        assert client.verify_signature(packet["payload"], packet["signature"])
        tampered = dict(packet["payload"])
        tampered["fixture_tamper"] = True
        assert not client.verify_signature(tampered, packet["signature"])
        count += 1
print(f"PYTHON_VECTOR_SIGNATURES_PASS={count}")
