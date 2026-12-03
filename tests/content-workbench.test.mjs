import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once} from 'node:events';
import {createWorkbench,entryHash,MAX_JSON_BYTES} from '../scripts/content-workbench.mjs';
const fetchDeadline=(url,options={})=>fetch(url,{...options,signal:options.signal??AbortSignal.timeout(5000)});

function entry(id='adjust'){
 return {id,word:id,status:'draft',version:1,senses:[{id,meaning:'调整；调节',contexts:[
  {cloze:'We must ____ the seat before departure.',translation:'出发前，我们必须调节座椅。'},
  {cloze:'Please ____ this setting to match the room.',translation:'请调节这个设置，以适合房间。'}],distractors:['discard','invite','borrow']}]};
}
async function fixture(t,{maxBytes}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-workbench-'));fs.mkdirSync(path.join(root,'content/drafts'),{recursive:true});
 fs.writeFileSync(path.join(root,'content/books.json'),JSON.stringify({version:1,notice:'test',books:[]}));
 fs.writeFileSync(path.join(root,'content/drafts/batch.json'),JSON.stringify([entry()]));
 const bench=createWorkbench({root,maxBytes,now:()=> '2026-12-03T10:00:00.000Z'});bench.server.listen(0,'127.0.0.1');await once(bench.server,'listening');
 const origin='http://127.0.0.1:'+bench.server.address().port;
 t.after(async()=>{bench.server.closeAllConnections();await new Promise(resolve=>bench.server.close(resolve));fs.rmSync(root,{recursive:true,force:true});});
 const get=async file=>{const response=await fetchDeadline(origin+'/api/draft?file='+encodeURIComponent(file),{signal:AbortSignal.timeout(5000)});return {response,value:await response.json()};};
 const post=async(route,body,headers={})=>{const response=await fetchDeadline(origin+route,{method:'POST',signal:AbortSignal.timeout(5000),headers:{origin,'content-type':'application/json','x-wordtrail-csrf':bench.token,...headers},body:JSON.stringify(body)});return {response,value:await response.json()};};
 const approve=async(file='batch.json',id='adjust')=>{const {value}=await get(file),item=value.items.find(item=>item.entryId===id);return post('/api/review',{file,entryId:id,contentHash:item.contentHash,reviewer:'张编辑',notes:'已逐句检查原形、译文与干扰项。',decision:'approve',humanConfirmed:true});};
 return {...bench,root,origin,get,post,approve};
}

