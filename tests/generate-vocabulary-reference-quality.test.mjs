import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createReferenceQualityAdapter,runReferenceQualityVocabulary,REFERENCE_QUALITY_SOURCE_HASH} from '../scripts/generate-vocabulary-reference-quality.mjs';
import {createReferenceAdapter,runReferenceVocabulary} from '../scripts/generate-vocabulary-reference.mjs';
import {createQualityAdapter,QUALITY_PROTOCOL_HASH,QUALITY_GENERATION_PROMPT,QUALITY_REVIEW_PROMPT} from '../scripts/vocabulary-quality-protocol.mjs';
import {runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';

const source=id=>[{sourceId:'fixture-source',scopeId:'fixture',entryId:'row-'+id}];
const candidate=(id,pos,meaning)=>({id,word:id,pos,meaning,status:'reference',sourceRefs:source(id)});
const references=[candidate('very','adv.','非常'),candidate('quite','adv.','相当'),candidate('rather','adv.','颇为'),candidate('often','adv.','经常')];
const item={id:'abroad',word:'abroad',pos:'adv.',meaning:'在国外',sourceRefs:source('abroad'),candidateIds:['very','quite','rather','often'],dependencyOnly:true};
const raw={entries:[{id:'abroad',phonetic:{us:'/əˈbrɔd/',uk:'/əˈbrɔːd/'},forms:[],sense:{pos:'adv.',meaning:'在国外',contexts:[{cloze:'After leaving her home country, she went ____ to study in Canada.',translation:'她离开祖国，前往加拿大留学。'},{cloze:'My brother lives ____, so we must cross a border to visit him.',translation:'我的兄弟住在国外，所以我们探望他必须越过国境。'},{cloze:'The company will expand ____ by opening its first office outside its home country.',translation:'这家公司将在本国以外开设首个办事处，从而向国外扩展业务。'}],distractors:['very','quite','rather'],collocations:[]}}]};
function prepared(){const adapter=createReferenceQualityAdapter([item],{references}),bank=adapter.buildCandidateBank([item]),entries=adapter.normalizeBatch(raw,[item],{candidateBank:bank}),review=adapter.prepareCompactReview(entries,{publishedWords:{},seed:'reference-quality'});return {adapter,bank,entries,...review};}
const response=manifest=>({rows:manifest.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.id===row.expectedChoiceId),defect:'none',reason:''}))});

test('wrapper keeps genuine reference banks and appends frozen quality generation instructions',()=>{
 const value=prepared(),messages=value.adapter.compactGenerationMessages([item],{candidateBank:value.bank}),payload=JSON.parse(messages[1].content);
 assert(messages[0].content.includes(QUALITY_GENERATION_PROMPT));assert.equal(payload.bankIsPublished,false);assert(payload.bank.every(ref=>ref.status==='reference'));
 assert(value.bank.every(ref=>ref.contexts===undefined));assert.equal(value.adapter.kind,'source-reference-quality');assert.equal(value.adapter.requiresClosure,true);
 const check=value.adapter.checkReadyDraft(value.entries[0],{publishedWords:{},candidateBank:value.bank});assert.equal(check.ok,true);assert.equal(check.dependenciesPending.length,3);assert.equal(check.dependencyOnly,true);assert.equal(check.publicationApproved,false);assert.equal(check.adapterHash,value.adapter.hash);
});

test('fits review preserves exact reference option order and a complete source manifest without invoking published readiness',()=>{
 const value=prepared(),ordinary=createReferenceAdapter([item],{references}),bank=ordinary.buildCandidateBank([item]),entries=ordinary.normalizeBatch(raw,[item],{candidateBank:bank}),original=ordinary.prepareCompactReview(entries,{publishedWords:{},seed:'reference-quality'});
 assert.equal(value.messages[0].content,QUALITY_REVIEW_PROMPT);assert.deepEqual(JSON.parse(value.messages[1].content),JSON.parse(original.messages[1].content));
 assert(!/[\u3400-\u9fff]/u.test(JSON.stringify(value.messages)));assert(!JSON.stringify(value.messages).includes('sourceRefs'));assert(!JSON.stringify(value.messages).includes('expectedChoiceId'));
 assert.deepEqual(value.manifest.referenceManifest,original.manifest);assert.equal(value.manifest.entryMetadata[0].candidateSources[0].status,'reference');assert.equal(value.manifest.entryMetadata[0].dependenciesPending.length,3);
 assert.equal(value.adapter.compactReviewSchema().properties.rows.items.properties.fits.minItems,4);assert.equal(value.protocolHash,value.adapter.hash);assert.equal(value.manifest.protocolHash,QUALITY_PROTOCOL_HASH);
});

test('independent fits parsing retains reference dependencies and blocks multi/zero/wrong/unassessed results',()=>{
 const value=prepared(),passed=value.adapter.parseCompactReview(response(value.manifest),value.manifest);
 assert.equal(passed.ok,true);assert.equal(passed.requiresClosure,true);assert.equal(passed.requiresHumanReview,true);assert.equal(passed.dependenciesPending.length,3);assert.equal(passed.entryMetadata[0].candidateSources.length,3);assert.equal(passed.publicationApproved,false);assert.equal(passed.protocolHash,value.adapter.hash);
 for(const mutate of [row=>row.fits=[true,true,true,true],row=>row.fits=[false,false,false,false],row=>row.fits=row.fits.map(value=>!value),row=>{row.defect='unassessed';row.reason='A choice could not be assessed reliably.';}]){const answer=response(value.manifest);mutate(answer.rows[0]);assert.equal(value.adapter.parseCompactReview(answer,value.manifest).ok,false);}
 for(const mutate of [answer=>answer.rows.pop(),answer=>answer.rows[0].fits=[true],answer=>answer.rows[0].reason='This is fine.',answer=>{answer.rows[0].chosen=['old-format'];delete answer.rows[0].fits;}]){const answer=response(value.manifest);mutate(answer);assert.throws(()=>value.adapter.parseCompactReview(answer,value.manifest));}
});

