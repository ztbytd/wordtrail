import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {withOpenaiVocabularySession,runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {withUsdBudget,assertUsdBudgetContinuation,approveUsdBudgetCap} from '../scripts/openai-vocabulary-budget.mjs';
import {productionChunkFingerprint} from '../scripts/export-vocabulary-production.mjs';

const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const names=['adjust','alter','amend','adapt','align','arrange','attach','absorb','accelerate','accept','accompany','achieve','acquire','admire','admit','advise','affect','allow','announce','answer','appear','apply','approve','argue','avoid','balance','bake','behave','belong','boil','build','cancel','carry','celebrate','change'];
const objects=['seat','strap','temperature','schedule','screen','table','device','material','vehicle','application','visitor','goal','property','painting','patient','cabinet','bed','frame','clock','light','door','tool','chair','window','shelf','piano','oven','desk','board','bowl','ladder','bookcase','crate','lamp','bench'];
const item=id=>({id,word:id,pos:'v.',meaning:'调整',sourceRefs:[{scopeId:'fixture',entryId:'source-'+id}]});
const items=names.map(item),read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const config=x=>({...OPENAI_VOCABULARY_PRICING,ledgerFile:x.ledgerFile,...x.unlimited?{unlimited:true}:{maxUsd:x.maxUsd}});
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-openai-session-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-openai-session-'));fs.rmSync(root,{recursive:true,force:true});});
 const x={root,ledgerFile:path.join(root,'.local/cost.json'),key:'fixture-not-a-real-key',publishedWords:words,full:true,unlimited:true,limit:100,batchSize:1,concurrency:5,maxRequests:100,maxTokens:1000000};await withUsdBudget(config(x),()=>{});return x;
}
function raw(id){const object=objects[names.indexOf(id)];return {id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this '+object+' to the correct height before departure.',translation:'请在出发前将这个物品调到合适的高度。'},{cloze:'We must ____ the '+object+' after the meeting ends this afternoon.',translation:'今天下午会议结束后，我们必须调整这个物品。'},{cloze:'You can ____ this '+object+' until it fits the available space.',translation:'你可以调节这个物品，直到它适合现有空间。'}],distractors:['protect','borrow','attend'],collocations:[]}};}
const reply=value=>Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});
function good(body){const p=JSON.parse(body.messages[1].content);return p.words?reply({entries:p.words.map(row=>raw(row.id))}):reply({rows:p.rows.map(row=>({id:row.id,chosen:[row.choices.find(choice=>names.includes(choice.word)).id],reason:''}))});}
function gate(t){const value=Promise.withResolvers();const timeout=setTimeout(()=>value.reject(new Error('mock gate timeout')),4000);t.after(()=>clearTimeout(timeout));value.promise.catch(()=>{});return value;}

test('explicit full unlimited session shares ten batch lifecycles across three smaller children',{timeout:10000},async t=>{
 const x=await fixture(t),started=gate(t),release=gate(t);let session,calls=0,active=0,peak=0;
 const fetch=async(url,init)=>{calls++;active++;peak=Math.max(peak,active);if(calls===10)started.resolve();try{await release.promise;assert(session.snapshot().activeBatches<=10);return good(JSON.parse(init.body));}finally{active--;}};
 const job=withOpenaiVocabularySession({...x,concurrency:10},async s=>{session=s;return Promise.all([0,5,10].map(offset=>runOpenaiVocabulary(items.slice(offset,offset+5),{...x,concurrency:5,runDir:path.join(x.root,'.local/ten-'+offset),sharedSession:s,fetch})));});job.catch(()=>{});
 try{await started.promise;assert.equal(calls,10);assert.equal(peak,10);assert.equal(session.snapshot().maxConcurrentBatches,10);assert.equal(session.snapshot().activeBatches,10);assert.equal(session.snapshot().queuedBatches,5);}finally{release.resolve();}
 const states=await job;assert.equal(calls,30);assert.equal(peak,10);assert.equal(states.flatMap(state=>state.accepted).length,15);assert(states.every(state=>state.concurrency===5));assert.equal(read(x.ledgerFile).usage.requests,30);assert.deepEqual(read(x.ledgerFile).pending,{});assert.equal(session.snapshot().activeBatches,0);
});

