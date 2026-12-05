use crate::{canonical::{canonical_bytes, parse_flat}, Error, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{pkcs8::DecodePublicKey, VerifyingKey as EdKey};
use rsa::{traits::PublicKeyParts, RsaPublicKey, pkcs1v15};
use rsa::signature::Verifier;
use sha2::Sha256;
use serde_json::{Map, Value};

#[derive(Clone)]
pub enum TrustedKey { Rsa(pkcs1v15::VerifyingKey<Sha256>), Ed(EdKey) }
impl TrustedKey {
    pub fn from_pem(pem: &str) -> Result<Self> {
        let normalized = pem.trim().replace("\\n", "\n");
        if let Ok(key) = RsaPublicKey::from_public_key_pem(&normalized) {
            if !(2048..=4096).contains(&key.n().bits()) { return Err(Error::ConfigInvalid); }
            return Ok(Self::Rsa(pkcs1v15::VerifyingKey::new(key)));
        }
        EdKey::from_public_key_pem(&normalized).map(Self::Ed).map_err(|_| Error::ConfigInvalid)
    }
    pub fn verify(&self, bytes: &[u8], signature: &str) -> Result<()> {
        if signature.len() > 2048 { return Err(Error::SignatureFailed); }
        let raw = STANDARD.decode(signature).map_err(|_| Error::SignatureFailed)?;
        let valid = match self {
            Self::Rsa(k) => pkcs1v15::Signature::try_from(raw.as_slice()).ok().is_some_and(|s| k.verify(bytes, &s).is_ok()),
            Self::Ed(k) => ed25519_dalek::Signature::from_slice(&raw).ok().is_some_and(|s| k.verify_strict(bytes, &s).is_ok()),
        };
        if valid { Ok(()) } else { Err(Error::SignatureFailed) }
    }
    pub fn verified_object(&self, raw: &[u8]) -> Result<Map<String, Value>> {
        let mut obj = parse_flat(raw)?;
        let signature = obj.remove("signature").and_then(|v| v.as_str().map(str::to_owned)).ok_or(Error::SignatureFailed)?;
        obj.remove("public_key"); // Never replace the configured trust anchor.
        self.verify(&canonical_bytes(&obj)?, &signature)?;
        Ok(obj)
    }
}
