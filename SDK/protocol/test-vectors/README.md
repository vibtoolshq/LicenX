# Protocol vectors
The committed vectors.json is the deterministic public payload/negative corpus. generate.mjs imports the actual frozen Node canonicalJson/signPayload implementation and generates fresh synthetic Ed25519, RSA-2048 and RSA-4096 keys in memory on each hosted run. Only public PEM, signed payloads and signatures go to the temporary output file. Python and Rust verify the same bytes independently. The fixture uses synthetic noncustomer identifiers; never substitute production keys. Run from the repository root:
```sh
node --experimental-strip-types SDK/protocol/test-vectors/generate.mjs "$RUNNER_TEMP/licenx-vectors.json"
python SDK/protocol/tests/verify-python.py "$RUNNER_TEMP/licenx-vectors.json"
```
Set LICENX_VECTORS to the generated path for core tests. No assertion is skipped when vectors are missing.
