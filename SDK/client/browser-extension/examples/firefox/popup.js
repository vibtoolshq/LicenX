const api=globalThis.browser??globalThis.chrome;
const output=document.getElementById("status");
async function send(message){
 try{const result=await api.runtime.sendMessage(message);
  output.textContent=result?.ok?(result.outcome?result.outcome+" · ":"")+(result.status.authorized?"Verified":"Not authorized")+" · "+result.status.state:(result?.code??"INITIALIZATION_FAILED");
 }catch{output.textContent="INITIALIZATION_FAILED";}
}
document.getElementById("login").addEventListener("submit",event=>{
 event.preventDefault();const input=document.getElementById("key");const key=input.value;input.value="";void send({action:"login",key});
});
for(const [id,action] of [["ping","ping"],["logout","logout"],["refresh","status"]])document.getElementById(id).addEventListener("click",()=>void send({action}));
void send({action:"status"});
