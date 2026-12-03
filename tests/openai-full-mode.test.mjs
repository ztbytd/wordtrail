import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {approveUsdBudgetCap} from '../scripts/openai-vocabulary-budget.mjs';

// Every transport below is a local function returning an in-memory Response.
// This file never reads a real environment/key, ledger, run, or draft batch.
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{
 id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)
}]));
const items=['adjust','accelerate','alter','amend','adapt','align'].map((word,index)=>({id:word,word,pos:'v.',meaning:index===1?'加速':'调整',hint:'v. '+(index===1?'加速':'调整'),sourceRefs:[{scopeId:'fixture',entryId:'row-'+index}]}));
const examples={
 adjust:[['Please ____ this seat to the correct height before departure.','请在出发前将这个座位调到合适的高度。'],['You can ____ these straps until they fit comfortably around your shoulders.','你可以调节这些带子，直到它们舒服地贴合双肩。'],['We must ____ the temperature to twenty degrees for this experiment.','我们必须为这次实验将温度调到二十度。']],
 accelerate:[["Press this pedal to ____, increasing the car's speed.",'踩下这个踏板，让汽车加速。'],['The train began to ____ and soon reached a higher speed.','火车开始加速，很快达到了更高的速度。'],['The runner needed to ____ to reach the finish line sooner.','那名跑步者需要加速，才能更早到达终点。']]
};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-openai-full-mock-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-openai-full-mock-'));fs.rmSync(root,{recursive:true,force:true});});
 return {root,runDir:path.join(root,'.local/run'),ledgerFile:path.join(root,'.local/cost.json'),key:'local-fixture-value',publishedWords:words,full:true,unlimited:true,limit:100,batchSize:1,concurrency:1,maxRequests:100,maxTokens:1000000,timeoutMs:3000};
}
function rawEntry(item){
 const contexts=(examples[item.id]||examples.adjust).map(([cloze,translation])=>({cloze,translation}));
 return {id:item.id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:'v.',meaning:item.meaning,contexts,distractors:['protect','borrow','attend'],collocations:[]}};
}
function replyContent(content,{finish='stop',usage={prompt_tokens:100,completion_tokens:100,total_tokens:200}}={}){
 return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:finish,message:{content}}],usage});
}
const reply=(value,options)=>replyContent(JSON.stringify(value),options);
function good(body,options){
 const payload=JSON.parse(body.messages[1].content);
 if(payload.words)return reply({entries:payload.words.map(value=>rawEntry(items.find(item=>item.id===value.id)))},options);
 return reply({rows:payload.rows.map(row=>({id:row.id,chosen:[row.choices.find(choice=>items.some(item=>item.word===choice.word)).id],reason:''}))},options);
}
function transport(produce=good){
 const calls=[];return {calls,fetch:async(url,init)=>{assert.equal(url,'https://api.openai.com/v1/chat/completions');const body=JSON.parse(init.body);calls.push(body);return produce(body,calls.length);}};
}

test('full mode archives a bad protocol batch, continues later batches and never rebills it on resume',{timeout:10000},async t=>{
 const x=fixture(t),mock=transport((body,ordinal)=>ordinal===1?reply({entries:[]}):good(body));
 const state=await runOpenaiVocabulary(items.slice(0,2),{...x,fetch:mock.fetch});
 assert.equal(mock.calls.length,3);assert.equal(state.lastRun.stopped,null);assert.equal(state.records['1'].status,'failed');
 assert.deepEqual(state.records['1'].generateResponse,{entries:[]});assert.equal(state.records['1'].generateRawResponse.content,'{"entries":[]}');
 assert.deepEqual(state.accepted.map(row=>row.entry.id),['accelerate']);assert.equal(state.records['2'].status,'complete');
 const resumed=await runOpenaiVocabulary(items.slice(0,2),{...x,resume:true,fetch:()=>assert.fail('no repeat HTTP after completed/failed full batches')});
 assert.equal(resumed.costEstimate.usage.requests,3);assert.equal(resumed.accepted.length,1);assert.equal(resumed.records['1'].status,'failed');
 assert.equal(read(path.join(x.runDir,'accepted.json'))[0].status,'draft');assert.equal(fs.existsSync(path.join(x.runDir,'state.json.lock')),false);
});

