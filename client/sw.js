const VERSION='__ASSET_VERSION__';
const PREFIX='wordtrail-shell-';
const CACHE=PREFIX+VERSION;
const ORIGIN=self.location.origin;
const READY=new URL('/__wordtrail_shell_ready__?v='+encodeURIComponent(VERSION),ORIGIN).href;
const ASSETS=['/','/app.js?v='+VERSION,'/style.css?v='+VERSION,'/vendor.js?v='+VERSION,'/vendor.css?v='+VERSION,'/icon.svg','/manifest.webmanifest'];
const PAGE=ASSETS[0];
const VERSIONED=ASSETS.filter(key=>key.includes('?v='));
const CONTENT_TYPES={
 '/':['text/html'],
 '/app.js':['text/javascript','application/javascript'],
 '/style.css':['text/css'],
 '/vendor.js':['text/javascript','application/javascript'],
 '/vendor.css':['text/css'],
 '/icon.svg':['image/svg+xml'],
 '/manifest.webmanifest':['application/manifest+json','application/json']
};

// Catalog shards (T11). Their file names carry the content hash, so a cached
// shard never changes: it is served from cache without a download. The cache
// is kept across shell releases, so a release downloads only changed shards.
const CONTENT_CACHE='wordtrail-catalog';
const SHARD_PREFIX='/catalog/';
const SHARD_NAME=/^([A-Za-z0-9_-]+)\.[a-f0-9]{16}\.json$/;
const SHARD_PATHS=/catalog\/([A-Za-z0-9_-]+)\.[a-f0-9]{16}\.json/g;

function shellSpec(request){
 if(request.method!=='GET')return null;
 const url=new URL(request.url);
 if(url.origin!==ORIGIN)return null;
 const key=url.pathname+url.search;
 if(ASSETS.includes(key))return {key,path:url.pathname,url:url.href,version:VERSION};
 // A page already open during clients.claim() can still request its release's
 // scripts. Serve its committed snapshot, without treating API/auth as assets.
 if(VERSIONED.some(asset=>asset.split('?')[0]===url.pathname)&&/^\?v=[A-Za-z0-9_-]+$/.test(url.search))return {key,path:url.pathname,url:url.href,version:url.search.slice(3)};
 return null;
}

function shardSpec(request){
 if(request.method!=='GET')return null;
 const url=new URL(request.url);
 if(url.origin!==ORIGIN||url.search||!url.pathname.startsWith(SHARD_PREFIX))return null;
 const match=SHARD_NAME.exec(url.pathname.slice(SHARD_PREFIX.length));
 return match?{id:match[1],url:new URL(url.pathname,ORIGIN).href}:null;
}

async function validShell(response,spec,onPage){
 if(!response?.ok||response.redirected||['opaque','opaqueredirect'].includes(response.type))return false;
 const type=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(!CONTENT_TYPES[spec.path]?.includes(type))return false;
 // Read the complete body before accepting it. A response that sends headers
 // but stalls midway is covered by the same download deadline.
 if(spec.path===PAGE){
  const html=await response.clone().text();
  const appPage=/\bid\s*=\s*["']wordtrail-app["']/i.test(html);onPage?.(appPage);
  if(!appPage)return false;
  const links=[...html.matchAll(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)].map(match=>new URL(match[1],new URL(PAGE,ORIGIN)).href);
  return VERSIONED.every(key=>links.includes(new URL(key,ORIGIN).href));
 }
 await response.clone().arrayBuffer();return true;
}

async function validShard(response,spec){
 if(!response?.ok||response.redirected||['opaque','opaqueredirect'].includes(response.type))return false;
 const type=(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
 if(type!=='application/json')return false;
 try{
  const data=JSON.parse(await response.clone().text());
  return data?.id===spec.id&&(spec.id==='search'?data.schema===1&&Array.isArray(data.entries):!!data.words&&typeof data.words==='object');
 }catch{return false;}
}

async function download(request,validate,label){
 const controller=new AbortController();let timer;
 try{
  return await Promise.race([
   (async()=>{const response=await fetch(request,{signal:controller.signal});return {response,valid:await validate(response)};})(),
   new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(new Error(label+' download timed out'));},5000);})
  ]);
 }finally{clearTimeout(timer);}
}

async function downloadShell(request,spec){
 let appPage=false;
 const result=await download(request,response=>validShell(response,spec,value=>{appPage=value;}),'Shell');
 return {...result,appPage};
}

function readyURL(version){const url=new URL(READY);url.searchParams.set('v',version);return url.href;}
async function readyData(cache,version){
 const marker=await cache.match(readyURL(version));if(!marker)return null;
 const text=await marker.text();
 // Releases installed before the manifest was introduced still hold resources
 // needed by open pages. Their old VERSION marker remains a committed snapshot.
 if(text===version)return {version,shards:[]};
 try{const data=JSON.parse(text);return data.version===version&&Array.isArray(data.shards)?data:null;}catch{return null;}
}

