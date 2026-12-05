use thiserror::Error;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Error)]
pub enum Error {
    #[error("CONFIG_INVALID")] ConfigInvalid,
    #[error("IDENTITY_UNAVAILABLE")] IdentityUnavailable,
    #[error("INVALID_RESPONSE")] InvalidResponse,
    #[error("SIGNATURE_FAILED")] SignatureFailed,
    #[error("VALIDATION_BINDING_FAILED")] BindingFailed,
    #[error("AUTH_REJECTED")] AuthRejected,
    #[error("DENIAL_UNVERIFIED")] DenialUnverified,
    #[error("LICENSE_TERMINATED")] TerminalDenial,
    #[error("TIMEOUT")] Timeout,
    #[error("SERVER_UNREACHABLE")] Network,
    #[error("TLS_OR_TRANSPORT_UNVERIFIED")] TransportUnverified,
    #[error("SERVICE_UNAVAILABLE")] ServiceUnavailable,
    #[error("RATE_LIMITED")] RateLimited,
    #[error("NOT_AUTHORIZED")] NotAuthorized,
    #[error("SESSION_CHANGED")] SessionChanged,
    #[error("PREVIOUS_SESSION_LOGOUT_FAILED")] PendingRelease,
    #[error("INVALID_LOGOUT_PROOF")] LogoutProof,
    #[error("REALTIME_UNAVAILABLE")] RealtimeUnavailable,
    #[error("REALTIME_PROOF_INVALID")] RealtimeProof,
    #[error("INVALID_STATS")] InvalidStats,
    #[error("STATS_UNAVAILABLE")] StatsUnavailable,
    #[error("RANDOM_UNAVAILABLE")] RandomUnavailable,
}
pub type Result<T> = std::result::Result<T, Error>;
impl Error {
    pub fn transient(self) -> bool {
        matches!(self, Self::Timeout | Self::Network | Self::ServiceUnavailable | Self::RateLimited)
    }
}
