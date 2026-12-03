import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withUsdBudget,assertUsdBudgetContinuation} from '../scripts/openai-vocabulary-budget.mjs';
import {runOpenaiVocabulary,withOpenaiVocabularySession,parseOpenaiArgs,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {createQualityAdapter} from '../scripts/vocabulary-quality-protocol.mjs';

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-request-bytes-'));
 t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-request-bytes-'));fs.rmSync(root,{recursive:true,force:true});});
 return {root,ledgerFile:path.join(root,'.local/cost.json'),runDir:path.join(root,'.local/run'),key:'mock-only',full:true,unlimited:true,maxRequests:8,maxTokens:1000000,limit:1,batchSize:1,concurrency:1,publishedWords:words};
}
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const item={id:'adjust',word:'adjust',pos:'v.',meaning:'调整'};
const raw={entries:[{id:'adjust',phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:[],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:[]}}]};
function mock(){const calls=[];return {calls,fetch:async(url,init)=>{const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content);calls.push({body,encoded:init.body});const answer=payload.words?raw:{rows:payload.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.word==='adjust'),defect:'none',reason:''}))};return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});}};}
function largeAdapter(){const base=createQualityAdapter();return {...base,hash:'fixture-large-unmodified-content-protocol',compactGenerationMessages(items,settings){const messages=base.compactGenerationMessages(items,settings).map(row=>({...row})),payload=JSON.parse(messages[1].content);payload.fullMetadata='汉'.repeat(21000);messages[1].content=JSON.stringify(payload);return messages;}};}
const budget=x=>({...OPENAI_VOCABULARY_PRICING,ledgerFile:x.ledgerFile,unlimited:true});
const encoded=content=>JSON.stringify({model:OPENAI_VOCABULARY_PRICING.model,messages:[{role:'user',content}],max_completion_tokens:100});

test('explicit byte configuration is bounded and restricted to full plus unlimited before any ledger or state writes',{timeout:10000},async t=>{
 for(const patch of [{full:false,requestBytesLimit:128000},{unlimited:false,maxUsd:1,requestBytesLimit:128000},{requestBytesLimit:0},{requestBytesLimit:128001},{requestBytesLimit:1.5},{requestBytesLimit:'128000'},{requestBytesLimit:Infinity},{requestBytesLimit:null}]){
  const x=fixture(t),options={...x,...patch};await assert.rejects(runOpenaiVocabulary([item],{...options,fetch:()=>assert.fail('No network')}),/requestBytesLimit/);
  await assert.rejects(withUsdBudget({...budget(x),full:true,...patch},()=>assert.fail('No invalid callback')),/requestBytesLimit/);
  assert.equal(fs.existsSync(x.ledgerFile),false);assert.equal(fs.existsSync(path.join(x.runDir,'state.json')),false);
 }
});

test('UTF-8 byte limits have exact boundaries and default remains 60000 even in full unlimited mode',{timeout:10000},async t=>{
 const x=fixture(t),emptyBytes=Buffer.byteLength(encoded(''),'utf8');
 await withUsdBudget({...budget(x),full:true},guard=>{assert.equal(guard.snapshot().requestBytesLimit,60000);assert.doesNotThrow(()=>guard.estimateRequest(encoded('a'.repeat(60000-emptyBytes))));assert.throws(()=>guard.estimateRequest(encoded('a'.repeat(60001-emptyBytes))),/60000 UTF-8/);assert.throws(()=>guard.estimateRequest(encoded('汉'.repeat(21000))),/60000 UTF-8/);});
 await withUsdBudget({...budget(x),full:true,requestBytesLimit:128000},guard=>{assert.doesNotThrow(()=>guard.estimateRequest(encoded('a'.repeat(128000-emptyBytes))));assert.throws(()=>guard.estimateRequest(encoded('a'.repeat(128001-emptyBytes))),/128000 UTF-8/);});
 assert.equal(read(x.ledgerFile).usage.requests,0);assert.equal(Object.hasOwn(read(x.ledgerFile).budgetBinding,'requestBytesLimit'),false);
});

test('large UTF-8 requests retain byte-derived reservations and full unknown charges without resetting ledger terms',{timeout:10000},async t=>{
 const x=fixture(t),body=encoded('汉'.repeat(21000)),requestBytes=Buffer.byteLength(body,'utf8'),input=requestBytes+1024+32,output=100,expectedMicros=Math.ceil(input*2.5+output*10);let release,calls=0;
 await withUsdBudget({...budget(x),full:true,requestBytesLimit:128000},async guard=>{
  const estimate=guard.estimateRequest(body);assert.equal(estimate.inputUpperBound,input);assert.equal(estimate.outputUpperBound,output);assert(requestBytes>body.length);
  const promise=guard.wrapFetch(async()=>{calls++;return new Promise(resolve=>{release=()=>resolve(Response.json({model:OPENAI_VOCABULARY_PRICING.model}));});})('https://fixture.invalid',{body});
  assert.equal(calls,1);assert.equal(guard.snapshot().reservedUpperBoundUsd,expectedMicros/1000000);const pending=Object.values(read(x.ledgerFile).pending);assert.equal(pending[0].inputUpperBound,input);assert.equal(pending[0].reservedMicros,expectedMicros);release();await promise;
  assert.equal(guard.snapshot().estimatedUpperBoundUsd,expectedMicros/1000000);assert.equal(guard.snapshot().usage.unknownTokens,input+output);
 });
 const prior=read(x.ledgerFile),binding=structuredClone(prior.budgetBinding);await withUsdBudget({...budget(x),full:true},guard=>{assert.equal(guard.snapshot().estimatedUpperBoundUsd,expectedMicros/1000000);assert.deepEqual(guard.snapshot().budgetBinding,binding);});
 assert.equal(read(x.ledgerFile).usage.requests,1);assert.deepEqual(read(x.ledgerFile).pending,{});
});

