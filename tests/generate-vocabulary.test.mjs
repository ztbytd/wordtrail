import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {buildGenerationQueue,parseGenerationInput,parseGenerationArgs,runGeneration,createBudgetedFetch,BudgetExceeded} from '../scripts/generate-vocabulary.mjs';
import {checkContent} from '../scripts/content-checks.mjs';

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-generate-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return {root,stateFile:path.join(root,'state/state.json'),outDir:path.join(root,'drafts')};}
const nouns=['chair','table','lamp','desk','cabinet','door','bed','shelf'];
function good(item){const n=nouns[item.n??0];return {id:item.id??item.word,word:item.word,status:'draft',version:1,senses:[{id:item.id??item.word,pos:'v.',meaning:'调整'+n,contexts:[{cloze:'Please ____ the '+n+' before our next trip.',translation:'请在下次出行前调整好设备。'},{cloze:'We can ____ this '+n+' after the meeting ends.',translation:'会议结束后我们可以调整设备。'}],distractors:['protect','borrow','reduce','attend']}]};}
const queue=()=>({schema:1,items:['adjust','alter','amend'].map((word,n)=>({id:word,word,n,sourceRefs:[{scopeId:'exam',sourceId:'s',entryId:'source-'+n}],bookIds:['cet4']})),sources:[{scopeId:'exam',sourceId:'s',bookId:'cet4'}],needsSenseReview:[]});
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));

test('queue construction preserves all source memberships and blocks homographs, corrections and ID collisions',()=>{
 const scopes=[{id:'cet4',sourceId:'cet',bookId:'cet4',counts:{declared:10},entries:[{id:'s1',headword:'adapt'},{id:'b1',headword:'bank',homograph:1},{id:'b2',headword:'bank',homograph:2},{id:'fix',headword:'sober',editorialCorrection:{status:'needs-review'}}]},
  {id:'cet6',sourceId:'cet',bookId:'cet6',entries:[{id:'s1',headword:'adapt'},{id:'done',headword:'done'},{id:'draft',headword:'drafted'},{id:'p1',headword:'take off'}]}];
 const reference={sourceId:'ecdict',sha256:'digest',entries:[{id:'adapt',word:'adapt',referenceMeanings:['适应'],scopeRefs:[{scopeId:'cet4',entryId:'s1'},{scopeId:'cet6',entryId:'s1'}]},{id:'bank',word:'bank',scopeRefs:[{scopeId:'cet4',entryId:'b1'},{scopeId:'cet4',entryId:'b2'}]}]};
 const result=buildGenerationQueue({scopes,reference,existing:[{id:'done'}],drafts:[{id:'drafted'}]});
 assert.equal(result.items.length,2);const adapt=result.items.find(item=>item.id==='adapt');assert.deepEqual(adapt.bookIds,['cet4','cet6']);assert.equal(adapt.sourceRefs.length,2);assert.match(adapt.hint,/适应/);
 assert.equal(result.items.find(item=>item.word==='take off').kind,'phrase');assert.equal(result.excluded.length,2);assert.equal(result.needsSenseReview.length,2);
 assert.equal(result.needsSenseReview.find(item=>item.word==='bank').sourceRefs.length,2);assert.equal(result.sources[0].counts.declared,10);
 const conflict=buildGenerationQueue({scopes:[{id:'x',sourceId:'x',entries:[{id:'a',headword:'first'},{id:'b',headword:'second'}]}],reference:{entries:[{id:'collision',word:'first',scopeRefs:[{scopeId:'x',entryId:'a'}]},{id:'collision',word:'second',scopeRefs:[{scopeId:'x',entryId:'b'}]}]}});
 assert.equal(conflict.items.length,0);assert.equal(conflict.needsSenseReview.length,1);assert.match(conflict.needsSenseReview[0].reason,/相同稳定ID/);
});

