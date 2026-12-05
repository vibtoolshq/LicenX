//! The frozen server signs flat ASCII-key JSON objects, not RFC 8785.
use crate::{Error, Result};
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};
use std::fmt;

pub const MAX_FRAME: usize = 64 * 1024;
pub const MAX_SAFE: i64 = 9_007_199_254_740_991;
struct Flat(Map<String, Value>);
impl<'de> Deserialize<'de> for Flat {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Flat;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str("unique-key flat object") }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> std::result::Result<Flat, A::Error> {
                let mut m = Map::new();
                while let Some((k, v)) = a.next_entry::<String, Value>()? {
                    if m.contains_key(&k) || !valid_key(&k) || !valid_value(&v) {
                        return Err(serde::de::Error::custom("unsupported wire shape"));
                    }
                    m.insert(k, v);
                }
                Ok(Flat(m))
            }
        }
        d.deserialize_map(V)
    }
}
fn valid_key(k: &str) -> bool {
    k.as_bytes().first().is_some_and(|b| b.is_ascii_alphabetic() || *b == b'_')
        && k.len() <= 128 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}
fn valid_value(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) | Value::String(_) => true,
        Value::Number(n) => n.as_i64().is_some_and(|i| (-MAX_SAFE..=MAX_SAFE).contains(&i)),
        _ => false,
    }
}
pub fn parse_flat(raw: &[u8]) -> Result<Map<String, Value>> {
    if raw.len() > MAX_FRAME { return Err(Error::InvalidResponse); }
    serde_json::from_slice::<Flat>(raw).map(|f| f.0).map_err(|_| Error::InvalidResponse)
}
pub fn canonical_bytes(m: &Map<String, Value>) -> Result<Vec<u8>> {
    if m.iter().any(|(k,v)| !valid_key(k) || !valid_value(v)) { return Err(Error::InvalidResponse); }
    // Explicit sort remains correct even if serde_json preserve_order is unified by a host.
    let sorted: std::collections::BTreeMap<_,_> = m.iter().collect();
    serde_json::to_vec(&sorted).map_err(|_| Error::InvalidResponse)
}
