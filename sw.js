// Офлайн-оболочка: сначала сеть, при отсутствии сети — кэш. Данные GitHub не кэшируются.
const C='tempo-v10';
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll(['./','./index.html','./manifest.webmanifest','./icon-180.png'])))});
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(k=>/^tempo-v\d+$/.test(k)&&k!==C).map(k=>caches.delete(k)));
  await self.clients.claim()
})()));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!=='GET'||u.origin!==location.origin)return;
  if(!u.href.startsWith(self.registration.scope))return;
  e.respondWith((async()=>{
    const cache=await caches.open(C);
    try{
      const r=await fetch(e.request);
      if(r.ok&&r.status===200)await cache.put(e.request,r.clone()).catch(()=>{});
      return r
    }catch{
      return await cache.match(e.request)||(e.request.mode==='navigate'&&await cache.match('./index.html'))||Response.error()
    }
  })())});
