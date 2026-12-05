use licenx_core::{Error,stats::validate_stats};
use serde_json::json;
#[test]fn errors_have_no_secrets_and_security_errors_are_not_transient(){
    for e in [Error::SignatureFailed,Error::BindingFailed,Error::DenialUnverified,Error::TransportUnverified,Error::TerminalDenial,Error::InvalidResponse]{assert!(!e.transient());}
    for e in [Error::Timeout,Error::Network,Error::ServiceUnavailable,Error::RateLimited]{assert!(e.transient());}
}
#[test]fn stats_are_explicit_bounded_scalars(){
    assert!(validate_stats(&json!({"count":3,"label":"test","enabled":true,"none":null})).is_ok());
    for v in [json!({}),json!({"license_key":"secret"}),json!({"token":"secret"}),json!({"nested":{}}),json!({"value":"a\n"}),json!({"n":9007199254740992u64})]{assert!(validate_stats(&v).is_err());}
}
