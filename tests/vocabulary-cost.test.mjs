import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {withCostLedger,FLASH_COST_PRICING,costCapMicros,createBudgetedFetch,parseGenerationArgs,runGeneration} from '../scripts/generate-vocabulary.mjs';

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-cost-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,costLedger:path.join(root,'cost.json'),maxCostCny:100};}
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const messages=[{role:'user',content:'Test only.'}],body=JSON.stringify({model:'deepseek-flash',messages,max_tokens:20});
const reserveTokens=Buffer.byteLength(JSON.stringify(messages),'utf8')+1024+20;
const response=(usage={prompt_tokens:100,completion_tokens:10,total_tokens:110},model='deepseek-flash')=>Response.json({model,usage,choices:[{message:{content:'{}'}}]});
const transport=(guard,state={},fetch=async()=>response(),extra={})=>createBudgetedFetch({state,maxRequests:100,maxTokens:1000000,costGuard:guard,fetch,...extra});

test('CNY mode is explicit and uses fixed Flash peak prices without cache discounts',()=>{
 assert.equal(Object.hasOwn(parseGenerationArgs([]),'maxCostCny'),false);
 const args=parseGenerationArgs(['--max-cost-cny','100','--cost-ledger','cost.json']);assert.equal(costCapMicros(args.maxCostCny),100000000);assert(path.isAbsolute(args.costLedger));
 for(const value of ['0','-1','NaN','1e2','0.0000001'])assert.throws(()=>costCapMicros(value));
 for(const argv of [['--max-cost-cny','100'],['--cost-ledger','cost.json']])assert.throws(()=>parseGenerationArgs(argv),/同时显式/);
 assert.equal(FLASH_COST_PRICING.inputCnyPerMillion,2);assert.equal(FLASH_COST_PRICING.outputCnyPerMillion,8);assert.equal(FLASH_COST_PRICING.unknownCnyPerMillion,8);assert.equal(FLASH_COST_PRICING.cacheDiscountApplied,false);
});

test('separate runs share accumulated estimated cost and preserve an existing lower cap',async t=>{
 const x=fixture(t);
 for(let run=0;run<2;run++)await withCostLedger(x,async guard=>{const state={};await transport(guard,state,async()=>response({prompt_tokens:100,prompt_cache_hit_tokens:100,completion_tokens:10,total_tokens:110}))('https://example.test',{body});assert.equal(state.costEstimate.kind,'estimated-upper-bound-not-actual-bill');assert.equal(state.costEstimate.estimatedUpperBoundCny,(run+1)*0.00028);});
 let ledger=read(x.costLedger);assert.equal(ledger.estimatedUpperBoundMicros,560);assert.equal(ledger.usage.requests,2);assert.equal(ledger.usage.promptTokens,200);
 await withCostLedger({...x,maxCostCny:99},async guard=>assert.equal(guard.snapshot().capCny,99));
 await assert.rejects(withCostLedger(x,()=>assert.fail('must reject before callback')),/不能提高/);ledger=read(x.costLedger);assert.equal(ledger.capMicros,99000000);assert.equal(ledger.estimatedUpperBoundMicros,560);
});

test('parallel request reservations cannot reuse the remaining CNY cap',async t=>{
 const x=fixture(t);let release,calls=0;
 await withCostLedger({...x,maxCostCny:reserveTokens*8/1000000},async guard=>{
  const send=transport(guard,{},async()=>{calls++;return new Promise(resolve=>{release=()=>resolve(response());});});
  const first=send('https://example.test',{body});assert.equal(guard.snapshot().remainingUpperBoundCny,0);
  await assert.rejects(send('https://example.test',{body}),/人民币费用预算不足/);assert.equal(calls,1);
  release();await first;assert.equal(guard.snapshot().estimatedUpperBoundCny,0.00028);assert.equal(guard.snapshot().reservedUpperBoundCny,0);
  await assert.rejects(send('https://example.test',{body}),/人民币费用预算不足/);assert.equal(calls,1);
 });
 assert.equal(read(x.costLedger).estimatedUpperBoundMicros,280);
});

test('missing and partial usage are charged at the high unknown-token rate',async t=>{
 const x=fixture(t);
 await withCostLedger(x,async guard=>{
  await transport(guard,{},async()=>response(undefined))('https://example.test',{body});
  // Explicitly no usage (the helper default represents a known response).
  await transport(guard,{},async()=>Response.json({model:'deepseek-flash'}))('https://example.test',{body});
  await transport(guard,{},async()=>response({total_tokens:50}))('https://example.test',{body});
 });
 const ledger=read(x.costLedger);assert.equal(ledger.usage.unknownTokens,reserveTokens+50);assert.equal(ledger.estimatedUpperBoundMicros,280+reserveTokens*8+50*8);
});

