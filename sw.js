const PREFIX='solar-atlas-v3-',BUILD='__SOLAR_BUILD_VERSION__',VERSION=PREFIX+BUILD;
// Written by the build: for each device profile, every file the default view needs (assets/boot-plan.json).
const PLAN=/*SOLAR_BOOT_PLAN*/null;
const PROFILE=new URL(self.location.href).searchParams.get('p')||'desktop';
const SHELL=['./','./config.js',`./bootstrap.js?v=${BUILD}`,`./styles.css?v=${BUILD}`,'./lite.html','./manifest.webmanifest','./favicon.svg','./assets/app-icon.png','./assets/catalog/stars-index.json'];
const bootFiles=()=>((PLAN&&PLAN.profiles[PROFILE])||[]).filter(row=>row[5]).map(row=>`./assets/${row[5]}${row[0]==='bundle'?`?v=${BUILD}`:''}`);
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(VERSION);await cache.addAll([...SHELL,...bootFiles()]);await self.skipWaiting();})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==VERSION)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{
  const request=event.request;if(request.method!=='GET')return;const url=new URL(request.url);if(url.origin!==self.location.origin)return;
  // Pages come fresh from the network; offline, the saved page for the same path opens whatever its query.
  if(request.mode==='navigate'){event.respondWith((async()=>{try{const response=await fetch(request);if(response.ok)(await caches.open(VERSION)).put(url.origin+url.pathname,response.clone());return response;}catch{const cache=await caches.open(VERSION);return (await cache.match(request,{ignoreSearch:true}))||(await cache.match('./'))||(await cache.match('./lite.html'));}})());return;}
  // Files match by their exact address, so a new build's ?v= never receives the previous build's script.
  event.respondWith((async()=>{
    const cache=await caches.open(VERSION),cached=await cache.match(request);if(cached)return cached;
    try{const response=await fetch(request);if(response.ok&&/\.(?:png|jpg|jpeg|json|bin|webp|js|css|svg)$/.test(url.pathname))cache.put(request,response.clone());return response;}
    catch{
      // Page images get a placeholder offline; textures fetched by the scenes fail instead and keep the copy they already show.
      if(request.destination==='image'){const fallback=await cache.match('./assets/base/moon.jpg');if(fallback)return fallback;}
      return new Response('Offline resource unavailable',{status:503,headers:{'Content-Type':'text/plain; charset=utf-8'}});
    }
  })());
});
