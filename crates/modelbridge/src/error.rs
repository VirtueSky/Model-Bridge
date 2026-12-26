//! Error codes shown to MCP clients, and the mapping from provider failures.

use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Code {
    AuthRequired,
    PermissionDenied,
    InvalidInput,
    ModelUnavailable,
    CapabilityUnsupported,
    ProviderAuthFailed,
    RateLimited,
    QuotaExceeded,
    Timeout,
    Cancelled,
    ArtifactIoError,
    InternalError,
}

impl Code {
    pub fn as_str(self) -> &'static str {
        match self {
            Code::AuthRequired => "AUTH_REQUIRED",
            Code::PermissionDenied => "PERMISSION_DENIED",
            Code::InvalidInput => "INVALID_INPUT",
            Code::ModelUnavailable => "MODEL_UNAVAILABLE",
            Code::CapabilityUnsupported => "CAPABILITY_UNSUPPORTED",
            Code::ProviderAuthFailed => "PROVIDER_AUTH_FAILED",
            Code::RateLimited => "RATE_LIMITED",
            Code::QuotaExceeded => "QUOTA_EXCEEDED",
            Code::Timeout => "TIMEOUT",
            Code::Cancelled => "CANCELLED",
            Code::ArtifactIoError => "ARTIFACT_IO_ERROR",
            Code::InternalError => "INTERNAL_ERROR",
        }
    }
}

/// An error whose message is safe to show; never contains secrets.
#[derive(Debug, Clone)]
pub struct Error {
    pub code: Code,
    pub message: String,
    pub retryable: bool,
    pub request_id: Option<String>,
    /// Failed before the request could reach the provider: safe to retry.
    pub before_send: bool,
    /// Detail for the log only.
    pub cause: Option<String>,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: Code, message: impl Into<String>) -> Self {
        Error {
            code,
            message: message.into(),
            retryable: matches!(code, Code::RateLimited | Code::Timeout),
            request_id: None,
            before_send: false,
            cause: None,
        }
    }

    pub fn retryable(mut self) -> Self {
        self.retryable = true;
        self
    }

    pub fn cause(mut self, cause: impl std::fmt::Display) -> Self {
        self.cause = Some(cause.to_string());
        self
    }

    pub fn payload(&self) -> Value {
        json!({ "code": self.code.as_str(), "message": self.message, "retryable": self.retryable, "request_id": self.request_id })
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}

pub fn invalid(message: impl Into<String>) -> Error {
    Error::new(Code::InvalidInput, message)
}

/// Unexpected failures: the detail goes to the log, not to the client.
fn internal(cause: impl std::fmt::Display) -> Error {
    Error::new(Code::InternalError, "An unexpected internal error occurred.").cause(cause)
}
impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        internal(e)
    }
}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        internal(e)
    }
}

/// Maps an HTTP error status of a provider API.
pub fn from_status(provider: &str, status: u16, hint: &str) -> Error {
    let hint = hint.to_lowercase();
    let quota = ["insufficient_quota", "credit balance", "billing", "quota"].iter().any(|w| hint.contains(w));
    let quota_error = || {
        Error::new(
            Code::QuotaExceeded,
            format!("The {provider} account has no remaining quota or credit. Check billing on the provider's dashboard."),
        )
    };
    match status {
        401 | 403 => Error::new(
            Code::ProviderAuthFailed,
            format!("The {provider} API rejected the configured API key. Check or replace the key with `modelbridge provider set-key {provider}`."),
        ),
        404 => Error::new(Code::ModelUnavailable, format!("The {provider} API reports that the requested model is not available.")),
        429 if quota => quota_error(),
        429 => Error::new(Code::RateLimited, format!("The {provider} API rate limit was reached. Retry later.")),
        400 | 422 if quota => quota_error(),
        400 | 422 => invalid(format!("The {provider} API rejected the request parameters.")),
        300..=399 => Error::new(
            Code::InternalError,
            format!("The {provider} API answered with a redirect ({status}), which is not followed. Check the Base URL."),
        ),
        // Not retried automatically (it may already be billed); the client decides.
        s if s >= 500 => Error::new(Code::InternalError, format!("The {provider} API returned a server error ({s}).")).retryable(),
        s => Error::new(Code::InternalError, format!("The {provider} API returned an unexpected error ({s}).")),
    }
}
