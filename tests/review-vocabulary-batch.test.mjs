import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {runBatchReview,parseReviewBatchArgs,REVIEW_MODEL,REVIEW_PROTOCOL_HASH} from '../scripts/review-vocabulary-batch.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const draft=(id='accelerate')=>({id,word:id,status:'draft',version:1,senses:[{id,meaning:'加快',contexts:[{cloze:'They hope to ____ the pace of the whole plan this month.',translation:'他们希望加快整项计划的进度。'},{cloze:'We can ____ the work before the deadline arrives.',translation:'我们可以在截止日期前加快工作。'}],distractors:['measure','print','borrow']}]});
function fixture(t,entries=[draft()]){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-batch-review-')),inputFile=path.join(root,'content/drafts/batch.json'),stateFile=path.join(root,'.local/review/state.json');
 fs.mkdirSync(path.dirname(inputFile),{recursive:true});fs.writeFileSync(inputFile,JSON.stringify(entries));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,inputFile,stateFile,requestConfig:{key:'private-test-key',url:'https://model.test/chat',retries:0},maxRequests:60,maxTokens:250000};
}
function transport({invalid=false,counterexample=false,status=200}={}){
 const calls=[];
 const fetch=async(url,options)=>{
  const body=JSON.parse(options.body);calls.push(body);assert.equal(body.model,REVIEW_MODEL);assert.equal(body.reasoning_effort,'none');
  if(status!==200)return Response.json({error:{message:'Bearer private-test-key account detail'}},{status});
  const blind=body.messages[0].content.startsWith('BLIND_CONTEXT_REVIEW');
  if(blind)assert.equal(/\p{Script=Han}/u.test(JSON.stringify(body.messages)),false);
  const value=blind?{matrix:invalid?[]:JSON.parse(body.messages[1].content).contexts.flatMap(context=>context.options.map(option=>{
   const plausible=['accelerate','alter'].includes(option.word)||counterexample&&option.word==='measure';
   return {context:context.id,option:option.id,filled:context.cloze.replace('____',option.word),plausible,reason:plausible?'This sentence has a natural ordinary reading.':'The collocation has an unnatural meaning in common usage.'};
  }))}:{issues:[]};
  return Response.json({model:REVIEW_MODEL,choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:5,total_tokens:8}});
 };
 return {fetch,calls};
}

test('existing draft review stores modern metadata and blind evidence, exact hash and actual usage without changing source',{timeout:10000},async t=>{
 const x=fixture(t),before=fs.readFileSync(x.inputFile,'utf8'),mock=transport({counterexample:true});
 const state=await runBatchReview(JSON.parse(before),{...x,fetch:mock.fetch,requestConfig:{...x.requestConfig,model:'ignored-other-model'}}),record=state.records.accelerate;
 assert.equal(mock.calls.length,2);assert.equal(record.status,'issues');assert(record.issues.every(issue=>issue.type==='distractor'));
 assert.deepEqual(record.evidence.map(item=>item.phase),['metadata-review','blind-context']);assert.equal(record.entryHash,entryHash(draft()));assert.equal(record.reviewProtocolHash,REVIEW_PROTOCOL_HASH);assert.equal(state.reviewProtocolHash,REVIEW_PROTOCOL_HASH);
 assert.deepEqual(record.usage,{requests:2,promptTokens:6,completionTokens:10,totalTokens:16,unknownRequests:0});assert.equal(record.humanReviewed,false);assert.equal(state.humanReviewed,false);assert.equal(fs.readFileSync(x.inputFile,'utf8'),before);
 assert.equal(fs.existsSync(path.join(x.root,'content/reviews')),false);assert.equal(fs.existsSync(path.join(x.root,'content/books.json')),false);assert.equal(fs.existsSync(x.stateFile+'.lock'),false);
});

test('resume reuses only matching entry and review protocol hashes, retaining superseded evidence',{timeout:10000},async t=>{
 const x=fixture(t),first=transport();await runBatchReview([draft()],{...x,fetch:first.fetch});
 const skipped=transport();await runBatchReview([draft()],{...x,resume:true,fetch:skipped.fetch});assert.equal(skipped.calls.length,0);
 const changed=draft();changed.senses[0].meaning='加速';const second=transport(),state=await runBatchReview([changed],{...x,resume:true,fetch:second.fetch});assert.equal(second.calls.length,2);assert.equal(state.records.accelerate.history[0].entryHash,entryHash(draft()));
 state.records.accelerate.reviewProtocolHash='old-protocol';fs.writeFileSync(x.stateFile,JSON.stringify(state));const third=transport(),updated=await runBatchReview([changed],{...x,resume:true,fetch:third.fetch});assert.equal(third.calls.length,2);assert.equal(updated.records.accelerate.history.at(-1).reviewProtocolHash,'old-protocol');
});

