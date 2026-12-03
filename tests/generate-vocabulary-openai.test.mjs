import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {runOpenaiVocabulary,parseOpenaiArgs} from '../scripts/generate-vocabulary-openai.mjs';
import {main as legacyGenerate} from '../scripts/generate-vocabulary.mjs';
import {main as legacyReview} from '../scripts/review-vocabulary-batch.mjs';
import {main as legacyDraft} from '../scripts/draft-content.mjs';
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)} ]));
const item={id:'adjust',word:'adjust',pos:'v.',meaning:'调整',hint:'v. 调整',sourceRefs:[{scopeId:'test-scope',entryId:'test-row'}]};
const raw={entries:[{id:'adjust',phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:['adjusts','adjusted','adjusting'],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:['adjust the height']}}]};
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-openai-compact-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,runDir:path.join(root,'.local/run'),ledgerFile:path.join(root,'.local/cost.json'),key:'fixture-key',publishedWords:words,maxUsd:.1,maxRequests:8};}
function api(reply){return new Response(JSON.stringify({model:'gpt-6.1-sol',choices:[{finish_reason:'stop',message:{content:JSON.stringify(reply)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}}),{headers:{'content-type':'application/json'}});}
function transport({multiple=false}={}){const calls=[];const fetch=async(url,init)=>{const body=JSON.parse(init.body);calls.push(body);assert.equal(url,'https://api.openai.com/v1/chat/completions');assert.equal(body.reasoning_effort,'medium');assert.equal(body.service_tier,'default');assert.equal(body.response_format.type,'json_schema');assert.equal(body.response_format.json_schema.strict,true);assert.equal(typeof body.response_format.json_schema.schema,'object');if(body.response_format.json_schema.name==='vocabulary_batch')return api(raw);const payload=JSON.parse(body.messages[1].content);return api({rows:payload.rows.map(row=>({id:row.id,chosen:multiple?row.choices.slice(0,2).map(c=>c.id):[row.choices.find(choice=>choice.word==='adjust').id],reason:multiple?'Two ordinary readings.':''}))});};return {calls,fetch};}
test('one batch uses one generation plus one compact review and persists draft-only outputs',async t=>{
 const x=fixture(t),mock=transport();const state=await runOpenaiVocabulary([item],{...x,fetch:mock.fetch});
 assert.equal(mock.calls.length,2);assert.equal(state.accepted.length,1);assert.equal(state.rejected.length,0);assert.equal(state.accepted[0].entry.status,'draft');assert.equal(state.publicationApproved,false);assert.equal(state.accepted[0].sourceRefs[0].entryId,'test-row');
 assert(state.costEstimate.estimatedUpperBoundUsd>0);assert(state.costEstimate.estimatedUpperBoundUsd<.1);assert(!fs.readFileSync(path.join(x.runDir,'state.json'),'utf8').includes(x.key));
 const resumed=await runOpenaiVocabulary([item],{...x,fetch:()=>{throw new Error('Paid request must not repeat');},resume:true});assert.equal(resumed.accepted.length,1);
 assert.equal(fs.existsSync(path.join(x.runDir,'state.json.lock')),false);
});
test('multiple English answers are retained as rejected without automatic rewriting',async t=>{
 const x=fixture(t),mock=transport({multiple:true});const state=await runOpenaiVocabulary([item],{...x,fetch:mock.fetch});assert.equal(mock.calls.length,2);assert.equal(state.accepted.length,0);assert.equal(state.rejected.length,1);assert(state.rejected[0].issues.some(i=>i.type==='multiple-answers'));
});
test('resuming after a request cap reuses the generated response instead of buying it again',async t=>{
 const x=fixture(t),mock=transport();let state=await runOpenaiVocabulary([item],{...x,maxRequests:1,fetch:mock.fetch});assert.equal(mock.calls.length,1);assert.match(state.lastRun.stopped,/请求次数/);
 state=await runOpenaiVocabulary([item],{...x,resume:true,fetch:mock.fetch});assert.equal(mock.calls.length,2);assert.equal(state.accepted.length,1);assert.equal(mock.calls.filter(body=>body.response_format.json_schema.name==='vocabulary_batch').length,1);
 // A different state cannot reset the shared ledger request counter.
 state=await runOpenaiVocabulary([item],{...x,maxRequests:1,runDir:path.join(x.root,'.local/another-run'),fetch:mock.fetch});assert.equal(mock.calls.length,2);assert.match(state.lastRun.stopped,/请求次数/);
});
test('no transport request is admitted on missing bank, tiny dollar cap or reserved IDs',async t=>{
 const x=fixture(t),network=()=>{throw new Error('Should not call the API');};
 let state=await runOpenaiVocabulary([item],{...x,publishedWords:{},fetch:network});assert.equal(state.requestsDispatched,0);assert.match(state.lastRun.stopped,/候选不足/);
 state=await runOpenaiVocabulary([item],{...x,runDir:path.join(x.root,'.local/tiny'),ledgerFile:path.join(x.root,'.local/tiny-cost.json'),maxUsd:.000001,fetch:network});assert.equal(state.costEstimate.usage.requests,0);
 await assert.rejects(runOpenaiVocabulary([item],{...x,reservedIds:['adjust'],fetch:network}),/已有词条/);
});
test('malformed or incomplete provider data stops without format retries or leaked credentials',async t=>{
 const x=fixture(t);let calls=0;const state=await runOpenaiVocabulary([item],{...x,fetch:async()=>{calls++;return new Response(JSON.stringify({model:'gpt-6.1-sol',usage:{prompt_tokens:5,completion_tokens:5,total_tokens:10},choices:[{finish_reason:'length',message:{content:'{"entries":['}}]}));}});assert.equal(calls,1);assert.match(state.lastRun.stopped,/未完整结束/);assert.equal(state.accepted.length,0);
});
test('input/protocol and currency bindings cannot silently change on resume',async t=>{
 const x=fixture(t),mock=transport();await runOpenaiVocabulary([item],{...x,fetch:mock.fetch});
 await assert.rejects(runOpenaiVocabulary([{...item,hint:'another sense'}],{...x,resume:true,fetch:mock.fetch}),/输入/);
 await assert.rejects(runOpenaiVocabulary([item],{...x,resume:true,ledgerFile:path.join(x.root,'.local/changed-cost.json'),fetch:mock.fetch}),/ledger|账本/i);
 await assert.rejects(runOpenaiVocabulary([item],{...x,resume:true,maxUsd:1,fetch:mock.fetch}),/cap|budget|上限/i);
 await assert.rejects(runOpenaiVocabulary([item],{...x,resume:true,batchSize:1,fetch:mock.fetch}),/批次大小/);
});
test('CLI requires explicit input and defaults to small batches with at most five workers',()=>{
 assert.throws(()=>parseOpenaiArgs([]),/input/);const x=parseOpenaiArgs(['--input','x.json']);assert.equal(x.limit,20);assert.equal(x.maxRequests,8);assert.equal(x.maxUsd,.1);assert.equal(x.batchSize,5);assert.equal(x.concurrency,5);assert.equal(x.mode,'generate');assert.throws(()=>parseOpenaiArgs(['--input','x','--unknown']),/未知/);
});

test('CLI concurrency ten requires full with no cost cap and never raises the five-word batch size',()=>{
 assert.equal(parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap']).concurrency,5);
 assert.equal(parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--concurrency','10']).concurrency,10);
 for(const flags of [[],['--full'],['--no-cost-cap']])assert.throws(()=>parseOpenaiArgs(['--input','fixture.json',...flags,'--concurrency','10']),/concurrency/);
 assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--concurrency','11']),/concurrency/);
 assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--concurrency','10','--batch-size','6']),/batchSize/);
});
test('repair proposals preserve the original hash and leave source drafts outside the run directory untouched',async t=>{
 const x=fixture(t),mock=transport();const existingEntry={id:'adjust',word:'adjust',status:'draft',version:1,phonetic:raw.entries[0].phonetic,senses:[{id:'adjust',...raw.entries[0].sense}]};
 const original=JSON.stringify(existingEntry);const state=await runOpenaiVocabulary([{...item,existingEntry,repairIssues:['Resolve distractor labels.']}],{...x,mode:'repair',reservedIds:['adjust'],fetch:mock.fetch});
 assert.equal(state.accepted.length,1,JSON.stringify({lastRun:state.lastRun,rejected:state.rejected,errors:Object.values(state.records).map(r=>r.error)}));assert.equal(mock.calls.length,2);assert.equal(state.records['1'].originalHashes[0].entryId,'adjust');assert.equal(JSON.stringify(existingEntry),original);assert(JSON.parse(mock.calls[0].messages[1].content).repairs);
 await assert.rejects(runOpenaiVocabulary([{...item,existingEntry:{...existingEntry,status:'published'}}],{...x,mode:'repair',fetch:mock.fetch}),/未发布/);
});
test('five workers can overlap requests while preserving unique records and exact request caps',async t=>{
 const x=fixture(t),ids=['adjust','alter','amend','adapt','align'],nouns=['seat','strap','temperature','schedule','screen'];let active=0,peak=0,calls=0;
 const fetch=async(url,init)=>{active++;peak=Math.max(peak,active);calls++;try{await new Promise(resolve=>setTimeout(resolve,12));const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content);if(payload.words){const id=payload.words[0].id,index=ids.indexOf(id),e=structuredClone(raw);e.entries[0].id=id;e.entries[0].forms=[id+'s',id+'ed',id+'ing'];e.entries[0].sense.meaning='调整'+['座位','背带','温度','进度','位置'][index];e.entries[0].sense.contexts=e.entries[0].sense.contexts.map((c,i)=>({...c,cloze:c.cloze.replace(/seat|straps|temperature/g,nouns[index]+(i===1?'s':''))}));return api(e);}return api({rows:payload.rows.map(row=>({id:row.id,chosen:[row.choices.find(c=>ids.includes(c.word)).id],reason:''}))});}finally{active--;}};
 const state=await runOpenaiVocabulary(ids.map(id=>({...item,id,word:id})),{...x,batchSize:1,concurrency:5,maxRequests:10,maxTokens:200000,maxUsd:2,fetch});
 assert.equal(peak,5);assert.equal(calls,10);assert.equal(state.accepted.length,5);assert.equal(new Set(state.accepted.map(r=>r.entry.id)).size,5);assert.equal(state.costEstimate.usage.requests,10);assert.equal(state.costEstimate.reservedUpperBoundUsd,0);
});
test('resume reconstructs missing exports and validates saved batch identities without paid requests',async t=>{
 const x=fixture(t),mock=transport();await runOpenaiVocabulary([item],{...x,fetch:mock.fetch});fs.unlinkSync(path.join(x.runDir,'accepted.json'));
 await runOpenaiVocabulary([item],{...x,resume:true,fetch:()=>{throw new Error('No repeated payment');}});assert.equal(JSON.parse(fs.readFileSync(path.join(x.runDir,'accepted.json'))).length,1);
 const file=path.join(x.runDir,'state.json'),s=JSON.parse(fs.readFileSync(file));s.records['1'].ids=['changed'];fs.writeFileSync(file,JSON.stringify(s));const state=await runOpenaiVocabulary([item],{...x,resume:true,fetch:()=>{throw new Error('No repeated payment');}});assert.match(state.lastRun.stopped,/身份不一致/);
});
test('the active OpenAI configuration refuses all old multi-round paid entrypoints',async()=>{
 const env={WORDTRAIL_AI_PROVIDER:'openai'},fetch=()=>{throw new Error('Legacy network must not be reached');};
 await assert.rejects(legacyGenerate([],env,{fetch}),/旧逐词/);await assert.rejects(legacyReview([],env,{fetch}),/旧逐词/);assert.equal(await legacyDraft([],env,{fetch,print:()=>{}}),1);
});
test('a worker awakened after another batch fails cannot dispatch a new paid request',async t=>{
 const x=fixture(t);let calls=0;const fetch=async()=>{calls++;if(calls===2)await new Promise(resolve=>setTimeout(resolve,35));return api({entries:[]});};
 const state=await runOpenaiVocabulary(['adjust','alter','amend'].map(id=>({...item,id,word:id})),{...x,batchSize:1,concurrency:3,fetch});
 assert(calls<=2);assert.match(state.lastRun.stopped,/返回条目数/);assert.equal(state.accepted.length,0);assert.equal(state.costEstimate.usage.requests,calls);
});
