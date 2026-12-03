import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runOpenaiVocabulary,withOpenaiVocabularySession,resolveOpenaiTransport,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {withUsdBudget} from '../scripts/openai-vocabulary-budget.mjs';
import {productionChunkFingerprint} from '../scripts/export-vocabulary-production.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const official='https://api.openai.com/v1/chat/completions',gateway='https://us.xigong.cloud/v1/chat/completions';
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const item={id:'adjust',word:'adjust',pos:'v.',meaning:'调整'};
const raw={entries:[{id:'adjust',phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:['adjusts','adjusted','adjusting'],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:[]}}]};
const reply=value=>Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});
function good(init){const payload=JSON.parse(JSON.parse(init.body).messages[1].content);return payload.words?reply(raw):reply({rows:payload.rows.map(row=>({id:row.id,chosen:[row.choices.find(choice=>choice.word==='adjust').id],reason:''}))});}
function mock({afterGeneration}={}){const calls=[];return {calls,fetch:async(url,init)=>{calls.push({url,init});const payload=JSON.parse(JSON.parse(init.body).messages[1].content),response=good(init);if(payload.words)afterGeneration?.();return response;}};}
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-openai-transport-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-openai-transport-'));fs.rmSync(root,{recursive:true,force:true});});
 return {root,runDir:path.join(root,'.local/run'),ledgerFile:path.join(root,'.local/cost.json'),key:'mock-only',publishedWords:words,full:true,unlimited:true,limit:20,batchSize:1,concurrency:5,maxRequests:100,maxTokens:1000000};
}
async function emptyLedger(x){await withUsdBudget({...OPENAI_VOCABULARY_PRICING,ledgerFile:x.ledgerFile,unlimited:true},()=>{});}
function legacyBytes(x,state){
 delete state.transportBinding;delete state.transportHistory;delete state.transportSegments;
 for(const record of Object.values(state.records))delete record.phaseTransports;
 const bytes=Buffer.from(JSON.stringify(state,null,2)+'\n');fs.writeFileSync(path.join(x.runDir,'state.json'),bytes);return bytes;
}
function archive(x,bytes){const file=path.join(x.root,'.local/archive/state.json');fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes);return {file,sha256:sha(bytes)};}

test('default official transport preserves historical content fingerprint and explicitly refuses redirects',async t=>{
 const x=fixture(t),network=mock(),state=await runOpenaiVocabulary([item],{...x,batchSize:5,fetch:network.fetch});
 assert.equal(state.accepted.length,1);assert(network.calls.every(c=>c.url===official&&c.init.redirect==='error'));
 assert.equal(state.fingerprint,productionChunkFingerprint([item],words,{pipelineHash:state.protocolHash}));
 assert.equal(state.transportBinding.profile,'openai-official');assert.equal(state.records[1].phaseTransports.generate.profile,'openai-official');assert.equal(state.records[1].phaseTransports.review.profile,'openai-official');
 assert.equal(Object.hasOwn(state.costBudget,'transportProfile'),false);assert.equal(state.costBudget.pricing.inputUsdPerMillion,'2.5');assert.equal(state.costBudget.pricing.outputUsdPerMillion,'10');
});

test('gateway is explicit HTTPS whitelist only and cannot use an unverified finite dollar cap',async t=>{
 const x=fixture(t);for(const options of [{transportProfile:'xigong-us',unlimited:false},{transportProfile:'unknown'},{transportProfile:null},{transportProfile:'xigong-us',endpoint:'http://us.xigong.cloud/v1/chat/completions'},{transportProfile:'xigong-us',endpoint:'https://us.xigong.cloud.evil.test/v1/chat/completions'},{transportProfile:'xigong-us',endpoint:gateway+'?key=never'},{transportProfile:'xigong-us',endpoint:'https://user:password@us.xigong.cloud/v1/chat/completions'},{transportProfile:'xigong-us',endpoint:gateway+'#fragment'}]){
  let calls=0;await assert.rejects(runOpenaiVocabulary([item],{...x,...options,fetch:()=>{calls++;throw new Error('No network');}}));assert.equal(calls,0);assert.equal(fs.existsSync(x.ledgerFile),false);assert.equal(fs.existsSync(path.join(x.runDir,'state.json')),false);
 }
 assert.equal(resolveOpenaiTransport({transportProfile:'xigong-us',unlimited:true}).endpoint,gateway);
});