test('malformed model evidence is retained and retried only on request; input/status and CLI bounds are enforced',{timeout:10000},async t=>{
 const x=fixture(t),bad=transport({invalid:true});let state=await runBatchReview([draft()],{...x,fetch:bad.fetch});assert.equal(bad.calls.length,3);assert.equal(state.records.accelerate.status,'invalid-review');assert.equal(state.records.accelerate.invalidReviews.length,2);assert.equal(state.records.accelerate.responses.length,3);
 const good=transport();await runBatchReview([draft()],{...x,resume:true,fetch:good.fetch});assert.equal(good.calls.length,0);state=await runBatchReview([draft()],{...x,resume:true,retryFailed:true,fetch:good.fetch});assert.equal(state.records.accelerate.status,'passed');assert.equal(good.calls.length,2);
 await assert.rejects(runBatchReview([{...draft(),status:'published'}],{...x,fetch:()=>assert.fail('must not call')}),/只接受 draft/);
 for(const args of [['--concurrency','13'],['--ids','a,a'],['--ids','a','--limit','1'],['--max-cost-cny','1']])assert.throws(()=>parseReviewBatchArgs(['--input','batch.json','--state','.local/test.json',...args]));
 assert.equal(parseReviewBatchArgs(['--input','batch.json','--state','.local/test.json']).concurrency,3);await assert.rejects(runBatchReview([draft()],{...x,stateFile:path.join(x.root,'content/reviews/fake.json')}),/\.local/);
});

test('request and token budgets stop new calls, and 401/402 stop the batch with redacted provider detail',{timeout:10000},async t=>{
 for(const status of [401,402]){
  const x=fixture(t),mock=transport({status}),state=await runBatchReview([draft(),draft('alter')],{...x,concurrency:1,fetch:mock.fetch});
  assert.equal(mock.calls.length,1);assert.equal(state.records.accelerate.status,'error');assert.equal(state.records.accelerate.error.status,status);assert(state.lastRun.stopped.includes(String(status)));assert.equal(state.lastRun.counts.pending,1);
  const saved=fs.readFileSync(x.stateFile,'utf8');assert(!saved.includes('private-test-key'));assert(!saved.includes('account detail'));
 }
 const x=fixture(t),mock=transport();let state=await runBatchReview([draft(),draft('alter')],{...x,concurrency:3,maxRequests:1,fetch:mock.fetch});assert.equal(mock.calls.length,1);assert(state.lastRun.stopped);assert.equal(state.usage.requests,1);
 const y=fixture(t),none=transport();state=await runBatchReview([draft()],{...y,maxTokens:1,fetch:none.fetch});assert.equal(none.calls.length,0);assert.equal(state.lastRun.counts.pending,1);
});

test('existing state locks fail closed even for dead PIDs, and competing runs cannot remove the active lock',{timeout:10000},async t=>{
 const x=fixture(t);fs.mkdirSync(path.dirname(x.stateFile),{recursive:true});fs.writeFileSync(x.stateFile+'.lock',JSON.stringify({pid:2147483647}));
 await assert.rejects(runBatchReview([draft()],{...x,fetch:()=>assert.fail('must not call')}),/锁已存在/);assert(fs.existsSync(x.stateFile+'.lock'));fs.unlinkSync(x.stateFile+'.lock');
 const mock=transport();let release,entered;
 const waiting=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});let first=true;
 const running=runBatchReview([draft()],{...x,fetch:async(...args)=>{if(first){first=false;entered();await gate;}return mock.fetch(...args);}});
 await waiting;await assert.rejects(runBatchReview([draft()],{...x,fetch:()=>assert.fail('competitor must not call')}),/锁已存在/);assert(fs.existsSync(x.stateFile+'.lock'));release();await running;assert.equal(fs.existsSync(x.stateFile+'.lock'),false);
});

test('the batch shares the optional CNY ledger and finishes all per-entry accounting before releasing it',{timeout:10000},async t=>{
 const x=fixture(t),mock=transport(),costLedger=path.join(x.root,'.local/cost/ledger.json');
 const state=await runBatchReview([draft()],{...x,fetch:mock.fetch,costLedger,maxCostCny:1});assert.equal(mock.calls.length,2);assert.equal(state.cost.reservedUpperBoundCny,0);assert(state.cost.estimatedUpperBoundCny>0);assert.equal(fs.existsSync(costLedger+'.lock'),false);
 assert.equal(state.records.accelerate.usage.requests,2);assert.equal(state.records.accelerate.usage.unknownRequests,0);assert(state.records.accelerate.requests.every(event=>event.event==='model_request'));assert.equal(state.costBinding.approvedCapCny,1);
 const before=fs.readFileSync(x.stateFile,'utf8'),mustNotCall=()=>assert.fail('no request may bypass the bound ledger');
 await assert.rejects(runBatchReview([draft()],{...x,resume:true,fetch:mustNotCall}),/已绑定/);
 const replacement=path.join(x.root,'.local/cost/new-ledger.json');await assert.rejects(runBatchReview([draft()],{...x,resume:true,fetch:mustNotCall,costLedger:replacement,maxCostCny:1}),/更换/);assert.equal(fs.existsSync(replacement),false);
 await assert.rejects(runBatchReview([draft()],{...x,resume:true,fetch:mustNotCall,costLedger,maxCostCny:2}),/不能提高/);assert.equal(fs.readFileSync(x.stateFile,'utf8'),before);
 await runBatchReview([draft()],{...x,resume:true,fetch:mustNotCall,costLedger,maxCostCny:1});
 fs.unlinkSync(costLedger);await assert.rejects(runBatchReview([draft()],{...x,resume:true,fetch:mustNotCall,costLedger,maxCostCny:1}),/不存在|缺失/);assert.equal(fs.existsSync(costLedger),false);
});
