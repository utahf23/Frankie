const enc=new TextEncoder(), ORIGIN='https://utahf23.github.io';
const b64=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=/g,'');
const un=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const cat=(...a)=>{const o=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let i=0;for(const x of a){o.set(x,i);i+=x.length}return o};
const HOSTS=/^https:\/\/([a-z0-9-]+\.)*(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)\//;
async function hkdf(salt,ikm,info,len){const k=await crypto.subtle.importKey('raw',ikm,'HKDF',false,['deriveBits']);
 return new Uint8Array(await crypto.subtle.deriveBits({name:'HKDF',hash:'SHA-256',salt,info},k,len*8))}
export async function encrypt(p256dh,auth,text){
 const ua=un(p256dh),as=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveBits']);
 const pub=new Uint8Array(await crypto.subtle.exportKey('raw',as.publicKey));
 const uaKey=await crypto.subtle.importKey('raw',ua,{name:'ECDH',namedCurve:'P-256'},false,[]);
 const secret=new Uint8Array(await crypto.subtle.deriveBits({name:'ECDH',public:uaKey},as.privateKey,256));
 const ikm=await hkdf(un(auth),secret,cat(enc.encode('WebPush: info\0'),ua,pub),32);
 const salt=crypto.getRandomValues(new Uint8Array(16));
 const cek=await hkdf(salt,ikm,enc.encode('Content-Encoding: aes128gcm\0'),16);
 const nonce=await hkdf(salt,ikm,enc.encode('Content-Encoding: nonce\0'),12);
 const key=await crypto.subtle.importKey('raw',cek,'AES-GCM',false,['encrypt']);
 const body=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce},key,cat(enc.encode(text),new Uint8Array([2]))));
 return cat(salt,new Uint8Array([0,0,16,0,65]),pub,body)}
async function vapid(db){
 let r=await db.prepare('SELECT v FROM cfg WHERE k="vapid"').first();
 if(!r){const k=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']);
  const v=JSON.stringify({jwk:await crypto.subtle.exportKey('jwk',k.privateKey),pub:b64(await crypto.subtle.exportKey('raw',k.publicKey))});
  await db.prepare('INSERT OR IGNORE INTO cfg VALUES("vapid",?)').bind(v).run();
  r=await db.prepare('SELECT v FROM cfg WHERE k="vapid"').first()}
 return JSON.parse(r.v)}
async function send(db,v,x){
 const key=await crypto.subtle.importKey('jwk',v.jwk,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
 const j=o=>b64(enc.encode(JSON.stringify(o)));
 const data=j({typ:'JWT',alg:'ES256'})+'.'+j({aud:new URL(x.endpoint).origin,exp:Math.floor(Date.now()/1000)+43200,sub:'mailto:utahf23@gmail.com'});
 const sig=b64(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,enc.encode(data)));
 const res=await fetch(x.endpoint,{method:'POST',headers:{Authorization:`vapid t=${data}.${sig}, k=${v.pub}`,'Content-Encoding':'aes128gcm',TTL:'3600',Urgency:'high'},
  body:await encrypt(x.p256dh,x.auth,JSON.stringify({title:x.title,body:x.body}))});
 if(res.status===404||res.status===410)await db.batch([db.prepare('DELETE FROM subs WHERE endpoint=?').bind(x.endpoint),db.prepare('DELETE FROM rem WHERE endpoint=?').bind(x.endpoint)])}
const hits=new Map();
const tooFast=(k,max)=>{const n=Date.now(),l=(hits.get(k)||[]).filter(t=>n-t<6e4);l.push(n);hits.set(k,l);if(hits.size>5000)hits.delete(hits.keys().next().value);return l.length>max};
async function same(a,b){const [x,y]=await Promise.all([a,b].map(async s=>new Uint8Array(await crypto.subtle.digest('SHA-256',enc.encode(s)))));return x.reduce((d,v,i)=>d|(v^y[i]),0)===0}
const cut=(s,n)=>String(s||'').slice(0,n);
export default{
 async fetch(req,env){
  const h={'Access-Control-Allow-Origin':ORIGIN,'Access-Control-Allow-Headers':'Content-Type,Authorization'};
  if(req.method==='OPTIONS')return new Response(null,{headers:h});
  const path=new URL(req.url).pathname,db=env.DB;
  if(path==='/key')return Response.json({key:(await vapid(db)).pub},{headers:h});
  if(req.method!=='POST')return new Response('ok',{headers:h});
  const ip=req.headers.get('CF-Connecting-IP');
  if(tooFast(path+ip,path==='/announce'?5:60))return new Response('slow down',{status:429,headers:h});
  if(+req.headers.get('Content-Length')>100000)return new Response('too large',{status:413,headers:h});
  const d=await req.json().catch(()=>null)||{};
  if(path==='/sync'){
   const s=d.sub;if(!s||!HOSTS.test(s.endpoint||'')||!s.keys)return new Response('bad',{status:400,headers:h});
   const q=[db.prepare('INSERT OR REPLACE INTO subs VALUES(?,?,?)').bind(s.endpoint,cut(s.keys.p256dh,100),cut(s.keys.auth,40)),
    db.prepare('DELETE FROM rem WHERE endpoint=? AND admin=0 AND at>?').bind(s.endpoint,Date.now())];
   for(const r of (Array.isArray(d.reminders)?d.reminders:[]).slice(0,200))if(r&&r.at>Date.now()&&r.at<Date.now()+4e10)q.push(db.prepare('INSERT INTO rem VALUES(?,?,?,?,0)').bind(s.endpoint,+r.at,cut(r.title,80),cut(r.body,200)));
   await db.batch(q);return new Response('saved',{headers:h})}
  if(path==='/announce'){
   if(!env.ADMIN_KEY||!await same(req.headers.get('Authorization')||'','Bearer '+env.ADMIN_KEY))return new Response('denied',{status:401,headers:h});
   await db.prepare('INSERT INTO rem SELECT endpoint,?,?,?,1 FROM subs').bind(Date.now(),cut(d.title,80),cut(d.body,200)).run();
   return new Response('queued',{headers:h})}
  return new Response('not found',{status:404,headers:h})},
 async scheduled(e,env){
  const db=env.DB,now=Date.now();
  const {results}=await db.prepare('SELECT rem.rowid id,rem.*,p256dh,auth FROM rem JOIN subs USING(endpoint) WHERE at<=? ORDER BY at LIMIT 20').bind(now).all();
  if(!results.length)return;
  await db.batch(results.map(x=>db.prepare('DELETE FROM rem WHERE rowid=?').bind(x.id)));
  const v=await vapid(db);
  await Promise.allSettled(results.filter(x=>now-x.at<21600000).map(x=>send(db,v,x)))}
};
