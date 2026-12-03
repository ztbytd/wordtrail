import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import * as base from '../scripts/vocabulary-batch-protocol.mjs';
import {runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {createQualityAdapter,QUALITY_PROTOCOL_VERSION,QUALITY_PROTOCOL_HASH,QUALITY_BASE_SOURCE_HASH,QUALITY_ADAPTER_SOURCE_HASH,QUALITY_GENERATION_PROMPT,QUALITY_REVIEW_PROMPT} from '../scripts/vocabulary-quality-protocol.mjs';

const publishedBase={contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce']};
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{...publishedBase,id,word:id,pos:'v.',meaning}]));
const item={id:'adjust',word:'adjust',pos:'v.',meaning:'调整',hint:'v. 调整'};
const raw={entries:[{id:'adjust',phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:['adjusts','adjusted','adjusting'],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:[]}}]};
function prepared(){const adapter=createQualityAdapter(),bank=adapter.buildCandidateBank([item],{publishedWords:words}),entries=adapter.normalizeBatch(raw,[item],{publishedWords:words,candidateBank:bank});return adapter.prepareCompactReview(entries,{publishedWords:words,seed:'quality-fixed'});}
const response=manifest=>({rows:manifest.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.id===row.expectedChoiceId),defect:'none',reason:''}))});

test('adapter keeps published candidate/entry checks and adds two independent generation constraints',()=>{
 const adapter=createQualityAdapter(),bank=adapter.buildCandidateBank([item],{publishedWords:words}),messages=adapter.compactGenerationMessages([item],{publishedWords:words,candidateBank:bank});
 for(const name of ['buildCandidateBank','compactGenerationSchema','normalizeBatch','checkReadyDraft'])assert.equal(adapter[name],base[name]);
 assert(messages[0].content.includes(QUALITY_GENERATION_PROMPT));assert.match(QUALITY_GENERATION_PROMPT,/TWO independent English constraints/);assert.match(QUALITY_GENERATION_PROMPT,/generic reaction/);
 assert.equal(adapter.kind,'quality-published-bank');assert.equal(adapter.candidateBankKind,'published');assert.equal(adapter.requiresClosure,false);assert.equal(adapter.publicationApproved,false);
});

test('quality prompts balance less-likely exact readings against invented missing phrases and story',()=>{
 assert.match(QUALITY_REVIEW_PROMPT,/Less likely is not the same as wrong/);assert.match(QUALITY_REVIEW_PROMPT,/Most likely is not the same as only acceptable/);
 assert.match(QUALITY_REVIEW_PROMPT,/each exact word/);assert.match(QUALITY_REVIEW_PROMPT,/Do not insert missing headwords/);
 assert.match(QUALITY_REVIEW_PROMPT,/archive as archived billing records/);assert.match(QUALITY_REVIEW_PROMPT,/section as section of food/);assert.match(QUALITY_REVIEW_PROMPT,/request as funding request/);
 assert.match(QUALITY_REVIEW_PROMPT,/rare technical senses/);assert.match(QUALITY_REVIEW_PROMPT,/style preferences/);
});

test('fits schema is four explicit booleans and its returned copy cannot mutate the contract',()=>{
 const adapter=createQualityAdapter(),schema=adapter.compactReviewSchema(),row=schema.properties.rows.items;
 assert.deepEqual(row.required,['id','fits','defect','reason']);assert.equal(row.properties.fits.minItems,4);assert.equal(row.properties.fits.maxItems,4);assert.equal(row.properties.fits.items.type,'boolean');assert.deepEqual(row.properties.defect.enum,['none','language','unassessed']);
 row.properties.fits.minItems=1;assert.equal(adapter.compactReviewSchema().properties.rows.items.properties.fits.minItems,4);
});

test('independent manifests preserve unlabelled option order, hide Chinese and bind both sources',()=>{
 const value=prepared(),payload=JSON.parse(value.messages[1].content),adapter=createQualityAdapter();
 assert.equal(value.manifest.version,QUALITY_PROTOCOL_VERSION);assert.equal(value.manifest.protocolHash,QUALITY_PROTOCOL_HASH);assert.notEqual(QUALITY_PROTOCOL_HASH,base.COMPACT_PROTOCOL_HASH);assert.equal(adapter.hash,QUALITY_PROTOCOL_HASH);
 assert.equal(value.manifest.baseSourceHash,QUALITY_BASE_SOURCE_HASH);assert.equal(value.manifest.sourceHash,QUALITY_ADAPTER_SOURCE_HASH);
 const digest=file=>createHash('sha256').update(fs.readFileSync(new URL(file,import.meta.url))).digest('hex');
 assert.equal(QUALITY_BASE_SOURCE_HASH,digest('../scripts/vocabulary-batch-protocol.mjs'));assert.equal(QUALITY_ADAPTER_SOURCE_HASH,digest('../scripts/vocabulary-quality-protocol.mjs'));
 assert(!/[\u3400-\u9fff]/u.test(JSON.stringify(value.messages)));assert(!JSON.stringify(payload).includes('expectedChoiceId'));
 for(const row of payload.rows){const local=value.manifest.rows.find(value=>value.id===row.id);assert.deepEqual(row.choices.map(choice=>choice.id),local.choices.map(choice=>choice.id));}
 assert.equal(adapter.parseCompactReview(response(value.manifest),value.manifest).ok,true);
 assert.throws(()=>base.parseCompactReview({rows:[]},value.manifest),/manifest/);
});