test('an incomplete blind review rejects that batch without stopping later full-mode production',{timeout:10000},async t=>{
 const x=fixture(t),mock=transport((body,ordinal)=>ordinal===2?reply({rows:[]}):good(body));
 const state=await runOpenaiVocabulary(items.slice(0,2),{...x,fetch:mock.fetch});
 assert.equal(mock.calls.length,4);assert.equal(state.lastRun.stopped,null);assert.equal(state.records['1'].status,'failed');
 assert.equal(state.records['1'].reviewRawResponse.content,'{"rows":[]}');assert.deepEqual(state.records['1'].reviewResponse,{rows:[]});
 assert.equal(state.records['1'].preparedReview.manifest.rows.length,3);assert.deepEqual(state.accepted.map(row=>row.entry.id),['accelerate']);
 assert.equal(state.humanReviewed,false);assert.equal(state.publicationApproved,false);
});

test('unfinished and invalid model JSON are archived byte-for-byte before the next batch proceeds',{timeout:10000},async t=>{
 for(const finish of ['length','stop']){
  const x=fixture(t),content='{"entries":[ incomplete model output',mock=transport((body,ordinal)=>ordinal===1?replyContent(content,{finish}):good(body));
  const state=await runOpenaiVocabulary(items.slice(0,2),{...x,fetch:mock.fetch});
  assert.equal(mock.calls.length,3);assert.equal(state.lastRun.stopped,null);assert.equal(state.records['1'].status,'failed');
  const persisted=read(path.join(x.runDir,'state.json')),raw=persisted.records['1'].generateRawResponse;
  assert.equal(raw.content,content);assert.equal(raw.finishReason,finish);assert.equal(raw.model,OPENAI_VOCABULARY_PRICING.model);assert.equal(raw.usage.total_tokens,200);
  assert.equal(persisted.records['1'].generateResponse,undefined);assert.equal(persisted.accepted[0].entry.id,'accelerate');
 }
});

for(const status of [401,402,429])test('HTTP '+status+' stops new full-mode requests and keeps already accepted drafts',{timeout:10000},async t=>{
 const x=fixture(t),mock=transport((body,ordinal)=>ordinal===3?Response.json({error:{code:status===401?'invalid_api_key':'insufficient_quota',message:'provider text must not be copied '+x.key}},{status}):good(body));
 const state=await runOpenaiVocabulary(items.slice(0,3),{...x,fetch:mock.fetch});
 assert.equal(mock.calls.length,3);assert.match(state.lastRun.stopped,new RegExp(String(status)));assert.equal(state.records['3'],undefined);
 assert.deepEqual(state.accepted.map(row=>row.entry.id),['adjust']);assert.equal(state.records['2'].status,'failed');
 assert.equal(state.costEstimate.usage.requests,3);assert(state.costEstimate.estimatedUpperBoundUsd>0);assert.equal(state.costEstimate.reservedUpperBoundUsd,0);
 const saved=fs.readFileSync(path.join(x.runDir,'state.json'),'utf8');assert(!saved.includes(x.key));assert(!saved.includes('provider text must not be copied'));
 assert.equal(read(path.join(x.runDir,'accepted.json'))[0].id,'adjust');
});

test('five in-flight workers settle after quota failure without admitting later batches',{timeout:10000},async t=>{
 const x=fixture(t),started=Promise.withResolvers(),fatalObserved=Promise.withResolvers(),pending=[],calls=[];let acknowledged=false,afterFatal=0;
 const fetch=(url,init)=>{
  if(acknowledged)afterFatal++;const body=JSON.parse(init.body),gate=Promise.withResolvers();calls.push(body);pending.push({body,...gate});if(pending.length===5)started.resolve();return gate.promise;
 };
 const run=runOpenaiVocabulary(items,{...x,concurrency:5,fetch,log:event=>{if(event.event==='model_request'&&event.status===402){acknowledged=true;fatalObserved.resolve();}}});
 const deadline=setTimeout(()=>{started.reject(new Error('five workers never overlapped'));fatalObserved.reject(new Error('fatal not observed'));for(const item of pending)item.resolve(Response.json({error:{code:'fixture_timeout'}},{status:402}));},3000);
 // Register rejection handlers before either deadline can fire.
 started.promise.catch(()=>{});fatalObserved.promise.catch(()=>{});run.catch(()=>{});
 try{
  await started.promise;pending[0].resolve(Response.json({error:{code:'insufficient_quota'}},{status:402}));await fatalObserved.promise;
  for(const item of pending.slice(1))item.resolve(good(item.body));
  const state=await run;assert.equal(calls.length,5);assert.equal(afterFatal,0);assert.equal(state.costEstimate.usage.requests,5);
  assert.equal(state.costEstimate.reservedUpperBoundUsd,0);assert.match(state.lastRun.stopped,/402/);assert.equal(state.records['6'],undefined);
  assert.equal(state.accepted.length,0);assert.equal(fs.existsSync(x.ledgerFile+'.lock'),false);
 }finally{clearTimeout(deadline);for(const item of pending)item.resolve(Response.json({error:{code:'fixture_cleanup'}},{status:402}));await run.catch(()=>{});}
});