test('legacy partial switch needs an independent exact-byte archive before writes and reuses saved generation',async t=>{
 const x=fixture(t);let paused=false;const first=mock({afterGeneration:()=>{paused=true;}}),old=await runOpenaiVocabulary([item],{...x,fetch:first.fetch,pauseRequested:()=>paused});
 assert.equal(first.calls.length,1);assert(old.records[1].generateResponse);assert.match(old.lastRun.stopped,/运行已暂停/);
 const bytes=legacyBytes(x,old),ledgerBytes=fs.readFileSync(x.ledgerFile),proof=archive(x,bytes),stateFile=path.join(x.runDir,'state.json');
 for(const transportArchiveProof of [undefined,{...proof,sha256:'0'.repeat(64)},{file:stateFile,sha256:sha(bytes)},{file:path.join(x.root,'outside.json'),sha256:sha(bytes)}]){
  await assert.rejects(runOpenaiVocabulary([item],{...x,transportProfile:'xigong-us',resume:true,transportArchiveProof,fetch:()=>{throw new Error('No network');}}));assert.deepEqual(fs.readFileSync(stateFile),bytes);assert.deepEqual(fs.readFileSync(x.ledgerFile),ledgerBytes);
 }
 const network=mock(),events=[],next=await runOpenaiVocabulary([item],{...x,transportProfile:'xigong-us',resume:true,transportArchiveProof:proof,fetch:network.fetch,log:e=>events.push(e)});
 assert.equal(network.calls.length,1);assert.equal(network.calls[0].url,gateway);assert.equal(JSON.parse(JSON.parse(network.calls[0].init.body).messages[1].content).words,undefined);
 assert.equal(next.fingerprint,old.fingerprint);assert.equal(next.accepted.length,1);assert.deepEqual(next.costBudget,old.costBudget);assert.equal(next.costEstimate.usage.requests,2);
 assert.equal(next.records[1].phaseTransports.generate,undefined);assert.equal(next.records[1].phaseTransports.review.profile,'xigong-us');assert.equal(next.transportHistory[0].sourceStateSha256,sha(bytes));assert.deepEqual(fs.readFileSync(proof.file),bytes);
 assert.equal(next.costEstimate.referenceIsProviderUpperBound,false);assert.equal(next.costEstimate.estimateBasis,'official-price-reference-estimate-not-gateway-bill');assert.equal(next.costEstimate.providerActualBill,false);
 assert(events.filter(e=>e.event==='model_request').every(e=>e.transportBinding.profile==='xigong-us'&&e.providerActualBill===false));
 const current=fs.readFileSync(stateFile),currentLedger=fs.readFileSync(x.ledgerFile);await assert.rejects(runOpenaiVocabulary([item],{...x,resume:true,fetch:()=>{throw new Error('No downgrade');}}),/显式指定profile/);assert.deepEqual(fs.readFileSync(stateFile),current);assert.deepEqual(fs.readFileSync(x.ledgerFile),currentLedger);
});

test('saved generation and review responses are reused offline without falsely adding gateway phase provenance',async t=>{
 const x=fixture(t),old=await runOpenaiVocabulary([item],{...x,fetch:mock().fetch}),record=old.records[1];
 record.status='pending';old.accepted=[];old.rejected=[];old.lastRun={...old.lastRun,pending:1};
 const bytes=legacyBytes(x,old),proof=archive(x,bytes),next=await runOpenaiVocabulary([item],{...x,transportProfile:'xigong-us',resume:true,transportArchiveProof:proof,fetch:()=>{throw new Error('Saved paid output must be reused');}});
 assert.equal(next.accepted.length,1);assert.equal(next.fingerprint,old.fingerprint);assert.equal(next.transportBinding,undefined);assert.equal(next.transportSegments,undefined);assert.equal(next.records[1].phaseTransports,undefined);assert.equal(next.costEstimate.usage.requests,2);assert.deepEqual(fs.readFileSync(proof.file),bytes);
});

