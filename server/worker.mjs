import assets from '../build/assets.json';
import {api} from './api.mjs';
import {mergeCatalog} from '../shared/catalog.mjs';
const assetVersion=/\/(?:app|vendor)\.js\?v=([a-zA-Z0-9_-]+)/.exec(assets['/']?.body||'')?.[1];
// T11: the worker no longer bundles content/catalog.json. /api uses the full
// catalog rebuilt once from the index and shards that assets.json already holds.
let catalog=null;
function fullCatalog(){
 if(catalog)return catalog;
 const index=JSON.parse(assets['/catalog/index.json'].body);
 return catalog=mergeCatalog(index,Object.values(index.shards).map(shard=>JSON.parse(assets['/'+shard.path].body)));
}
// Shard file names carry their content hash, so a shard URL never changes content.
const hashedShard=path=>/^\/catalog\/[A-Za-z0-9_-]+\.[a-f0-9]{16}\.json$/.test(path);
export default {async fetch(request,env){try{
 const url=new URL(request.url);
 if(url.pathname.startsWith('/api/'))return await api(request,env,fullCatalog());
 if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
 const asset=assets[url.pathname];if(!asset)return new Response('Not found',{status:404});
 const immutable=hashedShard(url.pathname)||(['/vendor.js','/vendor.css'].includes(url.pathname)&&assetVersion&&url.searchParams.get('v')===assetVersion);
 return new Response(request.method==='HEAD'?null:asset.body,{headers:{'content-type':asset.type,'cache-control':immutable?'public,max-age=31536000,immutable':'no-cache','x-content-type-options':'nosniff','referrer-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=()'}});
 }catch(error){console.error('Wordtrail request failed',error.message);return Response.json({error:'服务暂时不可用，本机记录已保留。'},{status:500,headers:{'cache-control':'no-store'}});}}};