test('three transport failures stop a full run without automatic HTTP retries',{timeout:10000},async t=>{
 const x=fixture(t);let calls=0;const state=await runOpenaiVocabulary(items.slice(0,4),{...x,fetch:async()=>{calls++;throw new Error('fixture transport disconnected');}});
 assert.equal(calls,3);assert.equal(state.consecutiveTransportFailures,3);assert.match(state.lastRun.stopped,/transport failed/);
 assert.equal(state.records['4'],undefined);assert.equal(state.accepted.length,0);assert.equal(state.costEstimate.usage.requests,3);
 assert(state.costEstimate.usage.unknownTokens>0);assert.equal(state.costEstimate.reservedUpperBoundUsd,0);
});

test('approved unlimited continuation preserves historical charges and can exceed the former cap without resetting it',{timeout:10000},async t=>{
 const x=fixture(t),usage={prompt_tokens:2000,completion_tokens:2800,total_tokens:4800},mock=transport(body=>good(body,{usage}));
 const first=await runOpenaiVocabulary([items[0]],{...x,full:false,unlimited:false,maxUsd:.1,fetch:mock.fetch});
 assert.equal(first.accepted.length,1);assert.equal(first.costEstimate.estimatedUpperBoundUsd,.066);assert.equal(mock.calls.length,2);
 const historical=read(x.ledgerFile),approval=approveUsdBudgetCap({ledgerFile:x.ledgerFile,approveCapFrom:.1,approveCapTo:'unlimited',approvalNote:'Local test fixture: explicit approval to remove the cap.',now:12345});
 assert.equal(approval.estimatedUpperBoundUsd,.066);assert.equal(approval.usage.requests,2);
 const resumed=await runOpenaiVocabulary([items[0]],{...x,resume:true,reconcileApprovedCap:true,fetch:()=>assert.fail('resume must reuse completed review')});
 assert.equal(resumed.costEstimate.unlimited,true);assert.equal(resumed.costEstimate.maxUsd,null);assert.equal(resumed.costEstimate.estimatedUpperBoundUsd,.066);
 const second=await runOpenaiVocabulary([items[1]],{...x,runDir:path.join(x.root,'.local/second-run'),fetch:mock.fetch});
 assert.equal(mock.calls.length,4);assert.equal(second.accepted.length,1);assert.equal(second.costEstimate.estimatedUpperBoundUsd,.132);assert(second.costEstimate.estimatedUpperBoundUsd>.1);
 const ledger=read(x.ledgerFile);assert.equal(ledger.usage.requests,historical.usage.requests+2);assert.equal(ledger.usage.promptTokens,8000);assert.equal(ledger.usage.completionTokens,11200);
 assert.equal(ledger.estimatedUpperBoundMicros,historical.estimatedUpperBoundMicros+66000);assert.equal(ledger.budgetBinding.unlimited,true);assert.equal(ledger.budgetBinding.capMicros,null);
 assert.equal(ledger.approvalHistory.length,1);assert.equal(ledger.approvalHistory[0].previousLedgerSha256,approval.approval.previousLedgerSha256);assert.deepEqual(ledger.pending,{});
 await assert.rejects(runOpenaiVocabulary([items[1]],{...x,resume:true,runDir:path.join(x.root,'.local/second-run'),ledgerFile:path.join(x.root,'.local/reset-ledger.json'),fetch:()=>assert.fail('ledger replacement cannot dispatch')}),/binding changed/);
 assert.equal(fs.existsSync(path.join(x.root,'.local/reset-ledger.json')),false);
});
