# Login Cleanup and Error Tests

Test source: `SDK/client/python/licenx/test/test_login_cleanup.py`

Tests cover best-effort release of a newly created binding after local signature or clock rejection, no unnecessary logout for ordinary server denials, preservation of a safe server request ID on failed `LoginResult`, and cleanup failures that must not replace the original signature failure.

The cleanup is best-effort: the client cannot guarantee remote unbinding when the server is unreachable. The test suite checks call behavior with mocks rather than server-side device rows. Run with `python -m unittest discover -s SDK/client/python/licenx/test -p "test_login_cleanup.py"` from repository root after installing the source SDK in an isolated environment.