test('default session remains five and refuses children above its validated cap before state creation',async t=>{
 const x=await fixture(t),defaults={...x};delete defaults.concurrency;
 await withOpenaiVocabularySession(defaults,async s=>{assert.equal(s.snapshot().maxConcurrentBatches,5);await assert.rejects(runOpenaiVocabulary([items[0]],{...x,concurrency:10,runDir:path.join(x.root,'.local/over-parent'),sharedSession:s,fetch:()=>assert.fail('over-parent request')}),/session批次并发上限/);assert.equal(fs.existsSync(path.join(x.root,'.local/over-parent/state.json')),false);});
 assert.equal(read(x.ledgerFile).usage.requests,0);
});

test('ten workers require both full and unlimited; larger or malformed concurrency is rejected without ledger edits',async t=>{
 const x=await fixture(t),original=fs.readFileSync(x.ledgerFile);
 for(const change of [{full:false,concurrency:10},{unlimited:false,maxUsd:1,concurrency:10},{concurrency:11},{concurrency:0},{concurrency:1.5}]){
  const options={...x,...change,runDir:path.join(x.root,'.local/invalid-concurrency'),fetch:()=>assert.fail('invalid-concurrency request')};
  await assert.rejects(withOpenaiVocabularySession(options,()=>assert.fail('invalid scope')),/concurrency/);await assert.rejects(runOpenaiVocabulary([items[0]],options),/concurrency/);
  assert.deepEqual(fs.readFileSync(x.ledgerFile),original);assert.equal(fs.existsSync(path.join(x.root,'.local/invalid-concurrency/state.json')),false);
 }
});

test('resuming with ten workers preserves paid fingerprint, protocol, ledger binding and cached outputs',async t=>{
 const x=await fixture(t),runDir=path.join(x.root,'.local/five-to-ten'),fetch=async(url,init)=>good(JSON.parse(init.body));const before=await runOpenaiVocabulary([items[0]],{...x,runDir,fetch}),cost=read(x.ledgerFile);
 const after=await withOpenaiVocabularySession({...x,concurrency:10},s=>runOpenaiVocabulary([items[0]],{...x,concurrency:10,runDir,resume:true,sharedSession:s,fetch:()=>assert.fail('saved response must not repeat payment')}));
 assert.equal(after.fingerprint,before.fingerprint);assert.equal(after.protocolHash,before.protocolHash);assert.deepEqual(after.costBudget,before.costBudget);assert.deepEqual(after.accepted,before.accepted);assert.equal(after.concurrency,10);assert.equal(read(x.ledgerFile).usage.requests,cost.usage.requests);assert.equal(read(x.ledgerFile).estimatedUpperBoundMicros,cost.estimatedUpperBoundMicros);assert.deepEqual(read(x.ledgerFile).budgetBinding,cost.budgetBinding);
});

test('one shared ledger keeps at most five batch lifecycles and refills another chunk before a slow chunk ends',{timeout:10000},async t=>{
 const x=await fixture(t),slow=gate(t),initial=gate(t),five=gate(t),fastDone=gate(t),started=[],completed=[];let active=0,peak=0,session;
 const fetch=async(url,init)=>{const body=JSON.parse(init.body),p=JSON.parse(body.messages[1].content),id=p.words?.[0].id;active++;peak=Math.max(peak,active);try{if(id){started.push(id);const ordinal=started.length;if(ordinal===5)five.resolve();if(id==='adjust')await slow.promise;else if(ordinal<=5)await initial.promise;}return good(body);}finally{active--;}};
 const job=withOpenaiVocabularySession(x,async s=>{session=s;const a=runOpenaiVocabulary(items.slice(0,5),{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch}).then(state=>{completed.push('a');return state;}),b=runOpenaiVocabulary(items.slice(5,10),{...x,runDir:path.join(x.root,'.local/b'),sharedSession:s,fetch}).then(state=>{completed.push('b');fastDone.resolve();return state;});return Promise.all([a,b]);});
 job.catch(()=>{});try{await five.promise;assert.equal(session.snapshot().activeBatches,5);initial.resolve();await fastDone.promise;assert.deepEqual(completed,['b']);assert(started.includes('accept'));assert.equal(started[0],'adjust');assert.equal(session.snapshot().activeBatches,1);slow.resolve();const states=await job;assert.equal(peak,5);assert.equal(states[0].accepted.length+states[1].accepted.length,10);assert.equal(read(x.ledgerFile).usage.requests,20);assert.equal(read(x.ledgerFile).estimatedUpperBoundMicros,25000);assert.equal(session.snapshot().activeBatches,0);assert.equal(session.snapshot().reservedUpperBoundUsd,0);assert.equal(session.snapshot().acceptingRuns,false);for(const dir of ['a','b'])assert.equal(fs.existsSync(path.join(x.root,'.local',dir,'state.json.lock')),false);assert.equal(fs.existsSync(x.ledgerFile+'.lock'),false);}finally{initial.resolve();slow.resolve();await job.catch(()=>{});}
});

