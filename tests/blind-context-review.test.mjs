import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareBlindContextReview,validateBlindContextEvidence,validateReasonConsistency,createBlindContextReview,createReview,BLIND_CONTEXT_PROMPT} from '../scripts/draft-content.mjs';

const entry={id:'private_target_id',word:'accelerate',status:'draft',forms:['accelerates'],senses:[{id:'private_sense_id',meaning:'加快',pos:'v.',contexts:[{cloze:'They hope to ____ the pace of the whole plan this month.',translation:'他们希望加快整个计划的进度。'},{cloze:'We can ____ the work before the deadline arrives.',translation:'截止日期前我们可以加快工作。'}],distractors:['measure','print','protect','borrow']}]};
function rows(prepared,judge=option=>option.word==='accelerate'){
 return prepared.payload.contexts.flatMap(context=>context.options.map(option=>({context:context.id,option:option.id,filled:context.cloze.replace('____',option.word),plausible:judge(option,context),reason:judge(option,context)?'This sentence has a natural ordinary reading.':'The collocation has an unnatural meaning in common usage.'})));
}
function fromMessages(messages,judge){return {matrix:JSON.parse(messages[1].content).contexts.flatMap(context=>context.options.map(option=>({context:context.id,option:option.id,filled:context.cloze.replace('____',option.word),plausible:judge(option,context),reason:judge(option,context)?'This sentence has a natural ordinary reading.':'The collocation has an unnatural meaning in common usage.'})))};}

test('blind payload contains only English clozes and opaque candidates, without answer metadata or privileged order',()=>{
 let counter=0;const token=()=>String(++counter).padStart(24,'a');
 const first=prepareBlindContextReview(entry,{token,pick:max=>max-1}),second=prepareBlindContextReview(entry,{token,pick:()=>0});
 for(const prepared of [first,second]){
  const text=JSON.stringify(prepared.payload);assert.equal(/\p{Script=Han}/u.test(text),false);
  for(const forbidden of ['private_target_id','private_sense_id','translation','meaning','answer','target','forms','accelerates'])assert.equal(text.includes(forbidden),false,forbidden);
  assert.deepEqual(Object.keys(prepared.payload),['contexts']);
  for(const context of prepared.payload.contexts){assert.deepEqual(Object.keys(context),['id','cloze','options']);assert.equal(context.options.length,5);for(const option of context.options)assert.deepEqual(Object.keys(option),['id','word']);}
 }
 const targetIndex=prepared=>prepared.payload.contexts[0].options.findIndex(option=>option.word==='accelerate');
 assert.notEqual(targetIndex(first),targetIndex(second));assert.equal(first.payload.contexts[0].options[0].id.includes('accelerate'),false);
 assert.throws(()=>prepareBlindContextReview({...entry,senses:[{...entry.senses[0],contexts:[{cloze:'中文 ____。'}]}]}),/English/);
});

test('blind evidence requires the entire candidate pool, including the hidden target, with exact filled sentences',()=>{
 const prepared=prepareBlindContextReview(entry),matrix=rows(prepared);assert.equal(validateBlindContextEvidence(prepared,{matrix}).length,10);
 for(const invalid of [[],matrix.slice(1),[matrix[0],matrix[0],...matrix.slice(2)],[{...matrix[0],option:'unknown'},...matrix.slice(1)],[{...matrix[0],filled:'wrong sentence'},...matrix.slice(1)],[{...matrix[0],plausible:'false'},...matrix.slice(1)]])assert.throws(()=>validateBlindContextEvidence(prepared,{matrix:invalid}),/invalid-review/);
});

test('a second natural candidate is rejected independently of translation or presumed intended meaning',async()=>{
 const calls=[],qa=[],review=createBlindContextReview(async messages=>{calls.push(structuredClone(messages));return JSON.stringify(fromMessages(messages,option=>['accelerate','measure'].includes(option.word)));},{onEvidence:value=>qa.push(value)}),issues=await review(entry);
 assert.equal(calls.length,1);assert.equal(calls[0][0].content,BLIND_CONTEXT_PROMPT);assert.equal(/\p{Script=Han}/u.test(JSON.stringify(calls[0])),false);
 assert.equal(issues.length,2);assert(issues.every(issue=>issue.type==='distractor'));assert.match(issues[0].detail,/measure 也能填/);
 assert.match(issues.find(issue=>issue.context===1).detail,/They hope to measure the pace of the whole plan this month/);
 assert.equal(qa[0].phase,'blind-context');assert.equal(qa[0].status,'rejected');assert.equal(qa[0].humanReviewed,false);
});