test('structured JSON retains IDs, Latin words, hints and provenance and rejects conflicting duplicates',()=>{
 const input=parseGenerationInput({items:[{id:'resume_accent',word:'résumé',hint:'履历',sourceRefs:[{scopeId:'a',entryId:'1'}]},{id:'resume_accent',word:'résumé',hint:'履历',sourceRefs:[{scopeId:'b',entryId:'2'}]}]});
 assert.equal(input.items.length,1);assert.equal(input.items[0].word,'résumé');assert.equal(input.items[0].sourceRefs.length,2);
 assert.throws(()=>parseGenerationInput([{id:'bank',word:'bank',hint:'银行'},{id:'bank',word:'bank',hint:'河岸'}]),/不同词目或义项/);
 assert.throws(()=>parseGenerationInput({words:[]}),/items/);assert.equal(parseGenerationArgs([]).concurrency,6);
 for(const value of ['0','25','1.5'])assert.throws(()=>parseGenerationArgs(['--concurrency',value]));
});

test('parallel jobs commit each ID once, keep draft status and write audit sidecars outside draft arrays',async t=>{
 const x=fixture(t),input=queue(),calls=[],logs=[];let active=0,peak=0;
 input.items.push({...input.items[0]});
 const state=await runGeneration(input,{...x,concurrency:3,batchSize:2,produce:async item=>{calls.push(item.id);active++;peak=Math.max(peak,active);await nextTurn();active--;return {entry:good({...item,n:['adjust','alter','amend'].indexOf(item.id)}),attempts:1,warnings:['模型通过不代表人工审校']};},log:entry=>logs.push(entry)});
 assert.equal(peak,3);assert.equal(new Set(calls).size,3);assert.equal(calls.length,3);assert.equal(state.lastRun.counts.accepted,3);assert.equal(state.batches.length,2);
 for(const file of state.batches)assert(read(path.join(x.outDir,file)).every(entry=>entry.status==='draft'));
 const manifest=read(path.join(path.dirname(x.stateFile),'manifest.json'));assert.equal(manifest.items.length,3);assert.equal(manifest.items[0].sourceRefs.length,1);
 assert.equal(logs.at(-1).humanReviewed,false);assert.equal(fs.existsSync(path.join(x.outDir,'.generation.lock')),false);
});

test('resume reconciles batch-before-state interruptions and respects a per-invocation limit',async t=>{
 const x=fixture(t),input=queue(),calls=[];
 const produce=async item=>{calls.push(item.id);return {entry:good({...item,n:['adjust','alter','amend'].indexOf(item.id)})};};
 let state=await runGeneration(input,{...x,limit:1,produce});assert.equal(state.lastRun.counts.accepted,1);
 delete state.records.adjust;fs.writeFileSync(x.stateFile,JSON.stringify(state));
 state=await runGeneration(input,{...x,resume:true,limit:1,produce});assert.equal(state.lastRun.counts.accepted,2);assert.deepEqual(calls,['adjust','alter']);
 state=await runGeneration(input,{...x,resume:true,produce});assert.equal(state.lastRun.counts.accepted,3);assert.deepEqual(calls,['adjust','alter','amend']);
 assert.throws(()=>parseGenerationInput([{id:'same',word:'first'},{id:'same',word:'second'}]),/不同词目/);
 await assert.rejects(runGeneration({items:[{id:'different',word:'different'}]},{...x,resume:true,produce}),/队列/);
});