test('a 25-entry chunk archives immediately after its last review while another chunk keeps every slot busy',{timeout:10000},async t=>{
 const x=await fixture(t),five=gate(t),targetQueued=gate(t),sixth=gate(t),pending=[];let session,targetDone=false,finishBlockers=false,targetState,calls=0;
 const entries=names.map(id=>{const value=raw(id);return {id,word:id,status:'draft',version:1,phonetic:value.phonetic,senses:[{id,...value.sense,contexts:value.sense.contexts.map((context,index)=>({...context,level:index+1}))}]};});
 const fetch=async(url,init)=>{calls++;const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content);assert.equal(payload.words,undefined);const isBlocker=payload.rows.some(row=>row.choices.some(choice=>names.slice(25).includes(choice.word)));
  if(!isBlocker||finishBlockers)return good(body);const value=Promise.withResolvers();pending.push({...value,body});if(pending.length===5)five.resolve();if(pending.length===6)sixth.resolve();return value.promise;
 };
 const job=withOpenaiVocabularySession(x,async s=>{session=s;const blocker=runOpenaiVocabulary(entries.slice(25),{...x,mode:'review',batchSize:1,runDir:path.join(x.root,'.local/slow'),sharedSession:s,fetch});await five.promise;const target=runOpenaiVocabulary(entries.slice(0,25),{...x,mode:'review',batchSize:5,runDir:path.join(x.root,'.local/target'),sharedSession:s,fetch}).then(state=>{targetDone=true;targetState=state;return state;});targetQueued.resolve();return Promise.all([blocker,target]);});job.catch(()=>{});
 try{
  await targetQueued.promise;assert.equal(session.snapshot().queuedBatches,5);pending[0].resolve(good(pending[0].body));await sixth.promise;await new Promise(resolve=>setImmediate(resolve));
  assert.equal(session.snapshot().activeBatches,5);assert.equal(targetDone,true,'completed chunk must not queue a no-op slot behind unrelated slow work');assert.equal(targetState.lastRun.pending,0);assert.equal(targetState.accepted.length,25);assert.equal(Object.keys(targetState.records).length,5);assert(Object.values(targetState.records).every(record=>record.status==='complete'));
  const saved=read(path.join(x.root,'.local/target/state.json'));assert.equal(saved.lastRun.pending,0);assert.equal(fs.existsSync(path.join(x.root,'.local/target/state.json.lock')),false);assert.equal(read(path.join(x.root,'.local/target/accepted.json')).length,25);assert.equal(session.snapshot().queuedBatches,0);
 }finally{finishBlockers=true;for(const value of pending)value.resolve(good(value.body));await job;}
 assert.equal(calls,15);assert.equal(read(x.ledgerFile).usage.requests,15);assert.equal(read(x.ledgerFile).estimatedUpperBoundMicros,18750);assert.deepEqual(read(x.ledgerFile).pending,{});
});

for(const status of [401,402,429])test('shared fatal HTTP '+status+' cannot admit a sixth paid request or any follow-up review',{timeout:10000},async t=>{
 const x=await fixture(t),five=gate(t),fatal=gate(t),pending=[],calls=[];let session;
 const fetch=(url,init)=>{const body=JSON.parse(init.body),value=Promise.withResolvers();pending.push({...value,body});calls.push(body);if(calls.length===5)five.resolve();return value.promise;};
 const job=withOpenaiVocabularySession(x,async s=>{session=s;return Promise.all([runOpenaiVocabulary(items.slice(0,5),{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch,log:event=>{if(event.status===status)fatal.resolve();}}),runOpenaiVocabulary(items.slice(5,10),{...x,runDir:path.join(x.root,'.local/b'),sharedSession:s,fetch})]);});job.catch(()=>{});
 try{await five.promise;pending[0].resolve(Response.json({error:{code:status===401?'invalid_api_key':'insufficient_quota',message:'private provider text'}},{status}));await fatal.promise;for(const value of pending.slice(1))value.resolve(good(value.body));const states=await job;assert.equal(calls.length,5);assert(calls.every(body=>JSON.parse(body.messages[1].content).words));assert.equal(states.flatMap(state=>state.accepted).length,0);assert(states.every(state=>state.lastRun.stopped));assert.equal(read(x.ledgerFile).usage.requests,5);assert.deepEqual(read(x.ledgerFile).pending,{});assert.equal(session.snapshot().stopped,'OPENAI_HTTP_'+status);assert(!JSON.stringify(states).includes('private provider text'));}finally{for(const value of pending)value.resolve(Response.json({error:{code:'fixture-cleanup'}},{status:402}));await job.catch(()=>{});}
});

