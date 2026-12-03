import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {normalizeDraft} from '../scripts/draft-content.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
import {main,productionChunkFingerprint} from '../scripts/export-vocabulary-production.mjs';
import {createQualityAdapter} from '../scripts/vocabulary-quality-protocol.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');};
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const triples=[['protect','borrow','attend'],['protect','reduce','attend'],['protect','borrow','reduce'],['borrow','reduce','attend']];
const raw=(id,index=0)=>({id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat before our next trip.',translation:'请在下次出行前调整座位。'},{cloze:'We must ____ the controls after the meeting ends.',translation:'会议结束后我们必须调整控制装置。'},{cloze:'You can ____ these straps until they fit comfortably.',translation:'你可以调节这些带子，直到佩戴舒适。'}],distractors:triples[index%4],collocations:[]}});
function fixture(t,{names=['adjust','alter','amend','adapt'],chunkSize=4}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-export-production-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-export-production-'));fs.rmSync(root,{recursive:true,force:true});});
 const jobDir=path.join(root,'.local/job'),items=names.map(word=>({id:word,word,pos:'v.',meaning:'调整',hint:'v. 调整',sourceRefs:[{scopeId:'fixture',sourceId:'source',entryId:'source-'+word}]})),bank={words,books:[]};
 const manifest={schema:1,kind:'pinned-primary-generation-input',chunkSize,count:items.length,items},summary={schema:1,manifestHash:hash(items),accepted:1,rejected:1,processed:chunkSize,chunks:{'0001':{status:'complete',input:Math.min(chunkSize,items.length),accepted:1,rejected:1}}};
 put(path.join(jobDir,'primary-manifest.json'),manifest);put(path.join(jobDir,'published-bank.json'),bank);put(path.join(jobDir,'summary.json'),summary);
 fs.writeFileSync(path.join(jobDir,'requests.jsonl'),'{"event":"fixture-paid-evidence"}\n');
 const full=(item,index)=>{const value=raw(item.id,index);return normalizeDraft({phonetic:value.phonetic,forms:[],senses:[{...value.sense,contexts:value.sense.contexts.map((context,i)=>({...context,level:i+1}))}]},item);};
 const entries=items.slice(0,chunkSize).map(full),record={ids:items.slice(0,chunkSize).map(item=>item.id),status:'complete',normalizedEntries:entries.slice(0,3),generateResponse:{entries:items.slice(0,chunkSize).map((item,index)=>raw(item.id,index))},generateRawResponse:{finishReason:'stop',content:JSON.stringify({entries:items.slice(0,chunkSize).map((item,index)=>raw(item.id,index))}),refusal:null},reviewResponse:{rows:[]},preparedReview:{manifest:{rows:[]}},verdict:{issues:[],judgements:[]}};
 for(const sense of entries[0]?.senses||[])for(const [index] of sense.contexts.entries()){
  const id='row-'+index,expectedChoiceId='choice-'+index;record.preparedReview.manifest.rows.push({id,entryId:entries[0].id,senseId:sense.id,context:index+1,entryHash:entryHash(entries[0]),expectedChoiceId});record.verdict.judgements.push({id,entryId:entries[0].id,senseId:sense.id,context:index+1,matches:true,chosen:[expectedChoiceId]});
 }
 const state={mode:'generate',protocolHash:sha(JSON.stringify(['compact-batch-v1',fs.readFileSync(new URL('../scripts/vocabulary-batch-protocol.mjs',import.meta.url),'utf8')])),fingerprint:productionChunkFingerprint(items.slice(0,chunkSize),words),records:{'1':record},accepted:entries.length?[{entry:entries[0],entryHash:entryHash(entries[0])}]:[],rejected:entries.length>1?[{entry:entries[1],entryHash:entryHash(entries[1]),errors:[],issues:[{entryId:entries[1].id,type:'multiple-answers',detail:'Original paid QA issue.'}]}]:[],lastRun:{stopped:null}};
 const stateFile=path.join(jobDir,'primary-0001/state.json');put(stateFile,state);
 return {root,jobDir,items,entries,record,state,stateFile,summary,output:path.join(root,'content/drafts/openai-full-primary-0001.json'),progress:path.join(root,'content/quality/openai-full-primary-progress.json')};
}

test('completed chunks export accepted, rejected, normalized and individually salvageable drafts without upgrading QA',t=>{
 const x=fixture(t),stateBytes=fs.readFileSync(x.stateFile),summaryBytes=fs.readFileSync(path.join(x.jobDir,'summary.json'));put(x.output,[x.entries[0]]);
 const report=main(x),output=read(x.output);assert.deepEqual(output.map(entry=>entry.id),x.items.map(item=>item.id));assert(output.every(entry=>entry.status==='draft'));
 assert.equal(report.counts.originalModelAcceptedCount,1);assert.equal(report.counts.allGeneratedExportedCount,4);assert.equal(report.counts.machineAcceptedExported,1);assert.equal(report.counts.needsRepairExported,1);assert.equal(report.counts.reviewIncompleteExported,2);
 assert.equal(report.entries[entryHash(x.entries[0])].status,'machine-accepted');assert.equal(report.entries[entryHash(x.entries[1])].status,'needs-repair');
 const salvaged=Object.values(report.entries).find(row=>row.entryId==='adapt');assert.equal(salvaged.status,'review-incomplete');assert.equal(salvaged.salvagedFromRaw,true);assert.equal(salvaged.sourceRefs[0].entryId,'source-adapt');
 assert.equal(salvaged.evidence.stateSha256,sha(stateBytes));assert(salvaged.paidEvidencePaths.some(file=>file.endsWith('requests.jsonl')));assert.equal(report.publicationApproved,false);
 assert.deepEqual(fs.readFileSync(x.stateFile),stateBytes);assert.deepEqual(fs.readFileSync(path.join(x.jobDir,'summary.json')),summaryBytes);
 const firstOutput=fs.readFileSync(x.output),firstReport=fs.readFileSync(x.progress);main(x);assert.deepEqual(fs.readFileSync(x.output),firstOutput);assert.deepEqual(fs.readFileSync(x.progress),firstReport);
});

test('complete raw JSON is salvaged after length/refusal without hiding the original batch failure',t=>{
 const x=fixture(t);x.state.accepted=[];x.state.rejected=[];x.record.normalizedEntries=[];delete x.record.generateResponse;x.record.status='failed';x.record.error='模型响应未完整结束或拒绝生成';x.record.generateRawResponse.finishReason='length';x.record.generateRawResponse.refusal='Original refusal retained.';put(x.stateFile,x.state);
 const report=main(x);assert.equal(read(x.output).length,4);assert.equal(report.counts.originalModelAcceptedCount,0);assert.equal(report.counts.machineAcceptedExported,0);
 assert(Object.values(report.entries).every(row=>row.status==='review-incomplete'&&row.finishReason==='length'&&row.refusal==='Original refusal retained.'&&row.originalBatchError));
});

test('partial JSON and malformed siblings are not repaired by inventing missing content',t=>{
 const x=fixture(t);x.state.accepted=[];x.state.rejected=[];x.record.normalizedEntries=[];x.record.status='failed';x.record.error='bad original batch';
 x.record.generateResponse.entries[1].sense.contexts=[];x.record.generateResponse.entries.push(raw('outside-pinned-input'));put(x.stateFile,x.state);
 let report=main(x);assert.equal(read(x.output).length,3);assert(report.chunks['0001'].issues.some(issue=>issue.code==='raw-entry-not-legally-normalizable'));assert(report.chunks['0001'].issues.some(issue=>issue.code==='raw-entry-outside-record'));
 const y=fixture(t);y.state.accepted=[];y.state.rejected=[];y.record.normalizedEntries=[];delete y.record.generateResponse;y.record.generateRawResponse.content='{"entries":[{"id":"adjust"';put(y.stateFile,y.state);
 report=main(y);assert.deepEqual(read(y.output),[]);assert.equal(report.chunks['0001'].missingEntryIds.length,4);assert(report.chunks['0001'].issues.some(issue=>issue.code==='raw-response-json-incomplete-or-invalid'));
});

test('paused chunks and missing original states are never exported or synthesized',t=>{
 const x=fixture(t,{names:['adjust','alter','amend','adapt'],chunkSize:2});x.summary.chunks['0002']={status:'paused',input:2,accepted:1};put(path.join(x.jobDir,'summary.json'),x.summary);
 const pausedFile=path.join(x.root,'content/drafts/openai-full-primary-0002.json');put(pausedFile,[normalizeDraft({senses:[raw('amend').sense]},x.items[2])]);const original=fs.readFileSync(pausedFile);
 fs.mkdirSync(path.join(x.jobDir,'primary-0002'),{recursive:true});fs.writeFileSync(path.join(x.jobDir,'primary-0002/state.json'),'not JSON and must never be read');
 const report=main(x);assert.equal(report.counts.exportedChunks,1);assert.equal(report.chunks['0002'],undefined);assert.deepEqual(fs.readFileSync(pausedFile),original);
 const y=fixture(t);fs.unlinkSync(y.stateFile);const missing=main(y);assert.equal(fs.existsSync(y.output),false);assert.equal(missing.chunks['0001'].issues[0].code,'original-state-missing');
});

test('published, legacy-draft and other-chunk ID collisions leave their files unchanged',t=>{
 for(const protectedFile of ['content/words/existing.json','content/drafts/pilot.json','content/drafts/openai-full-primary-9999.json']){
  const x=fixture(t),file=path.join(x.root,protectedFile);put(file,[{...x.entries[0],status:protectedFile.includes('/words/')?'published':'draft'}]);const before=fs.readFileSync(file);
  const report=main(x);assert.equal(report.counts.exportedChunks,0);assert.equal(fs.existsSync(x.output),false);assert.deepEqual(fs.readFileSync(file),before);assert(report.chunks['0001'].issues.some(issue=>/conflict/.test(issue.code)));
 }
});

test('an edited existing chunk is not overwritten and raw salvage requires the pinned fingerprint',t=>{
 const x=fixture(t),edited=structuredClone(x.entries[0]);edited.senses[0].meaning='人工另改内容';put(x.output,[edited]);const before=fs.readFileSync(x.output),report=main(x);assert.deepEqual(fs.readFileSync(x.output),before);assert(report.chunks['0001'].issues.some(issue=>issue.code==='existing-chunk-content-changed'));
 const y=fixture(t);y.state.accepted=[];y.state.rejected=[];y.record.normalizedEntries=[];y.state.fingerprint='unverified';put(y.stateFile,y.state);const unbound=main(y);assert.equal(unbound.counts.allGeneratedExportedCount,0);assert(unbound.chunks['0001'].issues.some(issue=>issue.code==='salvage-skipped-unverified-pinned-fingerprint'));
});

test('a mismatched accepted content hash cannot be presented as QA-passed',t=>{
 const x=fixture(t);x.state.accepted[0].entryHash='stale';put(x.stateFile,x.state);const report=main(x);assert.equal(report.entries[entryHash(x.entries[0])].status,'review-incomplete');assert.equal(report.counts.originalModelAcceptedCount,1);assert.equal(report.counts.machineAcceptedExported,0);
});

test('quality protocol export verifies the saved per-option response and retains old protocol support',t=>{
 const x=fixture(t,{names:['adjust']}),adapter=createQualityAdapter(),prepared=adapter.prepareCompactReview(x.entries,{publishedWords:words,seed:'quality-export'});
 x.record.preparedReview=prepared;x.record.reviewResponse={rows:prepared.manifest.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.id===row.expectedChoiceId),defect:'none',reason:''}))};
 x.record.verdict=adapter.parseCompactReview(x.record.reviewResponse,prepared.manifest);
 x.state.protocolHash=adapter.hash;x.state.fingerprint=productionChunkFingerprint(x.items,words,{pipelineHash:adapter.hash});put(x.stateFile,x.state);
 let report=main(x);assert.equal(report.counts.machineAcceptedExported,1);assert.equal(report.entries[entryHash(x.entries[0])].fingerprintVerified,true);
 const row=x.record.reviewResponse.rows[0];row.fits=[true,true,true,true];put(x.stateFile,x.state);
 report=main(x);assert.equal(report.counts.machineAcceptedExported,0);assert.equal(report.entries[entryHash(x.entries[0])].status,'review-incomplete');
});

test('an unrecognized protocol cannot claim accepted QA even with a stored accepted entry',t=>{
 const x=fixture(t);x.state.protocolHash='unrecognized-protocol';put(x.stateFile,x.state);const report=main(x);
 assert.equal(report.counts.machineAcceptedExported,0);assert.equal(report.entries[entryHash(x.entries[0])].fingerprintVerified,false);
});