test('failed items have reusable JSON and retry only when requested; concurrent sentence duplication is rejected',async t=>{
 const x=fixture(t),input=queue();let failed=true;
 const produce=async item=>{if(item.id==='adjust'&&failed)throw new Error('fixture failure');return {entry:good({...item,n:['adjust','alter','amend'].indexOf(item.id)})};};
 let state=await runGeneration(input,{...x,produce});assert.equal(state.lastRun.counts.failed,1);
 const failures=read(path.join(path.dirname(x.stateFile),'failures.json'));assert.equal(parseGenerationInput(failures).items[0].id,'adjust');
 failed=false;state=await runGeneration(input,{...x,resume:true,produce});assert.equal(state.lastRun.counts.failed,1);
 state=await runGeneration(input,{...x,resume:true,retryFailed:true,produce});assert.equal(state.lastRun.counts.failed,0);assert.equal(state.lastRun.counts.accepted,3);
 const y=fixture(t),dupes=queue();dupes.items=dupes.items.slice(0,2);
 const duplicate=await runGeneration(dupes,{...y,concurrency:2,produce:async item=>{await nextTurn();return {entry:good(item)};}});
 assert.equal(duplicate.lastRun.counts.accepted,1);assert.equal(duplicate.lastRun.counts.failed,1);assert.match(Object.values(duplicate.records).find(record=>record.status==='failed').errors[0],/例句相同/);
});

test('request and token reservations cover in-flight jobs and report actual usage without secrets',async()=>{
 const state={},logs=[];let resolve,calls=0;
 const body=JSON.stringify({model:'deepseek-flash',messages:[{role:'user',content:'hello'}],max_tokens:2400}),reserve=Buffer.byteLength(JSON.stringify(JSON.parse(body).messages))+2400+1024;
 const transport=createBudgetedFetch({state,maxRequests:2,maxTokens:reserve,log:entry=>logs.push(entry),fetch:async()=>{calls++;return new Promise(done=>{resolve=done;});}});
 const first=transport('https://example.test',{body});await assert.rejects(transport('https://example.test',{body}),BudgetExceeded);assert.equal(calls,1);
 resolve(Response.json({model:'deepseek-flash',usage:{prompt_tokens:3,completion_tokens:5,total_tokens:8}}));await first;
 assert.deepEqual(state.usage,{requests:1,promptTokens:3,completionTokens:5,totalTokens:8,unknownTokens:0,reservedTokens:0});assert.equal(logs[0].reportedModel,'deepseek-flash');
 const stopped=createBudgetedFetch({state,maxRequests:1,maxTokens:100000,fetch:()=>assert.fail('must not fetch')});await assert.rejects(stopped('https://example.test',{body}),/请求预算/);
});

