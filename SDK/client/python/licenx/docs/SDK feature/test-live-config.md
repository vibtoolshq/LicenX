# Live Config and Diagnostic Tests

Test source: `SDK/client/python/licenx/test/test_live_config.py`

This is the broadest harness test module. It verifies explicit config loading, actual client-version prompting without substituting server minimum version, app-version serialization/constructor override, exact staging and separate Production allowlists, host normalization, malformed/placeholder URL rejection, trusted-key requirements, and preflight blocks before live validation.

It also tests diagnostic report redaction, minimal validation telemetry, optional public-IP lookup, heartbeat-policy preservation, timeout budgeting, GUI/CLI consent gates, production cancellation, live-control locking, admin logout observation/deduplication, revocation reporting, and stopping further diagnostics after logout. Tests mock live clients; the pass result does not mean any live request occurred.

Run with `python -m unittest discover -s SDK/client/python/licenx/test -p "test_live_config.py"` from repository root after installing the source SDK in an isolated environment. The historical 2026-10-14 receipt reported 46 tests; current source contains 48 test methods (static inventory, not a new run).