test('failed network requests keep worst-case cost and old token/request behavior',async t=>{
 const x=fixture(t),state={};
 await withCostLedger(x,async guard=>{
  const send=transport(guard,state,async()=>{throw new TypeError('offline');});await assert.rejects(send('https://example.test',{body}),/offline/);
  assert.equal(state.usage.requests,1);assert.equal(state.usage.unknownTokens,reserveTokens);assert.equal(state.usage.reservedTokens,0);
 });
 const ledger=read(x.costLedger);assert.equal(ledger.estimatedUpperBoundMicros,reserveTokens*8);assert.equal(ledger.usage.unknownTokens,reserveTokens);
});

test('interrupted reservations survive a restart as conservative unknown cost',async t=>{
 const x=fixture(t);await withCostLedger(x,()=>{});const ledger=read(x.costLedger);
 ledger.pending.lost={inputUpperBound:50,outputUpperBound:10,reservedMicros:480};ledger.usage.requests=1;fs.writeFileSync(x.costLedger,JSON.stringify(ledger));
 await withCostLedger(x,guard=>{assert.equal(guard.snapshot().estimatedUpperBoundCny,0.00048);assert.equal(guard.snapshot().reservedUpperBoundCny,0);});
 const restored=read(x.costLedger);assert.equal(restored.usage.unknownTokens,60);assert.deepEqual(restored.pending,{});
});

test('ledger lock rejects concurrent runs using different output directories',async t=>{
 const x=fixture(t);let release,entered;const waiting=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
 const input={items:[{id:'adjust',word:'adjust'}]},first=runGeneration(input,{...x,outDir:path.join(x.root,'a/drafts'),stateFile:path.join(x.root,'a/state.json'),produce:async()=>{entered();await hold;throw new Error('fixture end');}});
 await waiting;
 await assert.rejects(runGeneration(input,{...x,outDir:path.join(x.root,'b/drafts'),stateFile:path.join(x.root,'b/state.json'),produce:()=>assert.fail('no second run')}),/费用账本已有运行中的任务/);
 release();await first;assert.equal(fs.existsSync(x.costLedger+'.lock'),false);
});

test('only Flash is admitted and unexpected reported models stop with a conservative reservation',async t=>{
 const x=fixture(t);
 for(const options of [{model:'deepseek-pro'},{reviewModel:'deepseek-pro'}])await assert.rejects(withCostLedger({...x,...options},()=>assert.fail('model rejected')),/均为deepseek-flash/);
 await withCostLedger(x,async guard=>{
  let calls=0;const send=transport(guard,{},async()=>{calls++;return response();});
  await assert.rejects(send('https://example.test',{body:body.replace('deepseek-flash','deepseek-pro')}),/仅支持deepseek-flash/);assert.equal(calls,0);
  await assert.rejects(transport(guard,{},async()=>response({prompt_tokens:1,completion_tokens:1,total_tokens:2},'deepseek-pro'))('https://example.test',{body}),/不同模型/);
 });
 assert.equal(read(x.costLedger).estimatedUpperBoundMicros,reserveTokens*8);
});

test('lowering below spent budget leaves zero remaining and prevents new requests',async t=>{
 const x=fixture(t);await withCostLedger(x,guard=>transport(guard)('https://example.test',{body}));
 await withCostLedger({...x,maxCostCny:'0.000001'},async guard=>{assert.equal(guard.snapshot().remainingUpperBoundCny,0);await assert.rejects(transport(guard,{},()=>assert.fail('must not fetch'))('https://example.test',{body}),/预算不足/);});
 assert.equal(read(x.costLedger).estimatedUpperBoundMicros,280);
});

test('legacy transports and states need no CNY fields and retain token/request limits',async()=>{
 const state={usage:{requests:0,promptTokens:0,completionTokens:0,totalTokens:0,unknownTokens:0,reservedTokens:0}};
 const send=createBudgetedFetch({state,maxRequests:1,maxTokens:100000,fetch:async()=>response()});await send('https://example.test',{body});await assert.rejects(send('https://example.test',{body}),/请求预算/);
 assert.equal(Object.hasOwn(state,'costEstimate'),false);assert.equal(state.usage.totalTokens,110);
});

