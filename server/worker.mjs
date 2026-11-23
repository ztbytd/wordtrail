import assets from '../build/assets.json';
import catalog from '../content/catalog.json';
import {api} from './api.mjs';
export default {async fetch(request,env){try{
 const url=new URL(request.url);
 if(url.pathname.startsWith('/api/'))return await api(request,env,catalog);
 if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
 const asset=assets[url.pathname];if(!asset)return new Response('Not found',{status:404});
 return new Response(request.method==='HEAD'?null:asset.body,{headers:{'content-type':asset.type,'cache-control':url.pathname==='/'||url.pathname==='/sw.js'?'no-cache':'public,max-age=3600','x-content-type-options':'nosniff','referrer-policy':'same-origin','permissions-policy':'camera=(), microphone=(), geolocation=()'}});
 }catch(error){console.error('Wordtrail request failed',error.message);return Response.json({error:'服务暂时不可用，本机记录已保留。'},{status:500,headers:{'cache-control':'no-store'}});}}};
