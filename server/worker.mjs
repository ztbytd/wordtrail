import assets from '../build/assets.json';
import catalog from '../content/catalog.json';
import {api} from './api.mjs';
const assetVersion=/\/(?:app|vendor)\.js\?v=([a-zA-Z0-9_-]+)/.exec(assets['/']?.body||'')?.[1];
export default {async fetch(request,env){try{
 const url=new URL(request.url);
 if(url.pathname.startsWith('/api/'))return await api(request,env,catalog);
 if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
 const asset=assets[url.pathname];if(!asset)return new Response('Not found',{status:404});
 const immutableVendor=['/vendor.js','/vendor.css'].includes(url.pathname)&&assetVersion&&url.searchParams.get('v')===assetVersion;
 return new Response(request.method==='HEAD'?null:asset.body,{headers:{'content-type':asset.type,'cache-control':immutableVendor?'public,max-age=31536000,immutable':'no-cache','x-content-type-options':'nosniff','referrer-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=()'}});
 }catch(error){console.error('Wordtrail request failed',error.message);return Response.json({error:'服务暂时不可用，本机记录已保留。'},{status:500,headers:{'cache-control':'no-store'}});}}};
