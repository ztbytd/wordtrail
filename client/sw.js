const VERSION='__ASSET_VERSION__';
const PREFIX='wordtrail-shell-';
const CACHE=PREFIX+VERSION;
const ORIGIN=self.location.origin;
const READY=new URL('/__wordtrail_shell_ready__?v='+encodeURIComponent(VERSION),ORIGIN).href;
const ASSETS=['/','/app.js?v='+VERSION,'/style.css?v='+VERSION,'/vendor.js?v='+VERSION,'/vendor.css?v='+VERSION,'/icon.svg','/manifest.webmanifest'];
const CONTENT_TYPES={
 '/':['text/html'],
 '/app.js':['text/javascript','application/javascript'],
 '/style.css':['text/css'],
 '/vendor.js':['text/javascript','application/javascript'],
 '/vendor.css':['text/css'],
 '/icon.svg':['image/svg+xml'],
 '/manifest.webmanifest':['application/manifest+json','application/json']
};

function shellSpec(request){
 if(request.method!=='GET')return null;
 const url=new URL(request.url);
 if(url.origin!==ORIGIN)return null;
 const key=url.pathname+url.search;
 return ASSETS.includes(key)?{key,path:url.pathname,url:new URL(key,ORIGIN).href}:null;
}

async function validShell(response,spec){
 if(!response?.ok||response.redirected||['opaque','opaqueredirect'].includes(response.type))return false;
 const type=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(!CONTENT_TYPES[spec.path]?.includes(type))return false;
 // Read the complete body before accepting it. A response that sends headers
 // but stalls midway is covered by the same download deadline.
 if(spec.path==='/')return /\bid\s*=\s*["']wordtrail-app["']/i.test(await response.clone().text());
 await response.clone().arrayBuffer();return true;
}

async function downloadShell(request,spec){
 const controller=new AbortController();let timer;
 try{
  return await Promise.race([
   (async()=>{const response=await fetch(request,{signal:controller.signal});return {response,valid:await validShell(response,spec)};})(),
   new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error('Shell download timed out'));},5000);})
  ]);
 }finally{clearTimeout(timer);}
}

async function completeCache(cache){
 const marker=await cache.match(READY);
 if(!marker||await marker.text()!==VERSION)return false;
 for(const key of ASSETS){
  const spec=shellSpec(new Request(new URL(key,ORIGIN)));
  if(!await validShell(await cache.match(spec.url),spec))return false;
 }
 return true;
}

async function installShell(){
 const existed=(await caches.keys()).includes(CACHE);
 try{
  // Fetch and validate the whole release before changing its persistent cache.
  const downloads=await Promise.all(ASSETS.map(async key=>{
   const request=new Request(new URL(key,ORIGIN),{cache:'reload',credentials:'same-origin'}),spec=shellSpec(request);
   const result=await downloadShell(request,spec);
   if(!result.valid)throw new Error('Invalid shell response: '+spec.path);
   return {spec,response:result.response};
  }));
  const cache=await caches.open(CACHE);
  for(const {spec,response} of downloads)await cache.put(spec.url,response);
  await cache.put(READY,new Response(VERSION,{headers:{'content-type':'text/plain'}}));
  await self.skipWaiting();
 }catch(error){
  // A failed update must leave a previously usable release in place.
  if(!existed)await caches.delete(CACHE);
  throw error;
 }
}

async function activateShell(){
 const cache=await caches.open(CACHE);
 if(!await completeCache(cache))throw new Error('Offline shell is incomplete');
 await self.clients.claim();
 const keys=await caches.keys();
 await Promise.all(keys.filter(key=>key.startsWith(PREFIX)&&key!==CACHE).map(key=>caches.delete(key)));
}

async function networkFirst(request,spec,updates){
 try{
  const {response,valid}=await downloadShell(request,spec);
  if(valid)updates.push(caches.open(CACHE).then(cache=>cache.put(spec.url,response.clone())));
  return response;
 }catch{
  try{
   const cached=await(await caches.open(CACHE)).match(spec.url);
   if(await validShell(cached,spec))return cached;
  }catch{}
  return new Response('当前离线，页面尚未缓存。联网后再试。',{status:503,headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'}});
 }
}

self.addEventListener('install',event=>event.waitUntil(installShell()));
self.addEventListener('activate',event=>event.waitUntil(activateShell()));
self.addEventListener('fetch',event=>{
 const spec=shellSpec(event.request);
 // API, authentication, other routes and other asset versions stay with the
 // browser/network. In particular, an API failure can never become HTML.
 if(!spec)return;
 const updates=[],response=networkFirst(event.request,spec,updates);
 event.respondWith(response);
 event.waitUntil(response.then(()=>Promise.allSettled(updates)));
});
