import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withUsdBudget,canonicalUsdLedger,validateUsdBudgetBinding} from '../scripts/openai-vocabulary-budget.mjs';

function fixture(t){const directory=fs.mkdtempSync(path.join(os.tmpdir(),'wt-usd-budget-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));return {ledgerFile:path.join(directory,'usd.json'),maxUsd:1,model:'fixture-model',inputUsdPerMillion:0.125,outputUsdPerMillion:0.5,allowedReportedModels:['fixture-model-snapshot']};}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const body=extra=>JSON.stringify({model:'fixture-model',messages:[{role:'user',content:'A fixture, not a paid request.'}],max_completion_tokens:100,...extra});
const response=(usage={prompt_tokens:100,completion_tokens:20,total_tokens:120},model='fixture-model',status=200)=>Response.json({model,usage,choices:[{message:{content:'{}'}}]},{status});
const send=(guard,fetch=async()=>response(),options)=>guard.wrapFetch(fetch,options)('https://fixture.invalid',{body:body()});
const reservation=(requestBody=body())=>Math.ceil((Buffer.byteLength(requestBody,'utf8')+1024+32)*0.125+100*0.5);

test('USD mode requires explicit positive prices/cap and performs no work for invalid configuration',async t=>{
 const config=fixture(t);
 for(const patch of [{maxUsd:0},{maxUsd:'1e3'},{maxUsd:'0.0000001'},{inputUsdPerMillion:undefined},{outputUsdPerMillion:-1},{model:''},{allowedReportedModels:['*',null]}])await assert.rejects(withUsdBudget({...config,...patch},()=>assert.fail('invalid config callback')));
 assert.equal(fs.existsSync(config.ledgerFile),false);
});

test('separate runs accumulate microUSD with per-request upward rounding and no cache discount',async t=>{
 const config=fixture(t);
 for(let i=1;i<=2;i++)await withUsdBudget(config,async guard=>{
  const result=await send(guard,async()=>response({prompt_tokens:100,completion_tokens:20,total_tokens:120,prompt_tokens_details:{cached_tokens:100}}));
  assert.equal((await result.json()).model,'fixture-model');
  assert.equal(guard.snapshot().estimatedUpperBoundUsd,i*23/1000000);
  assert.equal(guard.snapshot().kind,'estimated-upper-bound-not-actual-bill');
 });
 const ledger=read(config.ledgerFile);assert.equal(ledger.estimatedUpperBoundMicros,46);assert.equal(ledger.usage.requests,2);assert.equal(ledger.budgetBinding.pricing.cacheDiscountApplied,false);
 await withUsdBudget(config,guard=>send(guard,async()=>response({prompt_tokens:1,completion_tokens:0,total_tokens:1})));
 assert.equal(read(config.ledgerFile).estimatedUpperBoundMicros,47);
});

test('existing ledgers reject model, price, allowlist and cap changes before dispatch',async t=>{
 const config=fixture(t);await withUsdBudget(config,()=>{});
 for(const patch of [{model:'other'},{inputUsdPerMillion:0.1},{outputUsdPerMillion:0.6},{allowedReportedModels:[]},{maxUsd:2}])await assert.rejects(withUsdBudget({...config,...patch},()=>assert.fail('must reject binding')));
 await withUsdBudget({...config,maxUsd:0.5},guard=>assert.equal(guard.snapshot().maxUsd,0.5));
 await assert.rejects(withUsdBudget(config,()=>{}),/Cannot raise/);
 assert.equal(read(config.ledgerFile).budgetBinding.capMicros,500000);
});

test('saved run bindings reject replacement/missing ledgers and raised caps',async t=>{
 const config=fixture(t);let boundState;
 await withUsdBudget(config,guard=>{boundState=guard.snapshot();});
 assert.equal(boundState.budgetBinding.ledgerFile,canonicalUsdLedger(config.ledgerFile));
 assert.equal(boundState.budgetBinding.ledgerPath,canonicalUsdLedger(config.ledgerFile));assert.equal(boundState.budgetBinding.maxUsd,1);assert.deepEqual(boundState.budgetBinding.rates,{inputUsdPerMillion:0.125,outputUsdPerMillion:0.5});
 assert.throws(()=>validateUsdBudgetBinding(boundState,{...config,ledgerFile:path.join(path.dirname(config.ledgerFile),'new.json')}),/binding changed/);
 assert.throws(()=>validateUsdBudgetBinding(boundState,{...config,maxUsd:2}),/raise/);
 await withUsdBudget({...config,boundState},()=>{});
 await withUsdBudget({...config,boundState:{costBudget:boundState.budgetBinding}},()=>{});
 await withUsdBudget({...config,boundState:boundState.budgetBinding},()=>{});
 fs.unlinkSync(config.ledgerFile);
 await assert.rejects(withUsdBudget({...config,boundState},()=>assert.fail('must not recreate')),/missing/);
 assert.equal(fs.existsSync(config.ledgerFile),false);
});

test('parallel reservations cannot spend the same remaining cap',async t=>{
 const config=fixture(t);let release,calls=0;
 await withUsdBudget({...config,maxUsd:reservation()/1000000},async guard=>{
  const wrapped=guard.wrapFetch(async()=>{calls++;return new Promise(resolve=>{release=()=>resolve(response());});});
  const first=wrapped('https://fixture.invalid',{body:body()});
  assert.equal(guard.snapshot().remainingUpperBoundUsd,0);
  await assert.rejects(wrapped('https://fixture.invalid',{body:body()}),/cannot reserve/);assert.equal(calls,1);
  release();await first;
  await assert.rejects(wrapped('https://fixture.invalid',{body:body()}),/cannot reserve/);assert.equal(calls,1);
 });
 assert.equal(read(config.ledgerFile).estimatedUpperBoundMicros,23);
});

test('missing, partial or invalid usage and transport failures keep complete reservations',async t=>{
 const config=fixture(t),reserved=reservation();
 await withUsdBudget(config,async guard=>{
  for(const usage of [undefined,{total_tokens:1},{prompt_tokens:1,completion_tokens:-1},{prompt_tokens:2,completion_tokens:3,total_tokens:1}]){
   await send(guard,async()=>Response.json({model:'fixture-model',usage}));
  }
  await assert.rejects(send(guard,async()=>{throw new Error('DO-NOT-LOG-transport-detail');}),error=>error.code==='OPENAI_TRANSPORT_ERROR'&&!error.message.includes('DO-NOT-LOG'));
 });
 const ledger=read(config.ledgerFile);assert.equal(ledger.estimatedUpperBoundMicros,5*reserved);assert.equal(ledger.usage.requests,5);assert.equal(ledger.usage.unknownTokens,5*(Buffer.byteLength(body(),'utf8')+1024+32+100));assert.deepEqual(ledger.pending,{});
});

test('crash reservations are charged once on recovery instead of restoring budget',async t=>{
 const config=fixture(t);await withUsdBudget(config,()=>{});const ledger=read(config.ledgerFile);
 ledger.pending.interrupted={inputUpperBound:1000,outputUpperBound:100,reservedMicros:175};ledger.usage.requests=1;fs.writeFileSync(config.ledgerFile,JSON.stringify(ledger));
 for(let run=0;run<2;run++)await withUsdBudget(config,guard=>{assert.equal(guard.snapshot().estimatedUpperBoundUsd,0.000175);assert.equal(guard.snapshot().reservedUpperBoundUsd,0);});
 assert.equal(read(config.ledgerFile).usage.unknownTokens,1100);
});

test('existing locks including dead PIDs fail closed without deleting or replacing them',async t=>{
 const config=fixture(t),lock=config.ledgerFile+'.lock',original=JSON.stringify({pid:2147483647,at:1});fs.writeFileSync(lock,original);
 const outcomes=await Promise.allSettled([1,2].map(()=>withUsdBudget(config,()=>assert.fail('must not acquire stale lock'))));
 assert(outcomes.every(x=>x.status==='rejected'&&/locked/.test(x.reason.message)));assert.equal(fs.readFileSync(lock,'utf8'),original);
});

test('locks remain held until admitted requests settle after an early caller error',async t=>{
 const config=fixture(t);let release,entered;const started=new Promise(resolve=>{entered=resolve;});
 const running=withUsdBudget(config,guard=>{send(guard,async()=>{entered();return new Promise(resolve=>{release=()=>resolve(response());});}).catch(()=>{});throw new Error('caller failed');});running.catch(()=>{});
 await started;await assert.rejects(withUsdBudget(config,()=>{}),/locked/);release();await assert.rejects(running,/caller failed/);
 assert.equal(fs.existsSync(config.ledgerFile+'.lock'),false);assert.equal(read(config.ledgerFile).estimatedUpperBoundMicros,23);
});

test('only an explicit snapshot allowlist accepts returned model suffixes',async t=>{
 const config=fixture(t);await withUsdBudget(config,async guard=>{
  await send(guard,async()=>response(undefined,'fixture-model-snapshot'));
  await assert.rejects(send(guard,async()=>response(undefined,'fixture-model-unapproved')),error=>error.code==='OPENAI_MODEL_MISMATCH');
  await assert.rejects(send(guard,()=>assert.fail('stopped wrapper cannot dispatch')),/Unexpected reported model/);
 });
 assert.equal(read(config.ledgerFile).estimatedUpperBoundMicros,23+reservation());
});

test('400, 401, 402 and 429 stop subsequent calls, retain unknown costs, and redact provider text',async t=>{
 for(const status of [400,401,402,429]){
  const config=fixture(t);let calls=0,logged;
  await withUsdBudget(config,async guard=>{
   const wrapped=guard.wrapFetch(async()=>{calls++;return Response.json({error:{message:'DO-NOT-LOG-key',code:'insufficient_quota'}},{status});},{onRequest:event=>{logged=event;}});
   await assert.rejects(wrapped('https://fixture.invalid/DO-NOT-LOG-key',{headers:{Authorization:'Bearer DO-NOT-LOG-key'},body:body()}),error=>error.fatal&&error.code==='OPENAI_HTTP_'+status&&!error.message.includes('DO-NOT-LOG'));
   await assert.rejects(wrapped('https://fixture.invalid',{body:body()}));
   assert.equal(calls,1);assert.equal(logged.status,status);assert.equal(JSON.stringify(logged).includes('DO-NOT-LOG'),false);
  });
  assert.equal(read(config.ledgerFile).estimatedUpperBoundMicros,reservation());
 }
});

test('requests cannot opt into streaming, nondefault tiers, cache retention, or large contexts',async t=>{
 const config=fixture(t);let calls=0;
 await withUsdBudget(config,async guard=>{
  const wrapped=guard.wrapFetch(async()=>{calls++;return response();});
  for(const patch of [{model:'other'},{stream:true},{service_tier:'priority'},{service_tier:'auto'},{service_tier:null},{prompt_cache_retention:'24h'},{cache_retention:'in_memory'},{max_tokens:100},{max_completion_tokens:0},{messages:[{role:'user',content:'中'.repeat(21000)}]}])await assert.rejects(wrapped('https://fixture.invalid',{body:body(patch)}));
  assert.equal(calls,0);assert.equal(guard.snapshot().usage.requests,0);
  await wrapped('https://fixture.invalid',{body:body({service_tier:'default'})});assert.equal(calls,1);
 });
});

test('usage beyond reservation is recorded and permanently stops the current guard',async t=>{
 const config=fixture(t);await withUsdBudget(config,async guard=>{
  await assert.rejects(send(guard,async()=>response({prompt_tokens:100000,completion_tokens:200000,total_tokens:300000})),error=>error.code==='OPENAI_USAGE_EXCEEDED');
  assert.equal(guard.snapshot().estimatedUpperBoundUsd,0.1125);
  await assert.rejects(send(guard,()=>assert.fail('must stop')),/exceeded/);
 });
 assert.equal(read(config.ledgerFile).usage.requests,1);
});

test('wrappers cannot dispatch after their budget scope closes',async t=>{
 const config=fixture(t);let wrapped;
 await withUsdBudget(config,guard=>{wrapped=guard.wrapFetch(()=>assert.fail('closed scope'));});
 await assert.rejects(wrapped('https://fixture.invalid',{body:body()}),/closed/);
 assert.equal(read(config.ledgerFile).usage.requests,0);
});

test('a preexisting CNY ledger is rejected byte-for-byte without migration',async t=>{
 const config=fixture(t),original=JSON.stringify({schema:1,kind:'estimated-upper-bound-not-actual-bill',capMicros:100000000,pricing:{currency:'CNY',model:'deepseek-flash'},estimatedUpperBoundMicros:12345});
 fs.writeFileSync(config.ledgerFile,original);
 await assert.rejects(withUsdBudget(config,()=>assert.fail('must not migrate old ledger')),/binding does not match/);
 assert.equal(fs.readFileSync(config.ledgerFile,'utf8'),original);assert.equal(fs.existsSync(config.ledgerFile+'.lock'),false);
});

test('a failed accounting callback cannot undo an already settled charge',async t=>{
 const config=fixture(t);
 await withUsdBudget(config,async guard=>{
  await assert.rejects(send(guard,async()=>response(),{onRequest:()=>{throw new Error('fixture persistence error');}}),/fixture persistence/);
  assert.equal(guard.snapshot().estimatedUpperBoundUsd,0.000023);
 });
 const ledger=read(config.ledgerFile);assert.equal(ledger.usage.requests,1);assert.equal(ledger.estimatedUpperBoundMicros,23);assert.deepEqual(ledger.pending,{});
});

test('estimateRequest is pure and waitForCapacity does not reserve or dispatch',async t=>{
 const config=fixture(t);
 await withUsdBudget(config,async guard=>{
  const before=fs.readFileSync(config.ledgerFile,'utf8');
  const estimate=guard.estimateRequest(body());
  assert.deepEqual(estimate,{inputUpperBound:Buffer.byteLength(body(),'utf8')+1024+32,outputUpperBound:100,reservedUpperBoundUsd:reservation()/1000000});
  assert.deepEqual(await guard.waitForCapacity(body()),estimate);
  assert.equal(fs.readFileSync(config.ledgerFile,'utf8'),before);assert.equal(guard.snapshot().usage.requests,0);assert.equal(guard.snapshot().reservedUpperBoundUsd,0);
  assert.throws(()=>guard.estimateRequest(body({service_tier:'priority'})),/default service_tier/);
 });
});

test('capacity waits for in-flight settlement then admits one fresh request without an HTTP retry',async t=>{
 const config=fixture(t);let release,calls=0;
 await withUsdBudget({...config,maxUsd:(reservation()+23)/1000000},async guard=>{
  const wrapped=guard.wrapFetch(async()=>{calls++;if(calls===1)return new Promise(resolve=>{release=()=>resolve(response());});return response();});
  const first=wrapped('https://fixture.invalid',{body:body()});let ready=false;
  const waiting=guard.waitForCapacity(body()).then(value=>{ready=true;return value;});
  await Promise.resolve();assert.equal(ready,false);assert.equal(calls,1);assert.equal(guard.snapshot().usage.requests,1);
  release();await first;await waiting;assert.equal(ready,true);assert.equal(calls,1);assert.equal(guard.snapshot().reservedUpperBoundUsd,0);
  await wrapped('https://fixture.invalid',{body:body()});assert.equal(calls,2);assert.equal(guard.snapshot().estimatedUpperBoundUsd,0.000046);
  await assert.rejects(guard.waitForCapacity(body()),error=>error.budget&&error.code==='USD_BUDGET_EXHAUSTED');assert.equal(calls,2);
 });
});

test('capacity waiting stops when a lost-usage request consumes the remaining cap',async t=>{
 const config=fixture(t);let release,calls=0;
 await withUsdBudget({...config,maxUsd:reservation()/1000000},async guard=>{
  const wrapped=guard.wrapFetch(async()=>{calls++;return new Promise(resolve=>{release=()=>resolve(Response.json({model:'fixture-model'}));});});
  const first=wrapped('https://fixture.invalid',{body:body()}),waiting=guard.waitForCapacity(body());waiting.catch(()=>{});
  release();await first;
  await assert.rejects(waiting,error=>error.code==='USD_BUDGET_EXHAUSTED');assert.equal(calls,1);assert.equal(guard.snapshot().remainingUpperBoundUsd,0);
 });
});

test('capacity waiters wake and stop on fatal HTTP without sending another request',async t=>{
 const config=fixture(t);let release,calls=0;
 await withUsdBudget({...config,maxUsd:(reservation()+23)/1000000},async guard=>{
  const wrapped=guard.wrapFetch(async()=>{calls++;return new Promise(resolve=>{release=()=>resolve(Response.json({error:{code:'insufficient_quota'}},{status:429}));});});
  const first=wrapped('https://fixture.invalid',{body:body()}),waiting=guard.waitForCapacity(body());first.catch(()=>{});waiting.catch(()=>{});
  release();await assert.rejects(first,error=>error.code==='OPENAI_HTTP_429');await assert.rejects(waiting,error=>error.code==='OPENAI_HTTP_429');assert.equal(calls,1);
 });
});

test('same-path ledger rollbacks are rejected without rewriting bytes, after conservative crash recovery',async t=>{
 const config=fixture(t);await withUsdBudget(config,()=>{});const oldBytes=fs.readFileSync(config.ledgerFile,'utf8');let snapshot;
 await withUsdBudget(config,async guard=>{await send(guard);snapshot=guard.snapshot();});
 assert.equal(snapshot.estimatedUpperBoundUsd,0.000023);
 fs.writeFileSync(config.ledgerFile,oldBytes);
 for(const boundState of [snapshot,{costBudget:snapshot.budgetBinding,costEstimate:snapshot}]){
  await assert.rejects(withUsdBudget({...config,boundState},()=>assert.fail('old ledger must not enter callback')),/behind the saved run estimate/);
  assert.equal(fs.readFileSync(config.ledgerFile,'utf8'),oldBytes);
 }
 // The recovered worst-case charge legitimately satisfies the newer estimate.
 const interrupted=JSON.parse(oldBytes);interrupted.pending.lost={inputUpperBound:1000,outputUpperBound:100,reservedMicros:175};interrupted.usage.requests=1;
 fs.writeFileSync(config.ledgerFile,JSON.stringify(interrupted));
 await withUsdBudget({...config,boundState:snapshot},guard=>assert.equal(guard.snapshot().estimatedUpperBoundUsd,0.000175));
 assert.deepEqual(read(config.ledgerFile).pending,{});
});