test('local fit mapping hard-fails multi/zero/wrong answers independently of model defect claims',()=>{
 const value=prepared(),answer=response(value.manifest),[a,b,c]=value.manifest.rows;
 answer.rows[0].fits=a.choices.map(choice=>choice.id===a.expectedChoiceId||choice.id===a.choices.find(choice=>choice.id!==a.expectedChoiceId).id);
 answer.rows[1].fits=[false,false,false,false];answer.rows[2].fits=c.choices.map(choice=>choice.id===c.choices.find(choice=>choice.id!==c.expectedChoiceId).id);
 const result=createQualityAdapter().parseCompactReview(answer,value.manifest);assert.equal(result.ok,false);assert.deepEqual(result.issues.map(issue=>issue.type),['multiple-answers','no-answer','wrong-answer']);assert(result.judgements.every(row=>row.matches===false));assert.equal(result.humanReviewed,false);assert.equal(result.publicationApproved,false);
});

test('defect none requires empty reason and language/unassessed always block even a single correct fit',()=>{
 const value=prepared(),adapter=createQualityAdapter();
 for(const defect of ['language','unassessed']){const answer=response(value.manifest);answer.rows[0].defect=defect;answer.rows[0].reason='A definite problem or unresolved choice remains.';const result=adapter.parseCompactReview(answer,value.manifest);assert.equal(result.ok,false);assert(result.issues.some(issue=>issue.type===defect));assert.equal(result.judgements[0].matches,false);}
 for(const [defect,reason] of [['none','This is fine.'],['none',' '],['language',''],['unassessed','   '],['unknown','Explanation.']]){const answer=response(value.manifest);Object.assign(answer.rows[0],{defect,reason});assert.throws(()=>adapter.parseCompactReview(answer,value.manifest));}
});

test('review parser rejects omissions, duplicate rows, malformed bool vectors and incompatible manifests',()=>{
 const value=prepared(),adapter=createQualityAdapter();
 const mutations=[answer=>answer.rows.pop(),answer=>answer.rows.push(answer.rows[0]),answer=>answer.rows[1].id=answer.rows[0].id,answer=>answer.rows[0].id='unknown',answer=>answer.rows[0].fits=[true],answer=>answer.rows[0].fits=[true,false,false,false,true],answer=>answer.rows[0].fits=[1,false,false,false],answer=>answer.rows[0].fits=Array(4),answer=>answer.rows[0].chosen=['invented'],answer=>{answer.rows[0].defect='language';answer.rows[0].reason='x'.repeat(121);}];
 for(const mutate of mutations){const answer=response(value.manifest);mutate(answer);assert.throws(()=>adapter.parseCompactReview(answer,value.manifest));}
 for(const field of ['protocolHash','baseSourceHash','sourceHash','baseProtocolHash'])assert.throws(()=>adapter.parseCompactReview(response(value.manifest),{...value.manifest,[field]:'stale'}),/manifest/);
});

test('seven risky sample sentences remain exact input, with protocol-only synthetic fit signals rather than semantic gold labels',()=>{
 // These are disputed review risks, NOT assertions that every alternative is
 // ordinary English. Synthetic vectors exercise mapping and hard rejection.
 const risks=[
  ["The team's ____ continued: it fell from first place to last over three seasons.",['grant','decline','fantasy','alarm']],
  ["Our electricity ____ shows how much we owe for last month's usage.",['contract','bill','archive','grant']],
  ["The plumber sent a ____ requesting payment for yesterday's pipe repairs.",['archive','grant','bill','contract']],
  ['Toast the ____ until its soft surface turns golden and crisp.',['bread','theory','section','application']],
  ['To cover its budget ____, the city borrowed money to pay its bills.',['deficit','request','function','access']],
  ['The company reported a ____ because its expenses were higher than its income.',['function','access','request','deficit']],
  ['Spending exceeded revenue, leaving the government with a large budget ____.',['request','function','deficit','access']]
 ];
 const manifest={...prepared().manifest,rows:risks.map(([cloze,choices],i)=>({id:'risk-'+i,entryId:'fixture-'+i,senseId:'fixture-'+i,context:1,entryHash:'fixture-only',cloze,expectedChoiceId:'risk-'+i+'-0',choices:choices.map((word,j)=>({id:'risk-'+i+'-'+j,senseId:word,word}))}))};
 for(const [index,row] of manifest.rows.entries())assert.equal(row.cloze,risks[index][0]);
 const answer={rows:manifest.rows.map(row=>({id:row.id,fits:[true,true,false,false],defect:'none',reason:''}))},result=createQualityAdapter().parseCompactReview(answer,manifest);
 assert.equal(result.issues.length,7);assert(result.issues.every(issue=>issue.type==='multiple-answers'));
});

test('mock runner uses fits-only review, persists the new hash and refuses old-v2 state reuse',{timeout:10000},async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-quality-adapter-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-quality-adapter-'));fs.rmSync(root,{recursive:true,force:true});});
 const calls=[],fetch=async(url,init)=>{const body=JSON.parse(init.body);calls.push(body);const payload=JSON.parse(body.messages[1].content),answer=payload.words?raw:{rows:payload.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.word==='adjust'),defect:'none',reason:''}))};return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});};
 const options={root,runDir:path.join(root,'.local/quality'),ledgerFile:path.join(root,'.local/ledger.json'),key:'fixture-only',publishedWords:words,maxUsd:.2,maxRequests:8,maxTokens:100000};
 const state=await runOpenaiVocabulary([item],{...options,protocolAdapter:createQualityAdapter(),fetch});assert.equal(calls.length,2);assert.equal(state.accepted.length,1);assert.equal(state.protocolHash,QUALITY_PROTOCOL_HASH);assert.equal(state.accepted[0].entry.status,'draft');assert.equal(state.publicationApproved,false);assert(state.records['1'].reviewResponse.rows.every(row=>row.fits.length===4&&row.reason===''));
 await assert.rejects(runOpenaiVocabulary([item],{...options,resume:true,fetch:()=>assert.fail('old protocol must not dispatch')}),/协议|输入/);
});