async function completeCache(cache){
 const ready=await readyData(cache,VERSION);if(!ready)return false;
 for(const key of ASSETS){
  const spec=shellSpec(new Request(new URL(key,ORIGIN)));
  if(!await validShell(await cache.match(spec.url),spec))return false;
 }
 const content=await caches.open(CONTENT_CACHE);
 for(const url of ready.shards){const spec=shardSpec(new Request(url));if(!spec||!await validShard(await content.match(url),spec))return false;}
 return true;
}

// Shard URLs the release's page lists in its embedded catalog index.
function pageShards(html){
 return [...html.matchAll(SHARD_PATHS)].map(match=>({id:match[1],url:new URL(SHARD_PREFIX+match[0].slice('catalog/'.length),ORIGIN).href}));
}
const cacheKeyURL=entry=>new URL(typeof entry==='string'?entry:entry.url,ORIGIN).href;

function pageCatalog(html){
 const marker=/\bWORDTRAIL_CATALOG_INDEX\s*=\s*/g.exec(html);if(!marker)return null;
 const source=html.slice(marker.index+marker[0].length);let depth=0,quoted=false,escaped=false;
 for(let i=0;i<source.length;i++){
  const char=source[i];
  if(quoted){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;continue;}
  if(char==='"')quoted=true;else if(char==='{')depth++;else if(char==='}'&&--depth===0)try{return JSON.parse(source.slice(0,i+1));}catch{return null;}
 }
 return null;
}

// Resolve old large-shard words against the new stable layout. Merely matching
// shard IDs would miss every dependency when a legacy `shared` file is split.
function pageWordShards(index){
 const result=new Map(),layout=index?.shardLayout;if(!['owner-fnv1a-v1','owner-unit-v2'].includes(layout?.algorithm))return result;
 const owners=new Map();
 for(const book of index.books||[])for(const unit of book.units||[])for(const id of unit.words||[]){if(!owners.has(id))owners.set(id,new Set());owners.get(id).add(book.id);}
 if(layout.algorithm==='owner-unit-v2')for(const book of [...index.books].sort((a,b)=>a.id.localeCompare(b.id)))for(const [unitIndex,unit]of book.units.entries())for(const id of unit.words)if(!result.has(id))result.set(id,'words-'+[...owners.get(id)].sort().map(book=>book.length+'_'+book).join('_')+'-part-'+String(Math.floor(unitIndex/layout.unitsPerShard)).padStart(4,'0'));
 function shard(id){
  if(layout.algorithm==='owner-unit-v2'){
   if(result.has(id))return result.get(id);const count=layout.extraBuckets;if(!count)return null;let value=2166136261;for(const char of id)value=Math.imul(value^char.charCodeAt(0),16777619);const name=count===1?'extra':'extra-'+String((value>>>0)%count).padStart(2,'0');return Object.hasOwn(index.shards||{},name)?name:null;
  }
  const group=owners.has(id)?'words-'+[...owners.get(id)].sort().map(book=>book.length+'_'+book).join('_'):'extra',count=index.shardLayout.groups[group];
  if(!count)return null;let value=2166136261;for(const char of id)value=Math.imul(value^char.charCodeAt(0),16777619);
  const name=count===1?group:group+'-'+String((value>>>0)%count).padStart(2,'0');
  return Object.hasOwn(index.shards||{},name)?name:null;
 }
 for(const id of owners.keys())result.set(id,shard(id));
 return {get(id){return result.get(id)||shard(index.aliases?.[id]||id);}};
}

// A new release brings new hashes only for shards whose words changed. Of the
// books this device already has, only those shards are downloaded; unchanged
// shards keep their cached copy. These downloads are part of the install: a
// release must not replace a working offline book with an unavailable hash.
async function updateShards(html){
 const content=await caches.open(CONTENT_CACHE),cached=new Set((await content.keys()).map(cacheKeyURL));
 const held=new Set([...cached].map(url=>shardSpec(new Request(url))?.id).filter(Boolean));
 const index=pageCatalog(html),lookup=pageWordShards(index);
 if(index?.shardLayout)for(const url of cached){
  if(!shardSpec(new Request(url)))continue;
  try{const data=await(await content.match(url)).json();for(const id of Object.keys(data.words||{})){const shard=lookup.get(id);if(shard)held.add(shard);}}catch{}
 }
 const required=pageShards(html).filter(spec=>held.has(spec.id));
 const downloads=[];let next=0;
 await Promise.all(Array.from({length:Math.min(6,required.length)},async()=>{
  while(next<required.length){
   const spec=required[next++];
   if(cached.has(spec.url)&&await validShard(await content.match(spec.url),spec))continue;
   const request=new Request(spec.url,{credentials:'same-origin'});
   const {response,valid}=await download(request,response=>validShard(response,spec),'Catalog');
   if(!valid)throw new Error('Invalid catalog response: '+spec.id);
   downloads.push({spec,response});
  }
 }));
 return {required:required.map(spec=>spec.url),downloads:downloads.filter(Boolean)};
}