test('source/metadata and old reference or published-quality manifests cannot mix',()=>{
 const value=prepared(),old=createReferenceAdapter([item],{references});assert.notEqual(value.adapter.hash,old.hash);assert.notEqual(value.adapter.hash,createQualityAdapter().hash);assert.equal(value.adapter.sourceHash,REFERENCE_QUALITY_SOURCE_HASH);
 const changed=structuredClone(references);changed[0].sourceRefs[0].entryId='changed-source';assert.notEqual(createReferenceQualityAdapter([item],{references:changed}).hash,value.adapter.hash);
 for(const mutate of [manifest=>manifest.wrapperHash='old',manifest=>manifest.referenceAdapterHash='old',manifest=>manifest.referenceProtocolHash='old',manifest=>manifest.referenceManifestHash='old',manifest=>manifest.entryMetadata[0].dependenciesPending=[],manifest=>manifest.referenceManifest.rows[0].choices.reverse()]){const manifest=structuredClone(value.manifest);mutate(manifest);assert.throws(()=>value.adapter.parseCompactReview(response(value.manifest),manifest));}
 const oldBank=old.buildCandidateBank([item]),oldEntries=old.normalizeBatch(raw,[item],{candidateBank:oldBank}),oldReview=old.prepareCompactReview(oldEntries,{publishedWords:{}});assert.throws(()=>value.adapter.parseCompactReview(response(value.manifest),oldReview.manifest));
});

test('closed-class determiner family keeps art/det/num true POS and remains dependency-pending',()=>{
 const refs=[candidate('the','art.','定冠词'),candidate('some','det.','一些'),candidate('any','det.','任何'),candidate('two','num.','二')],target={id:'a',word:'a',pos:'art.',meaning:'一个',sourceRefs:source('a'),candidateFamily:'determiner-slot'};
 const value={entries:[{id:'a',phonetic:{us:'/ə/',uk:'/ə/'},forms:[],sense:{pos:'art.',meaning:'一个',contexts:[{cloze:'She bought ____ notebook, mentioning it for the first time.',translation:'她买了一个笔记本，这是第一次提到它。'},{cloze:'We need ____ volunteer, but no particular person has been chosen.',translation:'我们需要一名志愿者，但还没有选定某个人。'},{cloze:'He ordered ____ sandwich, without specifying which one he wanted.',translation:'他点了一个三明治，没有说明具体想要哪一个。'}],distractors:['the','some','two'],collocations:[]}}]};
 const adapter=createReferenceQualityAdapter([target],{references:refs}),bank=adapter.buildCandidateBank([target]),entries=adapter.normalizeBatch(value,[target],{candidateBank:bank}),review=adapter.prepareCompactReview(entries,{publishedWords:{}}),verdict=adapter.parseCompactReview(response(review.manifest),review.manifest);
 assert.deepEqual(new Set(review.manifest.entryMetadata[0].compatibility.map(ref=>ref.candidatePos)),new Set(['art.','det.','num.']));assert.equal(verdict.dependenciesPending.length,3);assert.equal(verdict.publicationApproved,false);assert.equal(verdict.requiresClosure,true);
});

test('mock runner saves fits evidence with reference provenance and refuses old adapter state reuse',{timeout:10000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-ref-quality-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-ref-quality-'));fs.rmSync(root,{recursive:true,force:true});});
 const calls=[],fetch=async(url,init)=>{const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content);calls.push(body);const value=payload.words?raw:{rows:payload.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.word==='abroad'),defect:'none',reason:''}))};return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});};
 const options={root,runDir:path.join(root,'.local/reference-quality'),ledgerFile:path.join(root,'.local/shared-ledger.json'),publishedWords:{},references,key:'fixture-only',full:true,unlimited:true,maxRequests:20,maxTokens:100000,fetch};
 const state=await runReferenceQualityVocabulary([item],options);assert.equal(calls.length,2);assert.equal(state.accepted.length,1);assert.equal(state.accepted[0].entry.status,'draft');assert.equal(state.candidateBankKind,'source-reference-quality');assert.equal(state.requiresClosure,true);assert.equal(state.records['1'].reviewResponse.rows[0].fits.length,4);assert.equal(state.records['1'].verdict.dependenciesPending.length,3);assert.equal(state.publicationApproved,false);
 await runReferenceQualityVocabulary([item],{...options,resume:true,fetch:()=>assert.fail('no repeated mock payment')});
 await assert.rejects(runReferenceVocabulary([item],{...options,resume:true,fetch:()=>assert.fail('old reference protocol cannot dispatch')}),/协议|输入/);
 await assert.rejects(runOpenaiVocabulary([item],{...options,resume:true,protocolAdapter:createQualityAdapter(),fetch:()=>assert.fail('published-quality cannot reuse source-reference state')}),/协议|输入/);
 const saved=fs.readFileSync(path.join(options.runDir,'state.json'),'utf8');assert(!saved.includes(options.key));assert(saved.includes('sourceRefs'));assert(saved.includes('requiresClosure'));
});

test('run wrapper never chooses a private ledger or enables unrequested budget flags',async()=>{
 await assert.rejects(runReferenceQualityVocabulary([item],{references,fetch:()=>assert.fail('explicit ledger required')}),/ledgerFile/);
 await assert.rejects(runReferenceQualityVocabulary([item],{references,runDir:'unused',ledgerFile:'unused',protocolAdapter:{},fetch:()=>assert.fail('override forbidden')}),/覆盖/);
});
