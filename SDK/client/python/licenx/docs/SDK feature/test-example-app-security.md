# Example Credential-Redaction Test

Test source: `SDK/client/python/licenx/test/test_example_app_security.py`

This regression runs the CLI example with a sentinel license key and captures stdout. It asserts that routine application output does not contain the supplied key while confirming the processing loop still produces useful progress output.

Run with `python -m unittest discover -s SDK/client/python/licenx/test -p "test_example_app_security.py"` from repository root after installing the source SDK in an isolated environment. Keep this check when changing the example's login or logging flow; it protects against credential leakage to captured terminal, CI, or support logs.