test('global token reservations and HTTP admission are shared across separate states',{timeout:10000},async t=>{
 const x=await fixture(t);x.maxTokens=20000;const calls=[],pending=[];
 const fetch=(url,init)=>{calls.push(JSON.parse(init.body));const value=Promise.withResolvers();pending.push(value);queueMicrotask(()=>value.resolve(good(calls.at(-1))));return value.promise;};
 const states=await withOpenaiVocabularySession(x,s=>Promise.all([runOpenaiVocabulary(items.slice(0,5),{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch}),runOpenaiVocabulary(items.slice(5,10),{...x,runDir:path.join(x.root,'.local/b'),sharedSession:s,fetch})]));
 assert(calls.length<5);assert(states.every(state=>state.lastRun.stopped));assert(states.some(state=>/Token/.test(state.lastRun.stopped)));assert.equal(read(x.ledgerFile).usage.requests,calls.length);assert.deepEqual(read(x.ledgerFile).pending,{});
});

test('global request cap cannot be multiplied by opening several chunk states',{timeout:10000},async t=>{
 const x=await fixture(t);x.maxRequests=3;let calls=0;
 const states=await withOpenaiVocabularySession(x,s=>Promise.all([runOpenaiVocabulary(items.slice(0,5),{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch:async(url,init)=>{calls++;return good(JSON.parse(init.body));}}),runOpenaiVocabulary(items.slice(5,10),{...x,runDir:path.join(x.root,'.local/b'),sharedSession:s,fetch:async(url,init)=>{calls++;return good(JSON.parse(init.body));}})]));
 assert.equal(calls,3);assert.equal(read(x.ledgerFile).usage.requests,3);assert(states.every(state=>state.lastRun.stopped));assert.deepEqual(read(x.ledgerFile).pending,{});
});

test('normal scope return drains unawaited children but closed/forged sessions never start another run',{timeout:10000},async t=>{
 const x=await fixture(t),waiting=gate(t),begun=gate(t);let session,child;
 const outer=withOpenaiVocabularySession(x,s=>{session=s;child=runOpenaiVocabulary([items[0]],{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch:async(url,init)=>{begun.resolve();await waiting.promise;return good(JSON.parse(init.body));}});return 'callback returned';});
 await begun.promise;assert.equal(session.snapshot().acceptingRuns,false);assert.equal(fs.existsSync(x.ledgerFile+'.lock'),true);waiting.resolve();assert.equal(await outer,'callback returned');assert.equal((await child).accepted.length,1);assert.equal(read(path.join(x.root,'.local/a/state.json')).accepted.length,1);
 await assert.rejects(runOpenaiVocabulary([items[1]],{...x,runDir:path.join(x.root,'.local/closed'),sharedSession:session,fetch:()=>assert.fail('closed scope HTTP')}),/已关闭/);await assert.rejects(runOpenaiVocabulary([items[1]],{...x,sharedSession:{snapshot:session.snapshot}}),/capability/);assert.equal(read(x.ledgerFile).usage.requests,2);
});

