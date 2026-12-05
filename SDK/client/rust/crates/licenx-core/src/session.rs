use crate::{policy::Policy, protocol::{VerifiedHeartbeat,VerifiedLogin}, Error, Result};
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State { LoggedOut, Online, HttpFallback, Connected, OfflineGrace, PausedUnverified }
pub struct Session {
    generation: u64,
    login: Option<VerifiedLogin>,
    policy: Policy,
    anchor: Option<(u64,u64)>,
    outage: Option<u64>,
    state: State,
}
impl Session {
    pub fn new(policy: Policy) -> Self {
        Self { generation:0, login:None, policy, anchor:None, outage:None, state:State::LoggedOut }
    }
    pub fn generation(&self) -> u64 { self.generation }
    pub fn login(&self) -> Option<&VerifiedLogin> { self.login.as_ref() }
    pub fn has_login_session(&self) -> bool { self.login.is_some() }
    pub fn anchor(&self) -> Option<(u64,u64)> { self.anchor }
    pub fn state(&self, now: u64) -> State {
        if self.login.is_none() { State::LoggedOut }
        else if !self.can_authorize(now) { State::PausedUnverified }
        else { self.state }
    }
    pub fn can_authorize(&self, now: u64) -> bool {
        let (Some(login), Some(anchor)) = (&self.login, self.anchor) else { return false };
        if matches!(self.state,State::LoggedOut|State::PausedUnverified) { return false; }
        let Ok(server) = Policy::server_now(anchor,now) else { return false };
        if login.expires_at.is_some_and(|v| server >= v) { return false; }
        let Some(elapsed) = now.checked_sub(anchor.1) else { return false };
        if let Some(start) = self.outage {
            now.checked_sub(start).is_some_and(|t| t < self.policy.grace_ms)
                && elapsed < self.policy.freshness_ms.saturating_add(self.policy.grace_ms)
        } else { elapsed < self.policy.freshness_ms }
    }
    pub fn accept_login(&mut self, proof: VerifiedLogin, now: u64) {
        self.generation = self.generation.saturating_add(1);
        self.anchor = Some((proof.server_time,now));
        self.login = Some(proof); self.outage=None; self.state=State::Online;
    }
    pub fn heartbeat(&mut self, gen: u64, proof: VerifiedHeartbeat, now: u64) -> Result<()> {
        if gen != self.generation { return Err(Error::SessionChanged); }
        let login = self.login.as_mut().ok_or(Error::NotAuthorized)?;
        if self.anchor.is_some_and(|(server,mono)| now < mono || proof.server_time < server) {
            self.state=State::PausedUnverified; return Err(Error::InvalidResponse);
        }
        if login.expires_at.is_some_and(|t| t <= proof.server_time) {
            self.clear(); return Err(Error::TerminalDenial);
        }
        if proof.logout.is_some() { login.logout=proof.logout; }
        self.anchor=Some((proof.server_time,now)); self.outage=None;
        if self.state != State::Connected { self.state=State::HttpFallback; }
        Ok(())
    }
    pub fn failed(&mut self, gen:u64, error:Error, now:u64) -> Result<()> {
        if gen != self.generation { return Err(Error::SessionChanged); }
        if error == Error::TerminalDenial { self.clear(); return Err(error); }
        if self.login.is_some() {
            let was_authorized = self.can_authorize(now);
            let had_outage = self.outage.is_some();
            let start = *self.outage.get_or_insert(now);
            if (!was_authorized && !had_outage) || !error.transient() || self.state == State::PausedUnverified || self.policy.grace_ms == 0
                || now.checked_sub(start).is_none_or(|t| t>=self.policy.grace_ms) {
                self.state=State::PausedUnverified;
            } else { self.state=State::OfflineGrace; }
        }
        Err(error)
    }
    pub fn pause(&mut self, gen:u64) -> Result<()> {
        if gen != self.generation { return Err(Error::SessionChanged); }
        if self.login.is_some() { self.state=State::PausedUnverified; }
        Ok(())
    }
    pub fn connected(&mut self, gen:u64, now:u64) -> Result<()> {
        if gen != self.generation { return Err(Error::SessionChanged); }
        if !self.can_authorize(now) { return Err(Error::NotAuthorized); }
        self.state=State::Connected; Ok(())
    }
    pub fn clear(&mut self) {
        self.generation=self.generation.saturating_add(1);
        self.login=None; self.anchor=None; self.outage=None; self.state=State::LoggedOut;
    }
}
