use crate::{Error,Result};
use serde_json::Value;
pub fn validate_stats(stats:&Value)->Result<()> {
    let m=stats.as_object().ok_or(Error::InvalidStats)?;
    if !(1..=40).contains(&m.len()) || serde_json::to_vec(stats).map_err(|_|Error::InvalidStats)?.len()>4096 { return Err(Error::InvalidStats); }
    for (k,v) in m {
        let compact:String=k.to_ascii_lowercase().chars().filter(|c|c.is_ascii_alphanumeric()).collect();
        if k.is_empty() || k.chars().count()>64 || k.trim()!=k || k.chars().any(char::is_control)
            || matches!(k.to_ascii_lowercase().as_str(),"__proto__"|"constructor"|"prototype")
            || ["password","passwd","secret","token","private","credential","cookie","authorization","licensekey","hwid","bearer","accesskey","apikey"].iter().any(|x|compact.contains(*x)) { return Err(Error::InvalidStats); }
        match v {
            Value::Null|Value::Bool(_)=>{},
            Value::String(s) if s.chars().count()<=256 && !s.chars().any(char::is_control)=>{},
            Value::Number(n) if n.as_f64().is_some_and(|f|f.is_finite() && f.abs()<=9_007_199_254_740_991.0)=>{},
            _=>return Err(Error::InvalidStats),
        }
    }
    Ok(())
}