test('callback error blocks new HTTP and retains the ledger lock until existing children settle',{timeout:10000},async t=>{
 const x=await fixture(t),waiting=gate(t),begun=gate(t),leave=gate(t);let child,session,calls=0;
 const outer=withOpenaiVocabularySession(x,async s=>{session=s;child=runOpenaiVocabulary([items[0]],{...x,runDir:path.join(x.root,'.local/a'),sharedSession:s,fetch:async(url,init)=>{calls++;begun.resolve();await waiting.promise;return good(JSON.parse(init.body));}});await leave.promise;throw new Error('operator checkpoint');});outer.catch(()=>{});
 await begun.promise;leave.resolve();await new Promise(resolve=>setImmediate(resolve));assert.equal(fs.existsSync(x.ledgerFile+'.lock'),true);assert(session.snapshot().stopped);waiting.resolve();await assert.rejects(outer,/operator checkpoint/);const state=await child;assert.equal(calls,1);assert.equal(state.records['1'].generateRawResponse.finishReason,'stop');assert.match(state.lastRun.stopped,/checkpoint/);assert.equal(fs.existsSync(x.ledgerFile+'.lock'),false);assert.equal(read(x.ledgerFile).usage.requests,1);
});

test('shared scope rejects mismatched roots, ledgers, prices, caps and limits before dispatch',{timeout:10000},async t=>{
 const x=await fixture(t);await withOpenaiVocabularySession(x,async s=>{
  for(const patch of [{root:path.dirname(x.root)},{ledgerFile:path.join(x.root,'.local/wrong.json')},{model:'other'},{inputUsdPerMillion:1},{outputUsdPerMillion:1},{allowedReportedModels:['other']},{unlimited:false,maxUsd:1},{maxRequests:99},{maxTokens:999999}])await assert.rejects(runOpenaiVocabulary([items[0]],{...x,...patch,sharedSession:s,runDir:path.join(x.root,'.local/refused'),fetch:()=>assert.fail('scope mismatch HTTP')}));
 });assert.equal(read(x.ledgerFile).usage.requests,0);assert.equal(fs.existsSync(path.join(x.root,'.local/refused/state.json')),false);
 await assert.rejects(withOpenaiVocabularySession({...x,unlimited:false,maxUsd:1},()=>assert.fail('cannot change approved cap on session entry')),/cap binding/);assert.equal(read(x.ledgerFile).budgetBinding.unlimited,true);
 fs.unlinkSync(x.ledgerFile);await assert.rejects(withOpenaiVocabularySession(x,()=>assert.fail('missing ledger scope')),/已有USD账本/);assert.equal(fs.existsSync(x.ledgerFile),false);
});

test('shared continuation preserves old fingerprints and costs and rejects price, same-path rollback and ledger replacement',{timeout:10000},async t=>{
 const x=await fixture(t);x.batchSize=5;const runDir=path.join(x.root,'.local/a'),fetch=async(url,init)=>good(JSON.parse(init.body));const old=await runOpenaiVocabulary([items[0]],{...x,runDir,fetch});const stateFile=path.join(runDir,'state.json'),stateBefore=fs.readFileSync(stateFile);assert.equal(old.fingerprint,productionChunkFingerprint([items[0]],words));
 await withOpenaiVocabularySession(x,async s=>{const resumed=await runOpenaiVocabulary([items[0]],{...x,runDir,fetch:()=>assert.fail('must reuse prior complete state'),resume:true,sharedSession:s});assert.equal(resumed.fingerprint,old.fingerprint);assert.equal(resumed.costEstimate.usage.requests,2);const next=await runOpenaiVocabulary([items[1]],{...x,runDir:path.join(x.root,'.local/b'),sharedSession:s,fetch});assert.equal(next.costEstimate.usage.requests,4);assert(next.costEstimate.estimatedUpperBoundUsd>=old.costEstimate.estimatedUpperBoundUsd);});
 assert.equal(read(x.ledgerFile).estimatedUpperBoundMicros,5000);const state=read(stateFile);state.costEstimate.estimatedUpperBoundUsd=1;fs.writeFileSync(stateFile,JSON.stringify(state));await withOpenaiVocabularySession(x,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...x,runDir,resume:true,sharedSession:s,fetch:()=>assert.fail('rollback HTTP')}),/cost rollback/));
 fs.writeFileSync(stateFile,stateBefore);const saved=read(stateFile);saved.costBudget.pricing.inputUsdPerMillion='1';fs.writeFileSync(stateFile,JSON.stringify(saved));await withOpenaiVocabularySession(x,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...x,runDir,resume:true,sharedSession:s}),/binding changed/));
 saved.costBudget=old.costBudget;saved.costBudget.ledgerFile=path.join(x.root,'.local/other.json');fs.writeFileSync(stateFile,JSON.stringify(saved));await withOpenaiVocabularySession(x,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...x,runDir,resume:true,sharedSession:s}),/binding changed/));assert.equal(read(x.ledgerFile).usage.requests,4);
});