test('real HTTP browsing, preview, human approval and hash-bound invalidation never publish automatically',{timeout:10000},async t=>{
 const x=await fixture(t);assert.equal(x.server.address().address,'127.0.0.1');
 const home=await fetchDeadline(x.origin+'/');assert.equal(home.status,200);assert.match(home.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.match(await home.text(),/我已人工核对/);
 const list=await(await fetchDeadline(x.origin+'/api/drafts')).json();assert.equal(list[0].count,1);
 const original=(await x.get('batch.json')).value;assert.equal(original.items[0].approved,false);assert.match(original.items[0].preview[0].filled,/must adjust the seat/);assert.deepEqual(original.items[0].validation.errors,[]);
 assert.throws(()=>x.store.publish({files:['batch.json']}),/缺少当前内容的人工审核/);
 const noHuman=await x.post('/api/review',{file:'batch.json',entryId:'adjust',contentHash:original.items[0].contentHash,reviewer:'张编辑',decision:'approve'});assert.equal(noHuman.response.status,400);
 assert.equal((await x.approve()).response.status,200);assert.equal((await x.get('batch.json')).value.items[0].approved,true);
 assert.deepEqual(fs.readdirSync(path.join(x.root,'content/words')),[]);
 const reviewFiles=fs.readdirSync(path.join(x.root,'content/reviews')).filter(name=>name.endsWith('.json')),proof=JSON.parse(fs.readFileSync(path.join(x.root,'content/reviews',reviewFiles[0])));
 assert.equal(proof.entryId,'adjust');assert.equal(proof.contentHash,entryHash(entry()));assert.equal(proof.reviewer,'张编辑');assert.equal(proof.reviewedAt,'2026-12-03T10:00:00.000Z');assert.equal(proof.kind,'human');
 const changed=structuredClone(original.entries);changed[0].senses[0].meaning='调整；适应';
 const saved=await x.post('/api/save',{file:'batch.json',entries:changed,expectedHash:original.fileHash});assert.equal(saved.response.status,200);assert.equal(saved.value.items[0].approved,false);
 assert.throws(()=>x.store.publish({files:['batch.json']}),/缺少当前内容的人工审核/);
 const stale=await x.post('/api/review',{file:'batch.json',entryId:'adjust',contentHash:original.items[0].contentHash,reviewer:'张编辑',decision:'approve',humanConfirmed:true});assert.equal(stale.response.status,409);
 assert.equal((await x.approve()).response.status,200);const result=x.store.publish({files:['batch.json']});assert.equal(result.count,1);
 const published=JSON.parse(fs.readFileSync(path.join(x.root,result.file)));assert.equal(published[0].status,'published');assert.deepEqual(published[0].senses[0].contexts,changed[0].senses[0].contexts);
 assert.throws(()=>x.store.publish({files:['batch.json']}),/不能覆盖/);assert.equal(fs.readdirSync(path.join(x.root,'content/words')).length,1);
});

test('HTTP mutations reject foreign Origin, missing CSRF, bad Host, traversal and oversized JSON',{timeout:10000},async t=>{
 const x=await fixture(t,{maxBytes:600});
 assert.equal((await x.post('/api/validate',{file:'batch.json'},{origin:'https://other.test'})).response.status,403);
 assert.equal((await x.post('/api/validate',{file:'batch.json'},{'x-wordtrail-csrf':''})).response.status,403);
 assert.equal((await x.post('/api/validate',{file:'batch.json'},{'x-wordtrail-csrf':'é'.repeat(64)})).response.status,403);
 const missingOrigin=await fetchDeadline(x.origin+'/api/validate',{method:'POST',headers:{'content-type':'application/json','x-wordtrail-csrf':x.token},body:'{"file":"batch.json"}'});assert.equal(missingOrigin.status,403);
 const host=await new Promise((resolve,reject)=>{const request=http.get(x.origin+'/api/drafts',{headers:{host:'attacker.test'}},response=>{response.resume();response.on('end',()=>resolve(response.statusCode));});request.on('error',reject);});assert.equal(host,403);
 for(const name of ['../books.json','/books.json','sub/../../books.json','..\\books.json'])assert.equal((await x.get(name)).response.status,400);
 assert.equal((await x.post('/api/save',{file:'batch.json',entries:['x'.repeat(1000)]})).response.status,413);
 assert.equal((await x.post('/api/publish',{files:['batch.json']})).response.status,404);
 assert.equal((await x.get('batch.json')).value.entries[0].id,'adjust');
});

test('validation cannot create human evidence, returning a word revokes approval, and stale saves are refused',{timeout:10000},async t=>{
 const x=await fixture(t),original=(await x.get('batch.json')).value;
 const checked=await x.post('/api/validate',{file:'batch.json'});assert.equal(checked.response.status,200);assert.equal(checked.value.items[0].approved,false);assert.deepEqual(fs.readdirSync(path.join(x.root,'content/reviews')),[]);
 await x.approve();const returned=await x.post('/api/review',{file:'batch.json',entryId:'adjust',contentHash:original.items[0].contentHash,reviewer:'另一位编辑',notes:'请重写第二条例句。',decision:'return'});assert.equal(returned.response.status,200);assert.equal((await x.get('batch.json')).value.items[0].approved,false);
 const changed=structuredClone(original.entries);changed[0].senses[0].contexts[0].cloze='Adjust it first, then ____ the seat again.';
 assert.equal((await x.post('/api/save',{file:'batch.json',entries:changed,expectedHash:original.fileHash})).response.status,200);
 const after=(await x.get('batch.json')).value;assert(after.items[0].validation.errors.some(error=>error.includes('出现答案')));
 assert.equal((await x.approve()).response.status,422);
 assert.equal((await x.post('/api/save',{file:'batch.json',entries:original.entries,expectedHash:original.fileHash})).response.status,409);
});

test('a reviewed batch must pass whole-catalog checks before one atomic publication',{timeout:10000},async t=>{
 const x=await fixture(t);fs.writeFileSync(path.join(x.root,'content/drafts/other.json'),JSON.stringify([entry('alter')]));
 assert.equal((await x.approve()).response.status,200);assert.equal((await x.approve('other.json','alter')).response.status,200);
 assert.throws(()=>x.store.publish({files:['batch.json','other.json']}),/整体词库校验未通过/);assert.deepEqual(fs.readdirSync(path.join(x.root,'content/words')),[]);assert(!fs.existsSync(path.join(x.root,'content/reviews/.publish.lock')));
});

test('missing Chinese choice labels block approval and publishing; dependencies in the same batch resolve by sense ID',{timeout:10000},async t=>{
 const x=await fixture(t),first=(await x.get('batch.json')).value,adjust=entry();adjust.senses[0].distractors=['helper','invite','borrow'];
 await x.post('/api/save',{file:'batch.json',entries:[adjust],expectedHash:first.fileHash});
 assert.equal((await x.approve()).response.status,422);assert.throws(()=>x.store.publish({files:['batch.json']}),/缺少当前内容的人工审核/);
 const helper={...entry('helper'),word:'support helper',senses:[{id:'helper',meaning:'助手',contexts:[{cloze:'We asked a ____ to carry the heavy box.',translation:'我们请一位助手搬那个重箱子。'},{cloze:'The young ____ waited quietly beside the door.',translation:'那位年轻的助手安静地在门边等候。'}],distractors:['discard','invite','borrow']}]};
 const latest=(await x.get('batch.json')).value;const saved=await x.post('/api/save',{file:'batch.json',entries:[adjust,helper],expectedHash:latest.fileHash});assert.equal(saved.response.status,200);assert.deepEqual(saved.value.items[0].validation.errors,[]);
 assert.equal((await x.approve()).response.status,200);assert.equal((await x.approve('batch.json','helper')).response.status,200);assert.equal(x.store.publish({files:['batch.json']}).count,2);
});

test('a different sense with the same Chinese answer cannot become a second correct choice',{timeout:10000},async t=>{
 const x=await fixture(t),original=(await x.get('batch.json')).value,adjust=entry(),other=entry('alter');other.senses[0].contexts=[{cloze:'They decided to ____ the plan after lunch.',translation:'他们决定在午饭后调整计划。'},{cloze:'We can ____ the design before work begins.',translation:'我们可以在开工前调整设计。'}];adjust.senses[0].distractors=['alter','invite','borrow'];
 await x.post('/api/save',{file:'batch.json',entries:[adjust,other],expectedHash:original.fileHash});
 const inspected=(await x.get('batch.json')).value;assert(inspected.items[0].validation.errors.some(error=>error.includes('释义重复')||error.includes('释义与答案相同')));assert.equal((await x.approve()).response.status,422);
});

test('file size limits and symbolic draft paths cannot escape the workbench directories',{timeout:10000},async t=>{
 const x=await fixture(t);fs.writeFileSync(path.join(x.root,'content/drafts/huge.json'),' '.repeat(MAX_JSON_BYTES+1));assert.equal((await x.get('huge.json')).response.status,413);
 const source=path.join(x.root,'outside.json'),linked=path.join(x.root,'content/drafts/link.json');fs.writeFileSync(source,'[]');
 try{fs.symlinkSync(source,linked);}catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){t.diagnostic('File symlinks are unavailable in this Windows session');return;}throw error;}
 assert.equal((await x.get('link.json')).response.status,400);assert.equal((await(await fetchDeadline(x.origin+'/api/drafts')).json()).some(file=>file.file==='link.json'),false);
});
