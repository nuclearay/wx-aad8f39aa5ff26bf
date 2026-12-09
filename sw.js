// App shell for faster return visits, plus lightning notifications.
// version 20261209a
// Navigations serve the cached page immediately, then a network read that bypasses the
// HTTP cache (GitHub Pages max-age=600). If that copy differs, open windows load it once.
// pollen.json is not handled here. It is republished on its own schedule and the page revalidates it.
const SHELL='wx-shell-20261209a';
const SHELL_FILES=['./','./index.html','./manifest.json','./icon-192.png','./icon-512.png'];

function storedResponse(res,body){
  // fetch() already decoded the body. Keeping content-encoding would make the cache serve garbage.
  const headers=new Headers(res.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(body,{status:res.status,statusText:res.statusText,headers});
}
function bufEq(a,b){
  if(!a||!b||a.byteLength!==b.byteLength)return false;
  const u=new Uint8Array(a),v=new Uint8Array(b);
  for(let i=0;i<u.length;i++)if(u[i]!==v[i])return false;
  return true;
}
async function store(cache,url){
  const res=await fetch(url,{cache:'reload'});
  if(!res.ok)throw new Error('shell '+url+' '+res.status);
  const body=await res.arrayBuffer();
  await cache.put(url,storedResponse(res,body));
}
async function reloadOpenClients(){
  if(reloadOpenClients.busy)return;
  reloadOpenClients.busy=1;
  try{
    const cs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    await Promise.all(cs.map(async c=>{
      if(typeof c.navigate==='function'){await c.navigate(c.url);return}
      try{c.postMessage({type:'shell-reload'})}catch(err){}
    }));
  }finally{
    setTimeout(()=>{reloadOpenClients.busy=0},4000);
  }
}
async function pullIndex(){
  const res=await fetch('./index.html',{cache:'reload'});
  if(!res.ok)return null;
  const buf=await res.arrayBuffer();
  const cache=await caches.open(SHELL);
  const prev=await cache.match('./index.html');
  const old=prev?await prev.arrayBuffer():null;
  const changed=!!old&&!bufEq(old,buf);
  const copy=buf.slice(0);
  await cache.put('./index.html',storedResponse(res,buf));
  try{await cache.put('./',storedResponse(res,copy))}catch(err){}
  return {changed};
}

self.addEventListener('install',()=>self.skipWaiting());

// Fill the shell cache after the page has its weather response, so this download
// does not compete with the first forecast on a cold start.
self.addEventListener('message',e=>{
  if(!e.data||(e.data.type!=='shell-cache'&&e.data.type!=='shell-refresh'))return;
  e.waitUntil((async()=>{
    const cache=await caches.open(SHELL);
    if(e.data.type==='shell-cache'&&await cache.match('./index.html'))return;
    if(e.data.type==='shell-refresh'){
      await pullIndex();
      await reloadOpenClients();
      return;
    }
    for(const url of SHELL_FILES){try{await store(cache,url)}catch(err){}}
  })());
});

self.addEventListener('activate',e=>{
  e.waitUntil((async()=>{
    const keys=await caches.keys();
    const oldName=keys.find(k=>k.startsWith('wx-shell-')&&k!==SHELL);
    let oldBuf=null;
    if(oldName){
      const old=await caches.open(oldName);
      const m=await old.match('./index.html');
      if(m)oldBuf=await m.arrayBuffer();
    }
    await Promise.all(keys.filter(k=>k.startsWith('wx-shell-')&&k!==SHELL).map(k=>caches.delete(k)));
    await self.clients.claim();
    try{
      const res=await fetch('./index.html',{cache:'reload'});
      if(!res.ok)return;
      const buf=await res.arrayBuffer();
      const cache=await caches.open(SHELL);
      await cache.put('./index.html',storedResponse(res,buf));
      if(oldBuf&&!bufEq(oldBuf,buf))await reloadOpenClients();
    }catch(err){}
  })());
});

self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window'}).then(c=>c.length?c[0].focus():self.clients.openWindow('./index.html')));
});

async function shellNavigate(e){
  const cache=await caches.open(SHELL);
  const cached=await cache.match('./index.html')||await cache.match('./');
  // Bypass the HTTP cache. Pages max-age would otherwise keep yesterday's file for 10 minutes.
  const update=(async()=>{
    let res;
    try{res=await fetch(e.request,{cache:'reload'})}catch(err){return null}
    if(!res||!res.ok)return null;
    const buf=await res.arrayBuffer();
    let changed=false;
    if(cached){
      const old=await cached.clone().arrayBuffer();
      changed=!bufEq(old,buf);
    }
    await cache.put('./index.html',storedResponse(res,buf));
    if(changed)await reloadOpenClients();
    return new Response(buf,{status:res.status,statusText:res.statusText,headers:res.headers});
  })().catch(()=>null);
  e.waitUntil(update.catch(()=>{}));
  if(cached)return cached.clone();
  const res=await update;
  if(res)return res;
  return new Response('Offline',{status:503,headers:{'Content-Type':'text/plain'}});
}

self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET'||req.mode!=='navigate')return;
  const url=new URL(req.url);
  if(url.origin!==self.location.origin)return;
  if(url.pathname.endsWith('/pollen.json'))return;
  e.respondWith(shellNavigate(e));
});