test('continuation requires the real live guard and cannot lower or raise its bound cap',async t=>{
 const x=await fixture(t),capped={...config(x),unlimited:false,maxUsd:1};await assert.rejects(withUsdBudget({...capped,ledgerFile:path.join(x.root,'.local/capped.json')},async guard=>{
  assert.throws(()=>assertUsdBudgetContinuation({...guard},capped),/capability/);assert.throws(()=>assertUsdBudgetContinuation(guard,{...capped,ledgerFile:path.join(x.root,'.local/capped.json'),maxUsd:.5}),/scope changed/);throw new Error('test scope exit');
 }),/test scope exit/);
 let stale;await withUsdBudget(config(x),guard=>{stale=guard;assertUsdBudgetContinuation(guard,config(x));});assert.throws(()=>assertUsdBudgetContinuation(stale,config(x)),/closed/);
 const missing=path.join(x.root,'.local/missing.json');await assert.rejects(withUsdBudget({...config(x),ledgerFile:missing,requireExistingLedger:true},()=>assert.fail('must not create missing shared ledger')),/required/);assert.equal(fs.existsSync(missing),false);
});

test('shared continuation needs explicit reconciliation of genuine approved cap history',{timeout:10000},async t=>{
 const x=await fixture(t),ledgerFile=path.join(x.root,'.local/approved.json'),capped={...x,ledgerFile,unlimited:false,maxUsd:1},runDir=path.join(x.root,'.local/approved-run'),fetch=async(url,init)=>good(JSON.parse(init.body));const old=await runOpenaiVocabulary([items[0]],{...capped,runDir,fetch});
 approveUsdBudgetCap({ledgerFile,approveCapFrom:1,approveCapTo:'unlimited',approvalNote:'Explicit fixture approval.'});const unlimited={...x,ledgerFile};
 await withOpenaiVocabularySession(unlimited,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...unlimited,runDir,resume:true,sharedSession:s,fetch:()=>assert.fail('reconciliation required')}),/explicit approval reconciliation/));
 await withOpenaiVocabularySession({...unlimited,reconcileApprovedCap:true},async s=>{const state=await runOpenaiVocabulary([items[0]],{...unlimited,runDir,resume:true,reconcileApprovedCap:true,sharedSession:s,fetch:()=>assert.fail('completed state must not repeat payment')});assert.equal(state.costEstimate.estimatedUpperBoundUsd,old.costEstimate.estimatedUpperBoundUsd);assert.equal(state.costBudget.unlimited,true);});
 assert.equal(read(ledgerFile).approvalHistory.length,1);assert.equal(read(ledgerFile).usage.requests,2);assert.equal(fs.existsSync(ledgerFile+'.lock'),false);
});

test('chunk outputs and case aliases cannot overwrite the session ledger',{timeout:10000},async t=>{
 const x=await fixture(t);
 for(const output of ['state.json','accepted.json','rejected.json']){
  const runDir=path.join(x.root,'.local/output-'+output),ledgerFile=path.join(runDir,output),options={...x,runDir,ledgerFile};await withUsdBudget(config(options),()=>{});const bytes=fs.readFileSync(ledgerFile);
  await withOpenaiVocabularySession(options,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...options,sharedSession:s,fetch:()=>assert.fail('ledger output conflict HTTP')}),/不同文件/));
  const after=read(ledgerFile);assert.equal(after.usage.requests,0);assert.equal(after.estimatedUpperBoundMicros,0);assert.deepEqual(after.budgetBinding,JSON.parse(bytes).budgetBinding);
  if(process.platform==='win32'){
   await withOpenaiVocabularySession(options,s=>assert.rejects(runOpenaiVocabulary([items[0]],{...options,ledgerFile:ledgerFile.toUpperCase(),sharedSession:s,fetch:()=>assert.fail('case-alias ledger conflict HTTP')}),/不同文件|scope changed/));
   await assert.rejects(runOpenaiVocabulary([items[0]],{...options,ledgerFile:ledgerFile.toUpperCase(),fetch:()=>assert.fail('ordinary case-alias conflict HTTP')}),/不同文件/);
  }
 }
});