test('the hidden target being unusable rejects the candidate even when every distractor is also unusable',async()=>{
 const review=createBlindContextReview(async messages=>JSON.stringify(fromMessages(messages,()=>false))),issues=await review(entry);
 assert.equal(issues.length,2);assert(issues.every(issue=>issue.type==='form'&&issue.detail.includes('目标词填入后不自然')));
});

test('explicit affirmative reasons cannot accompany false, while grammar-valid semantic negatives remain valid',()=>{
 const contradictions=[
  'measure the pace 语法可通且语义上“测量整个计划的节奏”可以成立，属于自然的常用解读。',
  'This sentence is natural and common.',
  '这个句子可以成立。',
  'print 与 to meet your needs 之间缺少调整语义，原句意为调整日程，print 无法表达原意。'
 ];
 for(const reason of contradictions)assert.throws(()=>validateReasonConsistency({plausible:false,reason}),/invalid-review/,reason);
 for(const reason of ['语法成立但语义不自然。','The grammar is acceptable but the collocation is semantically unnatural.','不属于自然常用解读，搭配不自然。'])assert.doesNotThrow(()=>validateReasonConsistency({plausible:false,reason}),reason);
});

test('a contradictory matrix triggers an English-only invalid-review retry and retains the evidence',async()=>{
 const calls=[],qa=[];let attempt=0;
 const review=createBlindContextReview(async messages=>{calls.push(structuredClone(messages));const value=fromMessages(messages,option=>option.word==='accelerate');if(++attempt===1){const wrong=value.matrix.find(row=>row.filled.includes(' measure '));wrong.reason='This sentence is natural and common.';}return JSON.stringify(value);},{onEvidence:value=>qa.push(value)});
 assert.deepEqual(await review(entry),[]);assert.equal(calls.length,2);assert.match(calls[1].at(-1).content,/invalid-review/);assert.equal(/\p{Script=Han}/u.test(JSON.stringify(calls[1])),false);
 assert.equal(qa[0].status,'invalid-review');assert.equal(qa[0].matrix.length,10);assert.equal(qa[1].status,'passed');
});

test('a malformed non-English model reply is not echoed into the clean English-only retry',async()=>{
 const calls=[];let count=0;
 const review=createBlindContextReview(async messages=>{calls.push(structuredClone(messages));return ++count===1?'模型输出了中文而不是JSON':JSON.stringify(fromMessages(messages,option=>option.word==='accelerate'));});
 assert.deepEqual(await review(entry),[]);assert.equal(calls.length,2);assert.equal(/\p{Script=Han}/u.test(JSON.stringify(calls[1])),false);assert(calls[1].every(message=>message.role!=='assistant'));
});

test('the accommodate/print counterexample is evaluated without the supplied adjustment meaning',async()=>{
 const accommodation={id:'accommodate',word:'accommodate',senses:[{id:'accommodate~2',meaning:'调整以适应',contexts:[{cloze:'We can ____ the schedule to meet your needs.',translation:'我们可以调整日程以适应你的需求。'}],distractors:['print','burn','eat']}]};
 const review=createBlindContextReview(async messages=>{assert(!JSON.stringify(messages).includes('调整'));return JSON.stringify(fromMessages(messages,option=>['accommodate','print'].includes(option.word)));});
 const issues=await review(accommodation);assert.equal(issues.length,1);assert.equal(issues[0].type,'distractor');assert.match(issues[0].detail,/print the schedule to meet your needs/);
});

test('modern review separates metadata and blind conversations while the legacy default stays one request',async()=>{
 const calls=[],qa=[],review=createReview(async messages=>{calls.push(structuredClone(messages));return messages[0].content===BLIND_CONTEXT_PROMPT?JSON.stringify(fromMessages(messages,option=>option.word==='accelerate')):'{"issues":[]}';},{requireEvidence:true,onEvidence:value=>qa.push(value)});
 assert.deepEqual(await review(entry),[]);assert.equal(calls.length,2);assert.equal(calls[1].length,2);assert.equal(/\p{Script=Han}/u.test(JSON.stringify(calls[1])),false);assert.deepEqual(qa.map(row=>row.phase),['metadata-review','blind-context']);
 let count=0;assert.deepEqual(await createReview(async()=>{count++;return '{"issues":[]}';})(entry),[]);assert.equal(count,1);
});
