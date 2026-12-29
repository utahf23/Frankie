// Device notifications. No UI changes: only the browser's own permission prompt.
(()=>{
const API='https://studyapp-push.utahf23.workers.dev';
if(!('serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window))return;
const signedIn=()=>typeof S!=='undefined'&&!!S.user;
const at=(day,h,m=0)=>{const d=new Date(day);d.setHours(h,m,0,0);return d.getTime()};
const ymd=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
function build(){
 const out=[],add=(t,title,body)=>{if(t>Date.now())out.push({at:t,title,body})};
 for(let i=0;i<14;i++){
  const d=new Date();d.setDate(d.getDate()+i);
  const k=ymd(d),w=d.toDateString().slice(0,3);
  for(let h=8;h<19;h++){const c=(S.tt||{})[w+h];if(c)add(at(d,h-1,50),'Class in 10 minutes',c+' at '+h+':00')}
  const due=(S.tasks||[]).filter(x=>!x.d&&x.due===k);
  if(due.length){const b=due.length===1?due[0].t:due.length+' tasks, starting with '+due[0].t;add(at(d,9),'Due today',b);add(at(d,17),'Still pending',b)}
  add(at(d,19),'Time to study','A short session today keeps you on track.');
 }
 for(const x of S.exams||[])for(const n of [14,7,3,1,0]){
  const d=new Date(x.d+'T00:00:00');d.setDate(d.getDate()-n);
  add(at(d,8),n===0?'Exam today':n===1?'Exam tomorrow':n+' days to your exam',n===0?'Good luck with '+x.n+'!':x.n)}
 const l=new Date();l.setDate(l.getDate()+3);add(at(l,12),'We miss you','Come back and review your flashcards.');
 return out.sort((a,b)=>a.at-b.at).slice(0,200)}
let last='';
async function sync(){
 try{
  if(Notification.permission!=='granted')return;
  const reg=await navigator.serviceWorker.ready;
  let sub=await reg.pushManager.getSubscription();
  if(!sub){const {key}=await (await fetch(API+'/key')).json();
   sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:Uint8Array.from(atob(key.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0))})}
  const body=JSON.stringify({sub,reminders:signedIn()?build():[]});
  if(body===last)return;
  const r=await fetch(API+'/sync',{method:'POST',headers:{'Content-Type':'application/json'},body,keepalive:body.length<60000});
  if(r.ok)last=body;
 }catch(e){console.warn('push',e)}}
addEventListener('click',async()=>{if(signedIn()&&Notification.permission==='default'){await Notification.requestPermission();sync()}},true);
addEventListener('load',()=>setTimeout(sync,3000));
document.addEventListener('visibilitychange',sync);
setInterval(sync,60000);
})();