test('real drafting/review requests obey DeepSeek settings and budgets resume without publishing',async t=>{
 const x=fixture(t),secret='private-test-key',requests=[],logs=[],input={items:[{id:'adjust',word:'adjust'}]};
 const transport=async(url,options)=>{const body=JSON.parse(options.body);requests.push(body);assert.equal(options.headers.authorization,'Bearer '+secret);const reviewing=body.messages[0].content.includes('审校员');return Response.json({model:'deepseek-flash',choices:[{message:{content:reviewing?'{}':JSON.stringify(good({id:'adjust',word:'adjust'}))},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20,total_tokens:30}});};
 // A valid review response, with both calls inspected through the real helper.
 const fetch=async(url,options)=>{const response=await transport(url,options),body=JSON.parse(options.body);let content;
  if(body.messages[0].content.includes('审校员'))content='{"issues":[]}';
  if(body.messages[0].content.startsWith('BLIND_CONTEXT_REVIEW')){const payload=JSON.parse(body.messages[1].content),matrix=payload.contexts.flatMap(context=>context.options.map(option=>({context:context.id,option:option.id,filled:context.cloze.replace('____',option.word),plausible:option.word==='adjust',reason:option.word==='adjust'?'This sentence is natural.':'This collocation has an unnatural meaning.'})));content=JSON.stringify({matrix});}
  return content?Response.json({model:'deepseek-flash',choices:[{message:{content},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:20,total_tokens:30}}):response;};
 let state=await runGeneration(input,{...x,concurrency:1,maxRequests:1,maxTokens:100000,requestConfig:{key:secret,retries:0},fetch,log:entry=>logs.push(entry)});
 assert.equal(state.usage.requests,1);assert.equal(state.usage.totalTokens,30);assert.equal(state.lastRun.counts.pending,1);assert.match(state.lastRun.stopped,/预算/);
 state=await runGeneration(input,{...x,resume:true,concurrency:1,maxRequests:4,maxTokens:100000,requestConfig:{key:secret,retries:0},fetch,log:entry=>logs.push(entry)});
 assert.equal(state.lastRun.counts.accepted,1);assert.equal(state.usage.requests,4);assert.equal(state.usage.totalTokens,120);
 assert(requests.every(body=>body.model==='deepseek-flash'&&body.reasoning_effort==='none'&&body.max_tokens===(body.messages[0].content.includes('审校员')||body.messages[0].content.startsWith('BLIND_CONTEXT_REVIEW')?4000:2400)));
 assert.equal(read(path.join(x.outDir,state.batches[0]))[0].status,'draft');const qa=fs.readFileSync(path.join(path.dirname(x.stateFile),'model-qa.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.equal(qa.find(row=>row.phase==='blind-context').matrix.length,10);assert(qa.every(row=>row.humanReviewed===false));assert(logs.some(row=>row.phase==='blind-context'));
 const candidates=fs.readFileSync(path.join(path.dirname(x.stateFile),'candidates.jsonl'),'utf8').trim().split('\n').map(JSON.parse);assert.equal(candidates.length,2);assert.deepEqual(candidates.map(candidate=>candidate.qaOutcome),['review-error','model-pass']);assert(candidates.every(candidate=>candidate.entry.status==='draft'&&!candidate.humanReviewed));
 const text=fs.readFileSync(x.stateFile,'utf8')+JSON.stringify(logs);assert.equal(text.includes(secret),false);assert.equal(read(path.join(x.outDir,state.batches[0]))[0].status,'draft');
});

test('uppercase/function-word dictionary mismatches are routed to explicit editorial review',()=>{
 const scopes=[{id:'scope',sourceId:'s',entries:[{id:'ad',headword:'AD'},{id:'i',headword:'I'},{id:'dna',headword:'DNA'}]}],reference={entries:[{id:'ad',word:'ad',referenceMeanings:['广告'],scopeRefs:[{scopeId:'scope',entryId:'ad'}]},{id:'i',word:'I',referenceMeanings:['我','电流'],scopeRefs:[{scopeId:'scope',entryId:'i'}]},{id:'dna',word:'dna',scopeRefs:[{scopeId:'scope',entryId:'dna'}]}]};
 const queue=buildGenerationQueue({scopes,reference});assert.equal(queue.items.length,0);assert.equal(queue.needsSenseReview.length,3);
 assert.match(queue.needsSenseReview.find(item=>item.word==='AD').editorialHint,/公元/);assert.match(queue.needsSenseReview.find(item=>item.word==='I').editorialHint,/不是缩写/);
 assert(queue.needsSenseReview.find(item=>item.word==='DNA').risks.includes('case-sensitive-reference-mismatch'));
});

test('source slash variants require relationship review instead of becoming accepted spellings',()=>{
 const scopes=[{id:'scope',sourceId:'s',entries:[{id:'a',headword:'a',variants:['an']},{id:'actor',headword:'actor',variants:['actress']},{id:'adviser',headword:'adviser',variants:['advisor']}]}];
 const queue=buildGenerationQueue({scopes});assert.equal(queue.items.length,0);assert.equal(queue.needsSenseReview.length,3);assert(queue.needsSenseReview.every(item=>item.risks.includes('variant-relation-unreviewed')));
});

test('focus quality checks still reject a sentence from the existing catalog',()=>{
 const a=good({id:'adjust',word:'adjust',n:0}),b=good({id:'alter',word:'alter',n:0}),word=entry=>({...entry.senses[0],id:entry.id,word:entry.word});
 const result=checkContent({books:[],words:{adjust:word(a),alter:word(b)}},{focusIds:['alter']});assert(result.errors.some(error=>error.id==='alter'&&error.rule==='duplicate'));assert(result.errors.every(error=>error.id==='alter'));
});
