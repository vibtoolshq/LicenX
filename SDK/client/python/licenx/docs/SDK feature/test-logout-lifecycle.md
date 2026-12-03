# Logout Signal Lifecycle Tests

Test source: `SDK/client/python/licenx/test/test_logout_lifecycle.py`

These tests exercise exit-hook semantics: existing callable signal handlers are invoked after cleanup, cleanup occurs only once, default handlers preserve process termination behavior, ignored signals stay ignored, and disabling auto-logout does not alter host handlers.

The tests isolate and mock process signals; they do not terminate the test process or prove cleanup under forced kill/power loss. Run with `python -m unittest discover -s SDK/client/python/licenx/test -p "test_logout_lifecycle.py"` from repository root after installing the source SDK in an isolated environment.
