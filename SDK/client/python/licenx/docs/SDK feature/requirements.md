# SDK Dependencies

Source: `SDK/client/python/licenx/requirements.txt`

The requirements file declares:

- `requests>=2.28.0` for the preferred HTTP transport. It is optional at runtime because `server.py` falls back to Python's `urllib`.
- `cryptography>=41.0.0` for RSA and Ed25519 response signature verification. This dependency is security-critical: when absent, the SDK rejects signed authorization responses rather than accepting unverified data.

Install with `python -m pip install -r requirements.txt` from the package directory (or pass its path). Do not remove `cryptography` merely because the package can be imported without it; license authorization requires successful cryptographic verification.

## Distribution metadata (v1.2.9)

The authoritative `pyproject.toml` requires Python >=3.8 and `cryptography>=41.0.0`. The `requests` extra declares `requests>=2.28.0`; The realtime extra declares `websocket-client>=1.7,<2` and `certifi>=2024.2.2`. WSS uses a per-connection SSL context with system plus certifi roots, required certificates and hostname checks. Missing/corrupt CA data, untrusted chains and hostname errors fail closed; HTTPS fallback requires a fresh verified signed heartbeat. No global CA override or TLS bypass. The development requirements file does not replace the optional realtime extra. ```bash
python -m pip install "licenx==1.2.9"
# Optional strict WSS support:
python -m pip install "licenx[realtime]==1.2.9"
```
