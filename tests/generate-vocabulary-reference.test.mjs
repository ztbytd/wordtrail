import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createReferenceAdapter,runReferenceVocabulary,parseReferenceArgs,main,REFERENCE_ADAPTER_SOURCE_HASH} from '../scripts/generate-vocabulary-reference.mjs';
import {runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {REFERENCE_PROTOCOL_HASH} from '../scripts/vocabulary-reference-protocol.mjs';

const source=id=>[{sourceId:'fixture-source',scopeId:'fixture-scope',entryId:'source-'+id}];
const candidate=(id,pos,meaning)=>({id,word:id,pos,meaning,status:'reference',sourceRefs:source(id)});
const references=[candidate('very','adv.','非常'),candidate('quite','adv.','相当'),candidate('rather','adv.','颇为'),candidate('often','adv.','经常'),candidate('the','art.','定冠词'),candidate('some','det.','一些'),candidate('any','det.','任何'),candidate('two','num.','二')];
const abroad={id:'abroad',word:'abroad',pos:'adv.',meaning:'在国外',sourceRefs:source('abroad'),candidateIds:['very','quite','rather','often'],dependencyOnly:true};
const article={id:'a',word:'a',kind:'word',pos:'art.',meaning:'一个',sourceRefs:source('a'),candidateFamily:'determiner-slot',candidateIds:['the','some','any','two']};
const examples={abroad:[['After leaving her home country, she went ____ to study in Canada.','她离开祖国，前往加拿大留学。'],['My brother lives ____, so we must cross a border to visit him.','我的兄弟住在国外，所以我们探望他必须越过国境。'],['The company will expand ____ by opening its first office outside its home country.','这家公司将在本国以外开设首个办事处，从而向国外扩展业务。']],a:[['She bought ____ notebook, mentioning it for the first time.','她买了一个笔记本，这是第一次提到它。'],['We need ____ volunteer, but no particular person has been chosen.','我们需要一名志愿者，但还没有选定某个人。'],['He ordered ____ sandwich, without specifying which one he wanted.','他点了一个三明治，没有说明具体想要哪一个。']]};
const raw=item=>({id:item.id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:item.pos,meaning:item.meaning,contexts:examples[item.id].map(([cloze,translation])=>({cloze,translation})),distractors:item.id==='a'?['the','some','two']:['very','quite','rather'],collocations:[]}});
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-reference-runner-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-reference-runner-'));fs.rmSync(root,{recursive:true,force:true});});return {root,runDir:path.join(root,'.local/reference'),ledgerFile:path.join(root,'.local/shared-usd.json'),key:'fixture-value',publishedWords:{},full:true,unlimited:true,concurrency:1,maxRequests:50,maxTokens:1000000,limit:20,timeoutMs:3000};}
function mockTransport({delay=0}={}){
 const calls=[];let active=0,peak=0;const fetch=async(url,init)=>{active++;peak=Math.max(peak,active);try{
  assert.equal(url,'https://api.openai.com/v1/chat/completions');const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content);calls.push(body);if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  const value=payload.words?{entries:payload.words.map(word=>raw(word.id==='a'?article:abroad))}:{rows:payload.rows.map(row=>({id:row.id,chosen:[row.choices.find(choice=>['a','abroad'].includes(choice.word)).id],reason:''}))};
  return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});
 }finally{active--;}};return {calls,fetch,get peak(){return peak;}};
}