test('shared scope binds transport as well as old pricing terms and rejects mixing before child state creation',async t=>{
 const x=fixture(t);await emptyLedger(x);const common={...x,transportProfile:'xigong-us'};
 await withOpenaiVocabularySession(common,async sharedSession=>{
  assert.equal(sharedSession.snapshot().transportBinding.profile,'xigong-us');
  await assert.rejects(runOpenaiVocabulary([item],{...x,runDir:path.join(x.root,'.local/wrong'),sharedSession,fetch:()=>{throw new Error('No mixed provider request');}}),/transport profile/);
  assert.equal(fs.existsSync(path.join(x.root,'.local/wrong/state.json')),false);
  const network=mock(),state=await runOpenaiVocabulary([item],{...common,sharedSession,fetch:network.fetch});assert.equal(state.accepted.length,1);assert(network.calls.every(c=>c.url===gateway&&c.init.redirect==='error'));assert.equal(state.transportSegments[0].id,sharedSession.snapshot().transportSegment.id);
 });
});

test('segment begins after old crash reservations are accounted, without resetting cumulative reference cost',async t=>{
 const x=fixture(t);await emptyLedger(x);const ledger=read(x.ledgerFile);ledger.usage.requests=1;ledger.pending.legacy={inputUpperBound:100,outputUpperBound:10,reservedMicros:350,at:1};fs.writeFileSync(x.ledgerFile,JSON.stringify(ledger,null,2)+'\n');
 const state=await runOpenaiVocabulary([item],{...x,transportProfile:'xigong-us',fetch:mock().fetch});
 assert.equal(state.transportSegments[0].referenceEstimateStartUsd,.000350);assert.equal(state.transportSegments[0].referenceUsageStart.unknownTokens,110);assert.equal(state.transportSegments[0].referenceUsageStart.requests,1);
 assert.equal(state.costEstimate.estimatedUpperBoundUsd,.002850);assert.equal(read(x.ledgerFile).estimatedUpperBoundMicros,2850);assert.equal(read(x.ledgerFile).usage.requests,3);assert.equal(state.transportSegments[0].providerActualCost,null);
});

test('pause callback stops the shared scope before another paid admission and settles an in-flight generation',async t=>{
 const x=fixture(t);await emptyLedger(x);let paused=false;const network=mock({afterGeneration:()=>{paused=true;}}),common={...x,transportProfile:'xigong-us',pauseRequested:()=>paused};
 await withOpenaiVocabularySession(common,async sharedSession=>{
  const {pauseRequested,...withoutCallback}=common;
  const state=await runOpenaiVocabulary([item],{...withoutCallback,sharedSession,fetch:network.fetch});
  assert.equal(network.calls.length,1);assert(state.records[1].generateResponse);assert.equal(state.records[1].reviewResponse,undefined);assert.equal(state.records[1].status,'paused');assert.match(state.lastRun.stopped,/运行已暂停/);assert.equal(sharedSession.snapshot().stopped,'OPENAI_SESSION_STOPPED');assert.equal(sharedSession.snapshot().reservedUpperBoundUsd,0);
 });
 assert.equal(read(x.ledgerFile).usage.requests,1);assert.deepEqual(read(x.ledgerFile).pending,{});
});

test('a child callback cannot override a requested pause of the shared scope',async t=>{
 const x=fixture(t);await emptyLedger(x);const common={...x,transportProfile:'xigong-us'},network=mock();
 await withOpenaiVocabularySession({...common,pauseRequested:()=>true},async sharedSession=>{
  const state=await runOpenaiVocabulary([item],{...common,sharedSession,pauseRequested:()=>false,fetch:network.fetch});
  assert.equal(network.calls.length,0);assert.equal(state.requestsDispatched,0);assert.equal(state.transportBinding,undefined);assert.equal(state.records[1].status,'paused');assert.equal(sharedSession.snapshot().stopped,'OPENAI_SESSION_STOPPED');
 });
 assert.equal(read(x.ledgerFile).usage.requests,0);
});
