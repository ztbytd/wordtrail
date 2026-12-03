import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {prepareVocabularyCloseout,savedGenerationEntries,main} from '../scripts/prepare-vocabulary-closeout.mjs';
import {productionChunkFingerprint} from '../scripts/export-vocabulary-production.mjs';
import * as base from '../scripts/vocabulary-batch-protocol.mjs';
import {createQualityAdapter} from '../scripts/vocabulary-quality-protocol.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const jsonHash=value=>sha(JSON.stringify(value));
const oldPipeline=jsonHash(['compact-batch-v1',fs.readFileSync(new URL('../scripts/vocabulary-batch-protocol.mjs',import.meta.url),'utf8')]);
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const raw=id=>({id,phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:['adjusts','adjusted','adjusting'],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:[]}});
function fixture({quality=false}={}){
 const item={id:'adjust',word:'adjust',pos:'v.',meaning:'调整',hint:'v. 调整',sourceRefs:[{scopeId:'fixture',sourceId:'original',entryId:'source-adjust'}]},items=[item],adapter=quality?createQualityAdapter():base;
 const bank=adapter.buildCandidateBank(items,{publishedWords:words}),[entry]=adapter.normalizeBatch({entries:[raw(item.id)]},items,{publishedWords:words,candidateBank:bank}),prepared=adapter.prepareCompactReview([entry],{publishedWords:words,seed:'closeout-fixture'});
 const response={rows:prepared.manifest.rows.map(row=>quality?{id:row.id,fits:row.choices.map(choice=>choice.id===row.expectedChoiceId),defect:'none',reason:''}:{id:row.id,chosen:[row.expectedChoiceId],reason:''})};
 const record={ids:[item.id],status:'complete',phase:'review',generateResponse:{entries:[raw(item.id)]},generateRawResponse:{finishReason:'stop',content:JSON.stringify({entries:[raw(item.id)]})},normalizedEntries:[entry],preparedReview:prepared,reviewResponse:response,verdict:adapter.parseCompactReview(response,prepared.manifest),localChecks:[{entryId:entry.id,entryHash:entryHash(entry),errors:[],warnings:[]}]};
 const state={kind:'compact-openai-vocabulary',protocolHash:quality?adapter.hash:oldPipeline,fingerprint:productionChunkFingerprint(items,words,{pipelineHash:quality?adapter.hash:oldPipeline}),records:{'1':record},accepted:[{entry,entryHash:entryHash(entry)}],rejected:[]},manifest={items,chunkSize:25},summary={manifestHash:jsonHash(items),accepted:1,rejected:0,processed:1,chunks:{'0001':{status:'complete'}}};
 const options={manifest,summary,publishedWords:words,canonicalDrafts:[{entry,file:'content/drafts/original.json'}]};
 const plan=()=>prepareVocabularyCloseout({...options,states:{'0001':{state,sourcePath:'.local/job/primary-0001/state.json',sourceSha256:jsonHash(state)}}});
 return {item,entry,record,state,options,plan,response};
}
function noSavedDraft(x){x.options.canonicalDrafts=[];x.state.accepted=[];x.state.rejected=[];x.record.normalizedEntries=[];delete x.record.generateResponse;delete x.record.generateRawResponse;delete x.record.reviewResponse;delete x.record.reviewRawResponse;delete x.record.preparedReview;}
const inQueue=(plan,name)=>plan.queues[name].items;

test('complete paid raw review is reused without rewriting state, content, accounting or human evidence',()=>{
 const x=fixture(),stateBefore=JSON.stringify(x.state),entryBefore=JSON.stringify(x.entry);
 x.record.reviewRawResponse={content:JSON.stringify(x.response),finishReason:'length'};delete x.record.reviewResponse;
 const original=JSON.stringify(x.state),plan=x.plan();assert.equal(plan.retained.length,1);assert.equal(plan.retained[0].paidReview.origin,'reviewRawResponse.content');assert.equal(plan.retained[0].paidReview.reusedOffline,true);
 assert.equal(plan.counts.completedTargets,1);assert.equal(plan.counts.generationMissing,0);assert.equal(plan.publicationApproved,false);assert.equal(plan.retained[0].humanReviewed,false);assert.equal(plan.retained[0].machineAcceptanceNotHumanApproval,true);assert.deepEqual(plan.originalSummaryCounters,{accepted:1,rejected:0,processed:1});
 assert.equal(JSON.stringify(x.state),original);assert.equal(JSON.stringify(x.entry),entryBefore);assert.notEqual(stateBefore,original);
 assert.equal(plan.retained[0].originalStateSHA,jsonHash(x.state));assert.deepEqual(plan.retained[0].input,x.item);assert.deepEqual(plan.retained[0].sourceRefs,x.item.sourceRefs);
});

