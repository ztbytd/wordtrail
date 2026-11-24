import test from 'node:test';
import assert from 'node:assert/strict';
import {requestJSON,RequestError,readLastSession,rememberSession,normalizeBasePath} from '../client/network.mjs';

test('native API requests use the configured prefix once and preserve query strings',async()=>{
 const sent=[],fetcher=async url=>{sent.push(url);return Response.json({ok:true});};
 for(const path of ['/api/session','/api/state?cursor=next','/wordtrail/api/session','https://example.test/api/session','/apiary'])await requestJSON(fetcher,path,{basePath:'/wordtrail/'});
 assert.deepEqual(sent,['/wordtrail/api/session','/wordtrail/api/state?cursor=next','/wordtrail/api/session','https://example.test/api/session','/apiary']);
 assert.equal(normalizeBasePath('/'), '');assert.equal(normalizeBasePath('/study/wordtrail/'),'/study/wordtrail');assert.equal(normalizeBasePath('/wordtrail/../'),'');
});

test('browser configuration applies automatically while explicit Sites mode keeps root API paths',async()=>{
 const previous=globalThis.window,sent=[];
 try{
  globalThis.window={WORDTRAIL_CONFIG:{basePath:'/wordtrail'}};
  const fetcher=async url=>{sent.push(url);return Response.json({ok:true});};
  await requestJSON(fetcher,'/api/session');await requestJSON(fetcher,'/api/session',{basePath:''});
  assert.deepEqual(sent,['/wordtrail/api/session','/api/session']);
 }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});

test('account requests carry the expected account and validate the response account',async()=>{
 let sent;
 const result=await requestJSON(async(url,options)=>{sent={url,options};return Response.json({userId:'alice',accepted:['a']});},'/api/sync',{method:'POST',body:{events:[]},expectedUserId:'alice'});
 assert.equal(sent.options.headers['x-wordtrail-user'],'alice');assert.equal(sent.options.credentials,'same-origin');assert.deepEqual(result.accepted,['a']);
 await assert.rejects(()=>requestJSON(async()=>Response.json({userId:'bob',events:[]}),'/api/state',{expectedUserId:'alice'}),e=>e.code==='SESSION_CHANGED');
});
test('account responses without a verified owner cannot be merged',async()=>{
 await assert.rejects(()=>requestJSON(async()=>Response.json({events:[]}),'/api/state',{expectedUserId:'alice'}),e=>e.code==='SESSION_CHANGED');
});
test('a hanging fetch times out even when its implementation ignores abort',async()=>{
 let signal;
 await assert.rejects(()=>requestJSON(async(url,options)=>{signal=options.signal;return new Promise(()=>{});},'/api/session',{timeoutMs:15}),e=>e.code==='TIMEOUT');
 assert.equal(signal.aborted,true);
});
test('hanging upload and JSON download release the request for retry',async()=>{
 const pending=()=>new Promise(()=>{});
 await assert.rejects(()=>requestJSON(pending,'/api/sync',{method:'POST',body:{events:[]},timeoutMs:15}),e=>e.code==='TIMEOUT');
 await assert.rejects(()=>requestJSON(async()=>({ok:true,status:200,json:pending}),'/api/state',{timeoutMs:15}),e=>e.code==='TIMEOUT');
 assert.equal((await requestJSON(async()=>Response.json({ok:true}),'/api/session')).ok,true);
});
test('expired sessions and backend identity conflicts retain their error code',async()=>{
 for(const status of [401,409,428])await assert.rejects(()=>requestJSON(async()=>Response.json({error:'changed',code:'SESSION_CHANGED'},{status}),'/api/state'),e=>e instanceof RequestError&&e.code==='SESSION_CHANGED'&&e.status===status);
});
test('offline startup can read the last namespace without treating it as verified',()=>{
 const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
 rememberSession(storage,{signedIn:true,userId:'alice'});assert.deepEqual(readLastSession(storage),{signedIn:true,userId:'alice',verified:false});
 rememberSession(storage,{signedIn:false,userId:null});assert.equal(readLastSession(storage).signedIn,false);
 values.set('wordtrail:last-session','broken');assert.equal(readLastSession(storage).signedIn,false);
});