test('adapter keeps per-ID banks, family metadata and source-backed dependencies separate',()=>{
 const input=[abroad,article],adapter=createReferenceAdapter(input,{references}),advBank=adapter.buildCandidateBank([abroad],{seed:'adv'}),artBank=adapter.buildCandidateBank([article],{seed:'art'});
 assert(advBank.every(ref=>ref.pos==='adv.'&&ref.status==='reference'));assert.deepEqual(new Set(artBank.map(ref=>ref.pos)),new Set(['art.','det.','num.']));
 const entries=[adapter.normalizeBatch({entries:[raw(abroad)]},[abroad],{candidateBank:advBank})[0],adapter.normalizeBatch({entries:[raw(article)]},[article],{candidateBank:artBank})[0]];
 for(const entry of entries){const check=adapter.checkReadyDraft(entry,{publishedWords:{},batchEntries:entries});assert.equal(check.ok,true,check.errors.join(';'));assert.equal(check.dependenciesPending.length,3);assert.equal(check.publicationApproved,false);assert.equal(check.requiresClosure,true);}
 assert.equal(adapter.checkReadyDraft(entries[0]).dependencyOnly,true);assert.equal(adapter.checkReadyDraft(entries[1]).dependencyOnly,false);
 const review=adapter.prepareCompactReview(entries,{publishedWords:{},seed:'union'});assert.equal(review.manifest.entryMetadata.length,2);assert(review.manifest.entryMetadata.every(check=>check.candidateSources.length===3));
 const messages=adapter.compactGenerationMessages([article],{candidateBank:artBank});assert.equal(JSON.parse(messages[1].content).words[0].candidateFamily,'determiner-slot');
 const detached=adapter.candidateBankFor('abroad');detached[0].meaning='changed';assert.notEqual(adapter.candidateBankFor('abroad')[0].meaning,'changed');
});

test('adapter hash binds reference content, target provenance and its own source',()=>{
 const first=createReferenceAdapter([abroad],{references}),again=createReferenceAdapter([abroad],{references});assert.equal(first.hash,again.hash);assert.equal(first.sourceHash,REFERENCE_ADAPTER_SOURCE_HASH);assert.equal(first.referenceProtocolHash,REFERENCE_PROTOCOL_HASH);assert.match(first.hash,/^[a-f0-9]{64}$/);
 const changed=structuredClone(references);changed[0].sourceRefs[0].entryId='different-source-row';assert.notEqual(createReferenceAdapter([abroad],{references:changed}).hash,first.hash);
 assert.notEqual(createReferenceAdapter([{...abroad,dependencyOnly:false}],{references}).hash,first.hash);
 const mutable=structuredClone(references),adapter=createReferenceAdapter([abroad],{references:mutable});mutable[0].meaning='mutated';assert.equal(adapter.hash,first.hash);assert(!adapter.buildCandidateBank([abroad]).some(ref=>ref.meaning==='mutated'));
 const forged=adapter.buildCandidateBank([abroad]);forged[0].meaning='被替换的释义';assert.throws(()=>adapter.compactGenerationMessages([abroad],{candidateBank:forged}),/固定来源/);
});

test('mock generation and compact review persist draft-only QA with pending dependency provenance',{timeout:10000},async t=>{
 const x=fixture(t),mock=mockTransport(),state=await runReferenceVocabulary([abroad],{...x,references,fetch:mock.fetch});
 assert.equal(mock.calls.length,2);assert.equal(state.accepted.length,1);assert.equal(state.candidateBankKind,'source-reference');assert.equal(state.requiresClosure,true);assert.equal(state.publicationApproved,false);
 const check=state.records['1'].localChecks[0];assert.equal(check.dependenciesPending.length,3);assert.equal(check.dependencyOnly,true);assert.equal(check.candidateSources[0].status,'reference');assert.equal(check.sourceRefs[0].entryId,'source-abroad');
 assert.equal(state.accepted[0].entry.status,'draft');assert.equal(state.records['1'].verdict.requiresClosure,true);assert.equal(state.records['1'].verdict.publicationApproved,false);
 const payload=JSON.parse(mock.calls[0].messages[1].content);assert.equal(payload.bankIsPublished,false);assert(payload.bank.every(ref=>ref.status==='reference'));assert(!JSON.stringify(mock.calls[1].messages).match(/[\u3400-\u9fff]/u));
 const saved=fs.readFileSync(path.join(x.runDir,'state.json'),'utf8');assert(!saved.includes(x.key));assert(saved.includes('complete-entry-missing'));
});