test('old positive/style explanations are warnings; unclassified v2 language is adjudication, never automatic paid repair',()=>{
 for(const reason of ['The sentence is grammatically correct and natural.','Bad style.']){const x=fixture();x.response.rows[0].reason=reason;const plan=x.plan();assert.equal(plan.retained.length,1);assert.deepEqual(plan.retained[0].offlineWarnings,[reason]);assert.equal(plan.counts.repairExisting,0);}
 const x=fixture();x.response.rows[0].reason='The verb collocation may be unusual in ordinary speech.';let plan=x.plan();assert.equal(inQueue(plan,'adjudicateLanguage').length,1);assert.equal(plan.counts.repairExisting,0);
 x.response.rows[0].reason='I cannot assess this sentence.';plan=x.plan();assert.equal(inQueue(plan,'reviewExisting').length,1);assert.equal(plan.counts.repairExisting,0);
});

function withAdjudication({classification='affirmative-explanation',disposition='editorial-warning'}={}){
 const x=fixture();x.response.rows[0].reason='The stated facts make this the appropriate completion.';
 const row=x.record.preparedReview.manifest.rows[0],decision={entryId:x.entry.id,entryHash:entryHash(x.entry),rowId:row.id,sourceStateSHA:jsonHash(x.state),reason:x.response.rows[0].reason,classification,disposition,reviewed:true,comment:'Offline agent finding only.',originalIssueType:'language',cloze:row.cloze,translation:x.entry.senses[0].contexts[row.context-1].translation,choices:row.choices.map(({id,word})=>({id,word})),expectedChoiceId:row.expectedChoiceId,chosen:x.response.rows[0].chosen};
 x.options.adjudication={kind:'agent-review',humanReviewed:false,rows:[decision]};return {...x,decision};
}
test('explicit offline adjudication reuses paid v2 rows with exact content/state/opaque-choice binding',()=>{
 const x=withAdjudication(),plan=x.plan();assert.equal(plan.counts.retained,1);assert.equal(plan.counts.adjudicateLanguage,0);assert.equal(plan.retained[0].appliedAdjudications.length,1);assert.equal(plan.retained[0].humanReviewed,false);assert.equal(plan.retained[0].publicationApproved,false);
 const defect=withAdjudication({classification:'real-language-defect',disposition:'repair'});defect.decision.comment='The Chinese translation omits the action shown in English.';assert.deepEqual(inQueue(defect.plan(),'repairExisting')[0].issues,[defect.decision.comment]);
 const unassessed=withAdjudication({classification:'review-unassessed',disposition:'review'});assert.equal(unassessed.plan().counts.reviewExisting,1);
 const uncertain=withAdjudication({classification:'uncertain',disposition:'unclassified'});assert.equal(uncertain.plan().counts.adjudicateLanguage,1);
});

test('missing, stale, duplicate and partially bound adjudication never upgrades unclassified paid reasons',()=>{
 const mutations=[x=>delete x.options.adjudication,x=>x.decision.reviewed=false,x=>x.decision.entryHash='stale',x=>x.decision.sourceStateSHA='stale',x=>x.decision.rowId='different',x=>x.decision.reason='Different paid words.',x=>x.decision.expectedChoiceId='other',x=>x.decision.chosen=['other'],x=>x.decision.cloze='Different sentence.',x=>x.decision.choices.reverse(),x=>x.decision.classification='uncertain',x=>x.options.adjudication.rows.push(structuredClone(x.decision))];
 for(const mutate of mutations){const x=withAdjudication();mutate(x);const plan=x.plan();assert.equal(plan.counts.adjudicateLanguage,1);assert.equal(plan.counts.retained,0);assert.equal(plan.counts.repairExisting,0);}
 assert.throws(()=>prepareVocabularyCloseout({...fixture().options,adjudication:{kind:'human-review',rows:[]}}),/agent-review/);
});