test('ledger lock stays held until already admitted requests settle even if the caller fails early',async t=>{
 const x=fixture(t);let release,started;const began=new Promise(resolve=>{started=resolve;});
 const first=withCostLedger(x,async guard=>{const request=transport(guard,{},async()=>{started();return new Promise(resolve=>{release=()=>resolve(response());});})('https://example.test',{body});request.catch(()=>{});throw new Error('caller failed');});first.catch(()=>{});
 await began;await assert.rejects(withCostLedger(x,()=>{}),/拒绝并发/);release();await assert.rejects(first,/caller failed/);assert.equal(fs.existsSync(x.costLedger+'.lock'),false);
});

test('two processes racing an existing stale ledger or generation lock both fail closed',async t=>{
 const x=fixture(t),execute=promisify(execFile),moduleURL=pathToFileURL(path.resolve('scripts/generate-vocabulary.mjs')).href;
 const script='const api=await import('+JSON.stringify(moduleURL)+');const fs=await import("node:fs");const config=JSON.parse(process.argv[1]);try{if(config.mode==="ledger")await api.withCostLedger(config,()=>fs.appendFileSync(config.entered,"entered\\n"));else await api.runGeneration({items:[]},{...config,produce:()=>fs.appendFileSync(config.entered,"entered\\n")});console.log("entered");}catch(error){console.log("rejected: "+error.message);}';
 for(const mode of ['ledger','generation']){
  const outDir=path.join(x.root,mode),entered=path.join(outDir,'entered.txt');fs.mkdirSync(outDir);
  const costLedger=path.join(outDir,'cost.json'),lock=mode==='ledger'?costLedger+'.lock':path.join(outDir,'.generation.lock'),stale=JSON.stringify({pid:2147483647,at:1});fs.writeFileSync(lock,stale);
  const config={mode,costLedger,maxCostCny:100,outDir,stateFile:path.join(outDir,'state.json'),entered};
  const results=await Promise.all([1,2].map(()=>execute(process.execPath,['--input-type=module','-e',script,JSON.stringify(config)],{timeout:10000})));
  assert(results.every(result=>result.stdout.startsWith('rejected:')),mode);assert.equal(fs.existsSync(entered),false);assert.equal(fs.readFileSync(lock,'utf8'),stale);
 }
});

test('an existing cost-bound state cannot omit cost flags, switch ledgers or raise its approved cap',async t=>{
 const x=fixture(t),outDir=path.join(x.root,'drafts'),stateFile=path.join(x.root,'state.json'),input={items:[]};
 const initial=await runGeneration(input,{...x,outDir,stateFile});assert.equal(initial.costBudget.ledger,fs.realpathSync(x.costLedger));assert.equal(initial.costBudget.approvedCapCny,100);
 await assert.rejects(runGeneration(input,{outDir,stateFile,resume:true}),/已绑定费用预算/);
 const replacement=path.join(x.root,'new-cost.json');await assert.rejects(runGeneration(input,{...x,costLedger:replacement,outDir,stateFile,resume:true}),/不能更换/);assert.equal(fs.existsSync(replacement),false);
 await assert.rejects(runGeneration(input,{...x,maxCostCny:101,outDir,stateFile,resume:true}),/不能提高/);
 assert.throws(()=>createBudgetedFetch({state:initial,maxRequests:10,maxTokens:10000,fetch:()=>assert.fail('bound state must not send')}),/不能退回/);
 const resumed=await runGeneration(input,{...x,outDir,stateFile,resume:true});assert.equal(resumed.costBudget.approvedCapCny,100);
 // Upgrade the first cost-guard state format, which only had costEstimate.
 delete resumed.costBudget;fs.writeFileSync(stateFile,JSON.stringify(resumed));await assert.rejects(runGeneration(input,{outDir,stateFile,resume:true}),/已绑定费用预算/);
 const lower=await runGeneration(input,{...x,maxCostCny:99,outDir,stateFile,resume:true});assert.equal(lower.costBudget.approvedCapCny,99);
 await assert.rejects(runGeneration(input,{...x,outDir,stateFile,resume:true}),/不能提高/);
 fs.unlinkSync(x.costLedger);await assert.rejects(runGeneration(input,{...x,maxCostCny:99,outDir,stateFile,resume:true}),/账本缺失/);assert.equal(fs.existsSync(x.costLedger),false);
});