test('two concurrent target banks never mix the adverb and determiner families',{timeout:10000},async t=>{
 const x=fixture(t),mock=mockTransport({delay:5}),state=await runReferenceVocabulary([abroad,article],{...x,references,concurrency:5,fetch:mock.fetch});
 assert.equal(mock.calls.length,4);assert.equal(mock.peak,2);assert.equal(state.accepted.length,2);
 for(const record of Object.values(state.records)){const check=record.localChecks[0];assert.equal(check.ok,true);assert.equal(check.dependenciesPending.length,3);if(check.entryId==='a')assert.deepEqual(new Set(check.compatibility.map(value=>value.candidatePos)),new Set(['art.','det.','num.']));else assert(check.compatibility.every(value=>value.candidatePos==='adv.'));}
});

test('resume rebuilds its bank before reusing a saved generation and cannot reuse the old primary protocol',{timeout:10000},async t=>{
 const x=fixture(t),mock=mockTransport();let state=await runReferenceVocabulary([abroad],{...x,references,maxRequests:1,fetch:mock.fetch});assert.equal(mock.calls.length,1);assert.match(state.lastRun.stopped,/请求次数/);
 state=await runReferenceVocabulary([abroad],{...x,references,resume:true,fetch:mock.fetch});assert.equal(mock.calls.length,2);assert.equal(state.accepted.length,1);assert.equal(mock.calls.filter(body=>body.response_format.json_schema.name==='vocabulary_batch').length,1);
 await runReferenceVocabulary([abroad],{...x,references,resume:true,fetch:()=>assert.fail('no repeated paid mock')});assert.equal(mock.calls.length,2);
 const changed=structuredClone(references);changed[0].meaning='格外';await assert.rejects(runReferenceVocabulary([abroad],{...x,references:changed,resume:true,fetch:()=>assert.fail('changed source cannot dispatch')}),/协议|输入/);
 await assert.rejects(runOpenaiVocabulary([abroad],{...x,resume:true,fetch:()=>assert.fail('ordinary protocol cannot reuse reference state')}),/协议|输入/);
});

test('the caller must explicitly select the shared ledger and cannot replace this protocol adapter',async()=>{
 await assert.rejects(runReferenceVocabulary([abroad],{references,fetch:()=>assert.fail('no explicit run/ledger')}),/runDir/);
 await assert.rejects(runReferenceVocabulary([abroad],{references,runDir:'unused',ledgerFile:'unused',protocolAdapter:{},fetch:()=>assert.fail('no override')}),/覆盖/);
 assert.throws(()=>createReferenceAdapter([abroad,abroad],{references}),/重复/);
 assert.throws(()=>createReferenceAdapter([abroad],{references:references.map(ref=>({...ref,status:'published'}))}),/reference/);
});

test('reference CLI delegates full-run budget flags, defaults to singleton batches and validates the official model/endpoint',async()=>{
 const argv=['--input','plan.json','--references','refs.json','--run-dir','run','--ledger','ledger','--full','--no-cost-cap','--concurrency','5','--resume'];
 const args=parseReferenceArgs(argv);assert.equal(args.referencesFile,'refs.json');assert.equal(args.batchSize,1);assert.equal(args.concurrency,5);assert.equal(args.limit,20000);assert.equal(args.maxRequests,50000);assert.equal(args.maxTokens,200000000);assert.equal(args.unlimited,true);assert.equal(args.maxUsd,undefined);assert.equal(args.resume,true);
 assert.equal(parseReferenceArgs(['--input','plan.json','--batch-size','2']).batchSize,2);
 assert.throws(()=>parseReferenceArgs(['--input','plan.json','--references']),/缺值/);
 assert.throws(()=>parseReferenceArgs([...argv,'--references','second.json']),/重复/);
 const env={WORDTRAIL_AI_PROVIDER:'openai',WORDTRAIL_AI_KEY:'fixture-only'};
 await assert.rejects(main(argv,{...env,WORDTRAIL_AI_MODEL:'unpriced-model'}),/模型/);
 await assert.rejects(main(argv,{...env,WORDTRAIL_AI_URL:'https://unapproved.invalid/chat'}),/官方API/);
});