test('paid multi, wrong and no-answer judgements are repair work on the unchanged draft',()=>{
 for(const kind of ['multi','wrong','none']){const x=fixture(),manifest=x.record.preparedReview.manifest,first=manifest.rows[0],other=first.choices.find(choice=>choice.id!==first.expectedChoiceId);x.response.rows[0].chosen=kind==='multi'?[first.expectedChoiceId,other.id]:kind==='wrong'?[other.id]:[];x.response.rows[0].reason='This exact substitution does not yield a unique correct answer.';
  const plan=x.plan(),[queued]=inQueue(plan,'repairExisting');assert.equal(inQueue(plan,'repairExisting').length,1);assert.equal(queued.runnable,true);assert.deepEqual(queued.existingEntry,x.entry);assert.equal(queued.originalEntryHash,entryHash(x.entry));assert.equal(plan.counts.generationMissing,0);
 }
});

test('typed quality defects distinguish none, language and unassessed without old reason heuristics',()=>{
 const good=fixture({quality:true});assert.equal(good.plan().retained.length,1);
 const bad=fixture({quality:true});Object.assign(bad.response.rows[0],{defect:'language',reason:'The sentence requires a past participle.'});assert.equal(bad.plan().counts.repairExisting,1);
 const unsure=fixture({quality:true});Object.assign(unsure.response.rows[0],{defect:'unassessed',reason:'The exact word cannot be assessed.'});assert.equal(unsure.plan().counts.reviewExisting,1);
 const malformed=fixture({quality:true});malformed.response.rows[0].reason='It is correct.';assert.equal(malformed.plan().counts.reviewExisting,1);
});

test('existing drafts with incomplete, stale, refused or invalid review need only review',()=>{
 for(const change of [x=>delete x.record.reviewResponse,x=>x.response.rows.pop(),x=>x.record.reviewRawResponse={refusal:'Unable to assess.'},x=>x.entry.senses[0].contexts[0].translation='出发之前，请将这个座位调到合适的高度。']){
  const x=fixture();change(x);const plan=x.plan();assert.equal(plan.counts.reviewExisting,1);assert.equal(plan.counts.generationMissing,0);assert.equal(plan.counts.repairExisting,0);
 }
});

test('complete raw JSON and closed object prefixes are salvaged before considering generation',()=>{
 for(const mode of ['complete','prefix']){const x=fixture(),paid=raw('adjust');noSavedDraft(x);x.record.status='failed';x.record.phase='generate';x.record.generateRawResponse={finishReason:'length',refusal:'Original refusal retained.',content:mode==='complete'?JSON.stringify({entries:[paid]}):'{"entries":['+JSON.stringify(paid)+',{"id":"unfinished"'};
  const plan=x.plan(),[queued]=inQueue(plan,'reviewExisting');assert.equal(plan.counts.generationMissing,0);assert.equal(plan.counts.reviewExisting,1);assert.equal(queued.existingEntry.status,'draft');assert.equal(queued.priorDispatch.generateFinishReason,'length');assert.equal(queued.priorDispatch.generateRefusal,'Original refusal retained.');assert(queued.generationOrigins.some(value=>value.includes(mode==='complete'?'complete-json':'closed-object-prefix')));
  assert.equal(queued.paidEvidence.generateRawContentSHA,sha(Buffer.from(x.record.generateRawResponse.content,'utf8')));assert.equal(queued.paidEvidence.recordPath,'.local/job/primary-0001/state.json#/records/1');
 }
 assert.deepEqual(savedGenerationEntries({generateRawResponse:{content:'{"entries":[{"id":"not-closed"'}}).entries,[]);
});

