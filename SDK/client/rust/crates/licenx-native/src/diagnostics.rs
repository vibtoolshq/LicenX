use licenx_core::Error;
use std::collections::VecDeque;
#[derive(Clone,Copy,Debug,PartialEq,Eq)]
pub struct Diagnostic { pub stage: &'static str, pub code: Error }
#[derive(Default)]
pub(crate) struct Diagnostics(VecDeque<Diagnostic>);
impl Diagnostics {
    pub fn record(&mut self,stage:&'static str,code:Error){
        if self.0.len()==32{self.0.pop_front();}
        self.0.push_back(Diagnostic{stage,code});
    }
    pub fn snapshot(&self)->Vec<Diagnostic>{self.0.iter().copied().collect()}
}