test('core passes the explicit byte limit without changing the content fingerprint or ledger binding',{timeout:10000},async t=>{
 const x=fixture(t),protocolAdapter=largeAdapter(),network=mock(),defaultState=await runOpenaiVocabulary([item],{...x,protocolAdapter,fetch:network.fetch});
 assert.equal(network.calls.length,0);assert.match(defaultState.lastRun.stopped,/60000 UTF-8/);assert.equal(defaultState.records[1].phase,undefined);
 const state=await runOpenaiVocabulary([item],{...x,runDir:path.join(x.root,'.local/explicit'),requestBytesLimit:128000,protocolAdapter,fetch:network.fetch});
 assert.equal(state.accepted.length,1);assert.equal(network.calls.length,2);assert(Buffer.byteLength(network.calls[0].encoded,'utf8')>60000);assert(Buffer.byteLength(network.calls[0].encoded,'utf8')<=128000);assert.equal(state.fingerprint,defaultState.fingerprint);assert.deepEqual(state.costBudget,defaultState.costBudget);assert.equal(state.costEstimate.usage.requests,2);assert.equal(state.costEstimate.requestBytesLimit,128000);
});

test('shared session rejects child byte-limit mismatch before state creation and admits the matching large body',{timeout:10000},async t=>{
 const x=fixture(t);await withUsdBudget(budget(x),()=>{});const common={...x,requestBytesLimit:128000},protocolAdapter=largeAdapter(),network=mock();
 await withOpenaiVocabularySession(common,async sharedSession=>{
  assert.equal(sharedSession.snapshot().requestBytesLimit,128000);
  for(const limit of [undefined,60000,127999]){const options={...common,runDir:path.join(x.root,'.local/mismatch-'+limit),sharedSession,protocolAdapter,fetch:network.fetch};if(limit===undefined)delete options.requestBytesLimit;else options.requestBytesLimit=limit;await assert.rejects(runOpenaiVocabulary([item],options),/request byte limit changed/);assert.equal(fs.existsSync(path.join(options.runDir,'state.json')),false);}
  const state=await runOpenaiVocabulary([item],{...common,sharedSession,protocolAdapter,fetch:network.fetch});assert.equal(state.accepted.length,1);assert.equal(network.calls.length,2);
 });
 await withUsdBudget({...budget(x),full:true,requestBytesLimit:128000},guard=>{assert.throws(()=>assertUsdBudgetContinuation(guard,{...budget(x),full:true}),/request byte limit changed/);assertUsdBudgetContinuation(guard,{...budget(x),full:true,requestBytesLimit:128000});});
});

test('changing only byte admission reuses saved generation and preserves old fingerprints, charges and phase provenance',{timeout:10000},async t=>{
 const x=fixture(t),protocolAdapter=createQualityAdapter(),network=mock(),old=await runOpenaiVocabulary([item],{...x,maxRequests:1,protocolAdapter,fetch:network.fetch});assert.equal(network.calls.length,1);assert(old.records[1].generateResponse);const generatedAt=old.records[1].phaseTransports.generate.dispatchedAt;
 const next=await runOpenaiVocabulary([item],{...x,resume:true,requestBytesLimit:128000,protocolAdapter,fetch:network.fetch});assert.equal(network.calls.length,2);assert.equal(network.calls.filter(call=>JSON.parse(call.body.messages[1].content).words).length,1);assert.equal(next.accepted.length,1);assert.equal(next.fingerprint,old.fingerprint);assert.deepEqual(next.costBudget,old.costBudget);assert.equal(next.records[1].phaseTransports.generate.dispatchedAt,generatedAt);assert.equal(next.costEstimate.usage.requests,2);
});

test('CLI byte flag is explicit and requires both full and no-cost-cap',()=>{
 const args=parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--request-bytes-limit','128000']);assert.equal(args.requestBytesLimit,128000);
 assert.equal(Object.hasOwn(parseOpenaiArgs(['--input','fixture.json']),'requestBytesLimit'),false);
 for(const extra of [[],['--full'],['--no-cost-cap']])assert.throws(()=>parseOpenaiArgs(['--input','fixture.json',...extra,'--request-bytes-limit','128000']),/requestBytesLimit/);
 assert.throws(()=>parseOpenaiArgs(['--input','fixture.json','--full','--no-cost-cap','--request-bytes-limit','128001']),/requestBytesLimit/);
});