test('legally structured raw entries with protocol errors are repaired rather than generated again',()=>{
 const x=fixture();noSavedDraft(x);const generated=raw('adjust');generated.sense.distractors=['protect','borrow','unpublished'];x.record.generateRawResponse={content:JSON.stringify({entries:[generated]})};
 const plan=x.plan();assert.equal(plan.counts.generationMissing,0);assert.equal(plan.counts.repairExisting,1);assert(inQueue(plan,'repairExisting')[0].issues.some(issue=>/unpublished|候选|释义/.test(issue)));
 const malformed=fixture();malformed.entry.senses[0].contexts[0].cloze='This invalid sentence has no blank.';assert.equal(malformed.plan().counts.repairExisting,1);
 const badBank=fixture();noSavedDraft(badBank);badBank.item.candidateIds=['protect','borrow','attend','unpublished'];badBank.options.summary.manifestHash=jsonHash(badBank.options.manifest.items);badBank.state.fingerprint=productionChunkFingerprint(badBank.options.manifest.items,words);badBank.record.generateRawResponse={content:JSON.stringify({entries:[raw('adjust')]})};const bankPlan=badBank.plan();assert.equal(bankPlan.counts.generationMissing,0);assert.equal(bankPlan.counts.repairExisting,1);
});

test('generationMissing is limited to pinned targets without any legal draft and preserves uncertain dispatch',()=>{
 const x=fixture();noSavedDraft(x);x.record.status='failed';x.record.phase='generate';const plan=x.plan(),[queued]=inQueue(plan,'generationMissing');assert.equal(plan.counts.generationMissing,1);assert.equal(queued.existingEntry,null);assert.equal(queued.originalEntryHash,null);assert.equal(queued.priorDispatch.uncertain,true);assert.equal(queued.originalStateSHA,jsonHash(x.state));assert.deepEqual(queued.input,x.item);
 const y=fixture();noSavedDraft(y);y.record.generateRawResponse={content:'{"entries":[{"id":"adjust"'};assert.equal(y.plan().counts.generationMissing,1);
});

test('evidence, identity and source-state conflicts are ID-exclusive and never dispatched',()=>{
 for(const change of [x=>x.state.fingerprint='changed',x=>x.state.protocolHash='unknown',x=>x.options.canonicalDrafts.push(x.entry),x=>x.state.rejected.push({entry:x.entry}),x=>x.options.progress={entries:{a:{entryId:'adjust',entryHash:entryHash(x.entry),evidence:{stateSha256:'different'}}}}]){const x=fixture();change(x);const plan=x.plan();assert.equal(plan.counts.conflicts,1);assert.equal(plan.counts.completedTargets,1);for(const name of ['generationMissing','reviewExisting','repairExisting','adjudicateLanguage'])assert.equal(plan.counts[name],0);}
 const x=fixture(),locked=prepareVocabularyCloseout({...x.options,states:{'0001':{locked:true}}});assert.equal(locked.counts.conflicts,1);
 const noSha=prepareVocabularyCloseout({...x.options,states:{'0001':{state:x.state}}});assert.equal(noSha.counts.conflicts,1);
});

test('HTTP-free CLI helper reads completed states only and leaves all input bytes unchanged',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-closeout-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-closeout-'));fs.rmSync(root,{recursive:true,force:true});});
 const x=fixture(),jobDir=path.join(root,'.local/job'),put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');};
 const second={...x.item,id:'alter',word:'alter'};x.options.manifest.items.push(second);x.options.summary.manifestHash=jsonHash(x.options.manifest.items);x.options.summary.chunks['0002']={status:'paused'};
 for(const [file,value] of [['primary-manifest.json',x.options.manifest],['summary.json',x.options.summary],['published-bank.json',{words}],['primary-0001/state.json',x.state]])put(path.join(jobDir,file),value);
 const inactive=path.join(jobDir,'primary-0002/state.json');fs.mkdirSync(path.dirname(inactive),{recursive:true});fs.writeFileSync(inactive,'not JSON; must not be read');put(path.join(root,'content/drafts/original.json'),[x.entry]);
 const tracked=['primary-manifest.json','summary.json','published-bank.json','primary-0001/state.json','primary-0002/state.json'].map(name=>[path.join(jobDir,name),fs.readFileSync(path.join(jobDir,name))]);
 const outDir=path.join(root,'.local/closeout'),plan=main({root,jobDir,outDir,chunkSize:1});assert.equal(plan.counts.retained,1);assert.equal(plan.counts.deferredChunks,1);assert.equal(plan.deferred[0].ids[0],'alter');assert(fs.existsSync(path.join(outDir,'reviewExisting.json')));
 for(const [file,bytes] of tracked)assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.existsSync(path.join(root,'content/reviews')),false);
 assert.throws(()=>main({root,jobDir,outDir:path.join(root,'content/forbidden'),chunkSize:1}),/local/);
});
