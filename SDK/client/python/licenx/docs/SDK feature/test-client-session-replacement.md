# Session Replacement Tests

Test source: `SDK/client/python/licenx/test/test_client_session_replacement.py`

These unit tests protect the `XLicenseClient.login()` replacement contract. A first login must not send a spurious logout. An active-session replacement validates the candidate first using a separate communicator. Failed validation preserves the existing session and worker. A different verified key is installed only after confirmed proof-bound release of the old slot; if release is unconfirmed, the existing UI session is retained, authorization requires signed re-verification, and candidate cleanup is best-effort. Same-key revalidation does not unbind the current device. A late reply for a changed session is rejected. A pending release from explicit logout must be reconciled before a new binding; `PREVIOUS_SESSION_LOGOUT_FAILED` (503) can block login.

From repository root, after installing the source SDK in an isolated environment, run `python -m unittest discover -s SDK/client/python/licenx/test -p "test_client_session_replacement.py"`. These tests mock the server; they do not verify hosted slot release.