async function installShell(){
 const existed=(await caches.keys()).includes(CACHE);
 if(existed&&await completeCache(await caches.open(CACHE))){await self.skipWaiting();return;}
 try{
  // Fetch and validate the whole release before changing its persistent cache.
  const downloads=await Promise.all(ASSETS.map(async key=>{
   const request=new Request(new URL(key,ORIGIN),{cache:'reload',credentials:'same-origin'}),spec=shellSpec(request);
   const result=await downloadShell(request,spec);
   if(!result.valid)throw new Error('Invalid shell response: '+spec.path);
   return {spec,response:result.response};
  }));
  const page=downloads.find(item=>item.spec.path===PAGE);
  const shards=await updateShards(await page.response.clone().text());
  const cache=await caches.open(CACHE);
  await cache.delete(READY);
  for(const {spec,response} of downloads)await cache.put(spec.url,response);
  const content=await caches.open(CONTENT_CACHE);
  for(const {spec,response} of shards.downloads)await content.put(spec.url,response);
  // The marker is the commit point. Until this write, activation is forbidden.
  await cache.put(READY,new Response(JSON.stringify({version:VERSION,shards:shards.required}),{headers:{'content-type':'application/json'}}));
  await self.skipWaiting();
 }catch(error){
  // A failed update must leave a previously usable release in place.
  await caches.delete(CACHE);
  throw error;
 }
}

async function pruneUnusedSnapshots(cache){
 // Without a page-to-worker version protocol, a live window may still need
 // any committed release. Reclaim history on upgrades made with the app closed.
 try{
  if(!self.clients.matchAll)return;
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  if(windows.some(client=>{const url=new URL(client.url);return url.origin===ORIGIN&&url.pathname.startsWith(PAGE);}))return;
  for(const name of await caches.keys()){
   if(!name.startsWith(PREFIX)||name===CACHE)continue;
   // The ready URL includes the application base, so other scopes are retained.
   if(await readyData(await caches.open(name),name.slice(PREFIX.length)))await caches.delete(name);
  }
  const page=await cache.match(new URL(PAGE,ORIGIN).href),keep=new Set(pageShards(await page.text()).map(spec=>spec.url));
  const content=await caches.open(CONTENT_CACHE);
  for(const entry of await content.keys())if(shardSpec(entry)&&!keep.has(cacheKeyURL(entry)))await content.delete(entry);
 }catch{}
}

async function activateShell(){
 const cache=await caches.open(CACHE);
 if(!await completeCache(cache))throw new Error('Offline shell is incomplete');
 await self.clients.claim();
 // Keep committed releases and immutable shards: open pages can still hold an
 // older catalog index or script URL after this worker takes control. Removing
 // those snapshots here would break their next offline request.
 await pruneUnusedSnapshots(cache);
}

async function cachedShell(spec){
 const name=PREFIX+spec.version;
 if(!(await caches.keys()).includes(name))return null;
 const cache=await caches.open(name);
 if(!await readyData(cache,spec.version))return null;
 const response=await cache.match(spec.url);
 return await validShell(response,spec)?response:null;
}

async function networkFirst(request,spec){
 // Hashed files belong to an immutable release. The server may have moved on
 // and return different code even when an old query string is requested.
 if(spec.path!==PAGE)try{const cached=await cachedShell(spec);if(cached)return cached;}catch{}
 try{
  const {response,valid,appPage}=await downloadShell(request,spec);
  if(valid)return response;
  // A newer app page must wait for its complete release to install. Login and
  // other non-app HTML keep their ordinary network behavior.
  if(response.ok&&!appPage)return response;
 }catch{
 }
 try{const cached=await cachedShell(spec);if(cached)return cached;}catch{}
 return new Response('当前离线，页面尚未缓存。联网后再试。',{status:503,headers:{'content-type':'text/plain; charset=utf-8','cache-control':'no-store'}});
}

// Cache first: a hashed shard URL always names the same content.
async function cacheFirst(request,spec,updates){
 try{
  const cached=await(await caches.open(CONTENT_CACHE)).match(spec.url);
  if(await validShard(cached,spec))return cached;
 }catch{}
 try{
  const {response,valid}=await download(request,response=>validShard(response,spec),'Catalog');
  if(valid)updates.push(caches.open(CONTENT_CACHE).then(cache=>cache.put(spec.url,response.clone())));
  return response;
 }catch{
  return new Response(JSON.stringify({error:'当前离线，词库尚未缓存。联网后再试。'}),{status:503,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
 }
}

self.addEventListener('install',event=>event.waitUntil(installShell()));
self.addEventListener('activate',event=>event.waitUntil(activateShell()));
self.addEventListener('fetch',event=>{
 const shard=shardSpec(event.request),spec=shard?null:shellSpec(event.request);
 // API, authentication and other routes stay with the
 // browser/network. In particular, an API failure can never become HTML.
 if(!shard&&!spec)return;
 const updates=[],response=shard?cacheFirst(event.request,shard,updates):networkFirst(event.request,spec);
 event.respondWith(response);
 event.waitUntil(response.then(()=>Promise.allSettled(updates)));
});
