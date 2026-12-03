import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {prepareSecondaryCloseout,secondaryFingerprint,metadataPipelineHash,main} from '../scripts/prepare-secondary-closeout.mjs';
import {runOpenaiVocabulary,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {createQualityAdapter} from '../scripts/vocabulary-quality-protocol.mjs';
import {createReferenceQualityAdapter} from '../scripts/generate-vocabulary-reference-quality.mjs';
import {normalizeDraft} from '../scripts/draft-content.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const hash=value=>createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const refs=[['often','经常'],['soon','不久'],['quietly','安静地'],['slowly','缓慢地']].map(([id,meaning])=>({id,word:id,pos:'adv.',meaning,status:'reference',sourceRefs:[{sourceId:'fixture',entryId:'source-'+id}]}));
const raw=(reference=false)=>({id:reference?'enough':'adjust',phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:reference?'adv.':'v.',meaning:reference?'足够':'调整',contexts:reference?[
 {cloze:'The soup is hot ____ to burn your tongue.',translation:'这汤很烫，足以烫伤你的舌头。'},
 {cloze:'This small box is light ____ for a child to lift.',translation:'这个小盒子很轻，孩子可以提起来。'},
 {cloze:'The path is wide ____ for two people to walk together.',translation:'这条路足够宽，两个人可以并排走。'}]:[
 {cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},
 {cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},
 {cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:reference?['often','soon','quietly']:['protect','borrow','attend'],collocations:[]}});
function asEntry(value){return normalizeDraft({phonetic:value.phonetic,forms:value.forms,senses:[{...value.sense,contexts:value.sense.contexts.map((context,index)=>({...context,level:index+1}))}]},{id:value.id,word:value.id});}
async function fixture(t,{reference=false,mode='generate',name=reference?'functional':'editorial-nva',metadata=false,explicitMetadata=false,metadataFields={},identityFields={}}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-secondary-closeout-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-secondary-closeout-'));fs.rmSync(root,{recursive:true,force:true});});
 const value=raw(reference),original=Object.assign(asEntry(value),identityFields),input={id:value.id,word:value.id,pos:value.sense.pos,meaning:value.sense.meaning,hint:'Chosen common sense.',sourceRefs:[{sourceId:'fixture',entryId:'original-row'}],...metadataFields};if(mode==='repair'){input.existingEntry=structuredClone(original);input.repairIssues=['Fix this exact draft, preserving its identity.'];value.sense.contexts[0].translation='这是本次返修后的译文。';}
 const items=mode==='review'?[original]:[input],adapterItems=(reference||explicitMetadata)&&mode==='review'?[{...input,existingEntry:original}]:items,bank={words,books:[]},metadataSourceHash=hash('fixture metadata adapter source');let adapter=reference?createReferenceQualityAdapter(adapterItems,{references:refs}):createQualityAdapter();if(metadata)adapter={...adapter,hash:metadataPipelineHash(adapter.hash,adapterItems,metadataSourceHash)};
 let requests=0;const state=await runOpenaiVocabulary(items,{root,runDir:path.join(root,'.local/run'),ledgerFile:path.join(root,'.local/cost.json'),key:'fixture-only',full:true,unlimited:true,mode,batchSize:1,limit:1,concurrency:1,maxRequests:8,maxTokens:1000000,publishedWords:words,protocolAdapter:adapter,fetch:async(url,init)=>{requests++;const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content),answer=payload.words?{entries:[value]}:{rows:payload.rows.map(row=>({id:row.id,fits:row.choices.map(choice=>choice.word===input.word),defect:'none',reason:''}))};return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});}});
 assert.equal(requests,mode==='review'?1:2);assert.equal(state.accepted.length,1);
 const manifest={schema:1,stage:name,items,...(reference||explicitMetadata)&&mode==='review'&&{adapterItems},...explicitMetadata&&{metadata:true,...mode==='review'&&{reviewProjection:true}},references:reference?refs:null,mode,batchSize:1,publishedBankHash:hash(bank)},entry=state.accepted[0].entry,output='content/'+(mode==='repair'||name==='primary-review-gaps'?'proposals':'drafts')+'/openai-full-'+name+'-0001.json';
 const summary={schema:1,stage:name,target:1,manifestHash:hash(manifest),chunks:{'0001':{status:'complete',input:1,generated:1,accepted:1,rejected:0,output}}},phase={name,manifest,summary,states:{'0001':{state}}},options={phases:[phase],publishedBank:bank,metadataSourceHash,canonicalDrafts:[{entry:mode==='generate'?entry:original,file:mode==='generate'?output:'content/drafts/original.json'}],proposalEntries:mode==='repair'?[{entry,file:output}]:[]};
 const refresh=()=>{phase.manifestSHA=hash(JSON.stringify(manifest,null,2)+'\n');phase.manifestPath='.local/job/secondary/'+name+'/manifest.json';phase.states['0001'].sha256=hash(JSON.stringify(state,null,2)+'\n');phase.states['0001'].path='.local/job/secondary/'+name+'/0001/state.json';};
 const plan=()=>{refresh();return prepareSecondaryCloseout(options);};refresh();return {root,items,input,value,entry,original,record:state.records['1'],state,manifest,summary,phase,options,plan,refresh,output};
}
function eraseGeneration(x){x.state.accepted=[];x.state.rejected=[];x.record.normalizedEntries=[];delete x.record.generateResponse;delete x.record.generateRawResponse;delete x.record.reviewResponse;delete x.record.reviewRawResponse;delete x.record.preparedReview;x.options.canonicalDrafts=[];x.options.proposalEntries=[];}

test('actual runner fingerprints match and missing export files reuse full paid drafts without another generation',{timeout:10000},async t=>{
 const x=await fixture(t);assert.equal(x.state.fingerprint,secondaryFingerprint(x.items,{mode:'generate',batchSize:1,protocolHash:x.state.protocolHash,publishedWords:words}));x.options.canonicalDrafts=[];const before=JSON.stringify(x.state),summary=JSON.stringify(x.summary),p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.counts.missing,0);assert.equal(p.retained[0].outputMissing,true);assert.deepEqual(p.retained[0].existingEntry,x.entry);assert.equal(p.retained[0].paidReview.reusedOffline,true);assert.equal(p.retained[0].humanReviewed,false);assert.equal(p.retained[0].publicationApproved,false);assert.equal(JSON.stringify(x.state),before);assert.equal(JSON.stringify(x.summary),summary);
});
test('a partially exported chunk still flags each missing entry even when its sibling export file exists',{timeout:10000},async t=>{
 const x=await fixture(t),other=structuredClone(x.entry);other.id='other';other.word='other';other.senses[0].id='other';x.options.canonicalDrafts=[{entry:other,file:x.output}];const p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.retained[0].id,'adjust');assert.equal(p.retained[0].outputMissing,true);assert.deepEqual(p.retained[0].canonicalFiles,[]);assert.equal(p.counts.missing,0);
});
test('complete raw JSON and legal closed-object prefixes recover paid content, never guessed missing siblings',{timeout:10000},async t=>{
 for(const prefix of [false,true]){const x=await fixture(t);eraseGeneration(x);x.record.status='failed';x.record.phase='generate';x.record.error='Original length failure.';x.record.generateRawResponse={finishReason:'length',refusal:'Original refusal remains evidence.',content:prefix?'{"entries":['+JSON.stringify(x.value)+',{"id":"unfinished"':JSON.stringify({entries:[x.value]})};const p=x.plan(),[row]=p.queues['review-existing'].items;assert.equal(p.counts.missing,0);assert.equal(p.counts['review-existing'],1);assert(row.recoveredFrom.some(origin=>origin.includes(prefix?'closed-object-prefix':'complete-json')));assert.equal(row.priorDispatch.generateFinishReason,'length');assert.equal(row.priorDispatch.generateRefusal,'Original refusal remains evidence.');assert.equal(row.evidence.generateRawSHA,hash(x.record.generateRawResponse.content));assert.equal(row.existingEntry.status,'draft');}
 const x=await fixture(t);eraseGeneration(x);x.record.phase='generate';x.record.generateRawResponse={content:'{"entries":[{"id":"adjust"'};const p=x.plan();assert.equal(p.counts.missing,1);assert.equal(p.queues.missing.items[0].existingEntry,null);assert.equal(p.queues.missing.items[0].priorDispatch.uncertain,true);
});

test('an actual five-entry duplicate-triple batch is salvaged per entry: three reviews, two repairs, zero regeneration',{timeout:10000},async t=>{
 const x=await fixture(t),ids=['adjust','alter','amend','adapt','align'],objects=['seat','dial','screen','schedule','volume'],triples=[['protect','borrow','reduce'],['protect','borrow','attend'],['protect','reduce','attend'],['protect','reduce','attend'],['borrow','reduce','attend']],items=ids.map(id=>({...x.input,id,word:id})),generated=ids.map((id,index)=>{const value=raw();value.id=id;value.sense.distractors=triples[index];for(const context of value.sense.contexts)context.cloze=context.cloze.replace(/seat|straps|temperature/g,objects[index]);return value;});let requests=0;
 const adapter=createQualityAdapter(),state=await runOpenaiVocabulary(items,{root:x.root,runDir:path.join(x.root,'.local/multi'),ledgerFile:path.join(x.root,'.local/cost.json'),key:'fixture-only',full:true,unlimited:true,limit:5,batchSize:5,concurrency:5,maxRequests:20,maxTokens:1000000,publishedWords:words,protocolAdapter:adapter,fetch:async()=>{requests++;return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify({entries:generated})}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});}});
 assert.equal(requests,1);assert.equal(state.records['1'].status,'failed');assert.equal(state.records['1'].normalizedEntries,undefined);
 const manifest={schema:1,stage:'editorial-nva',items,references:null,mode:'generate',batchSize:5,publishedBankHash:hash(x.options.publishedBank)},phase={name:'editorial-nva',manifest,manifestPath:'.local/job/secondary/editorial-nva/manifest.json',manifestSHA:hash(JSON.stringify(manifest)),summary:{manifestHash:hash(manifest),chunks:{'0001':{status:'complete',input:5,generated:0}}},states:{'0001':{state,path:'.local/job/secondary/editorial-nva/0001/state.json',sha256:hash(JSON.stringify(state))}}};
 const p=prepareSecondaryCloseout({phases:[phase],publishedBank:x.options.publishedBank});assert.equal(p.counts.missing,0);assert.equal(p.counts['review-existing'],3);assert.equal(p.counts['repair-existing'],2);assert.equal(p.recoveredEntries.length,5);assert.deepEqual(p.queues['repair-existing'].items.map(row=>row.id),['amend','adapt']);
 for(const row of [...p.queues['review-existing'].items,...p.queues['repair-existing'].items]){assert.equal(row.originalEntryHash,entryHash(row.existingEntry));assert.equal(row.rawEntryEvidence[0].jsonHash,hash(generated[ids.indexOf(row.id)]));assert.equal(row.rawEntryEvidence[0].parsedEntriesIndex,ids.indexOf(row.id));assert.equal(row.evidence.generateRawSHA,hash(state.records['1'].generateRawResponse.content));}
});
test('complete paid raw review is reused, whereas omitted or stale review rows only need review',{timeout:10000},async t=>{
 const x=await fixture(t);x.record.reviewRawResponse={finishReason:'length',content:JSON.stringify(x.record.reviewResponse)};delete x.record.reviewResponse;let p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.retained[0].paidReview.origin,'reviewRawResponse.content');
 x.record.reviewRawResponse.content=JSON.stringify({rows:[]});p=x.plan();assert.equal(p.counts['review-existing'],1);assert.equal(p.counts['repair-existing'],0);assert.equal(p.counts.missing,0);
});
test('explicit multiple-answer and local unresolvable gloss defects require repair, not generation',{timeout:10000},async t=>{
 const x=await fixture(t);x.record.reviewResponse.rows[0].fits=[true,true,false,false];let p=x.plan();assert.equal(p.counts['repair-existing'],1);assert.equal(p.counts.missing,0);
 const y=await fixture(t);y.entry.senses[0].distractors[0]='unpublished';y.state.accepted[0].entryHash=entryHash(y.entry);p=y.plan();assert.equal(p.counts['repair-existing'],1);assert.equal(p.counts.missing,0);assert(p.queues['repair-existing'].items[0].issues.some(issue=>/unpublished|释义|候选/.test(issue)));
});
test('reference-only content remains closure-pending and its original source bank binds local and paid checks',{timeout:10000},async t=>{
 const x=await fixture(t,{reference:true});let p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.retained[0].requiresClosure,true);assert.equal(p.retained[0].dependenciesClosed,false);assert.equal(p.retained[0].dependenciesPending.length,3);assert.deepEqual(p.referenceBanks[p.retained[0].referenceBankHash],refs);
 x.record.localChecks[0].requiresClosure=false;x.record.localChecks[0].dependenciesPending=[];p=x.plan();assert.equal(p.retained[0].requiresClosure,true);assert.equal(p.retained[0].dependenciesPending.length,3);
 x.manifest.references=structuredClone(refs);x.manifest.references[0].meaning='错误的来源替换';x.summary.manifestHash=hash(x.manifest);p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts.retained,0);assert.equal(p.counts.missing,0);
});
test('reference review wrappers retain target POS/meaning separately from the existing entry projection',{timeout:10000},async t=>{
 const x=await fixture(t,{reference:true});delete x.record.reviewResponse;delete x.record.reviewRawResponse;const p=x.plan(),[row]=p.queues['review-existing'].items;assert.equal(row.pos,'adv.');assert.equal(row.meaning,'足够');assert.equal(row.existingEntry.senses[0].pos,'adv.');assert.equal(row.existingEntry.pos,undefined);assert.equal(row.originalAdapterHash,x.state.protocolHash);assert.equal(p.queues['review-existing'].referenceBanks[row.referenceBankHash].length,4);assert.match(p.execution.review,/wrappers/);
});
test('a reference review-only run audits through pinned original wrappers while its core fingerprint remains entry-only',{timeout:10000},async t=>{
 const x=await fixture(t,{reference:true,mode:'review',name:'reference-review-tail'});let p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.retained[0].pos,'adv.');assert.equal(p.retained[0].meaning,'足够');assert.deepEqual(p.retained[0].adapterInput,x.manifest.adapterItems[0]);assert.equal(p.retained[0].existingEntry.pos,undefined);assert.equal(p.retained[0].dependenciesPending.length,3);assert.equal(p.retained[0].requiresClosure,true);assert.equal(x.state.fingerprint,secondaryFingerprint(x.items,{mode:'review',batchSize:1,protocolHash:x.state.protocolHash,publishedWords:words}));
 delete x.manifest.adapterItems;x.summary.manifestHash=hash(x.manifest);p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts.retained,0);assert.equal(p.counts['review-existing'],0);
});

test('contradictory option sources and unparsed rejection evidence are held offline rather than paid or marked passed',{timeout:10000},async t=>{
 const x=await fixture(t);x.record.preparedReview.manifest.rows[0].choices[0].word='substituted-source-word';let p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts['review-existing'],0);assert.equal(p.counts.retained,0);
 const y=await fixture(t);y.state.rejected=[{...y.state.accepted[0],errors:[],issues:[{type:'forms',detail:'An additional source defect was recorded.'}]}];y.state.accepted=[];p=y.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts.retained,0);assert(p.conflicts[0].issues.includes('unmatched-original-rejection-evidence'));
});
test('repair proposals bind their original canonical hash but never merge, including idempotent applied proposals',{timeout:10000},async t=>{
 const x=await fixture(t,{mode:'repair',name:'legacy-repair'}),before=JSON.stringify(x.original);let p=x.plan(),[row]=p.retained;assert.equal(p.counts.retained,1);assert.equal(row.canonicalBinding.status,'matches-original');assert.equal(row.mergeOriginalEntryHash,entryHash(x.original));assert.equal(row.canonicalBinding.proposalEntryHash,entryHash(x.entry));assert.notEqual(entryHash(x.original),entryHash(x.entry));assert.equal(row.canonicalBinding.mergedByThisTool,false);assert.equal(JSON.stringify(x.original),before);
 x.options.canonicalDrafts=[{entry:x.entry,file:'content/drafts/original.json'}];p=x.plan();assert.equal(p.retained[0].canonicalBinding.status,'already-matches-proposal');
 const edited=structuredClone(x.original);edited.senses[0].meaning='另一版内容';x.options.canonicalDrafts=[edited];p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts.missing,0);
});
test('failed repairs preserve the original full entry and repair issues instead of rebuying generation',{timeout:10000},async t=>{
 const x=await fixture(t,{mode:'repair',name:'legacy-repair'});eraseGeneration(x);x.options.canonicalDrafts=[{entry:x.original,file:'content/drafts/original.json'}];x.record.phase='generate';const p=x.plan(),[row]=p.queues['repair-existing'].items;assert.equal(p.counts['repair-existing'],1);assert.equal(p.counts.missing,0);assert.deepEqual(row.existingEntry,x.original);assert(row.repairIssues.includes(x.input.repairIssues[0]));assert.equal(row.canonicalBinding.originalEntryHash,entryHash(x.original));
});

test('raw repair salvage mirrors core inherited identity and version without masking real content forks',{timeout:10000},async t=>{
 for(const identityFields of [{version:7,kind:'word',caseSensitive:false,variants:[]},{version:4,kind:'word',caseSensitive:true,variants:['adjuste']}]){
  const x=await fixture(t,{mode:'repair',name:'legacy-repair',identityFields});
  assert.equal(x.input.variants,undefined);assert.equal(x.input.caseSensitive,undefined);
  const before=JSON.stringify(x.state),p=x.plan();assert.equal(p.counts.conflicts,0);assert.equal(p.counts.retained,1);assert.equal(p.recoveredEntries.length,1);
  assert.deepEqual(p.retained[0].existingEntry,x.entry);assert.deepEqual(p.retained[0].sourceEntryHashes,[entryHash(x.entry)]);
  assert(p.retained[0].recoveredFrom.includes('normalizedEntries'));assert(p.retained[0].recoveredFrom.some(origin=>origin.includes('generateResponse')));
  for(const field of ['version','kind','caseSensitive','variants'])assert.deepEqual(p.retained[0].existingEntry[field],identityFields[field]);
  assert.equal(JSON.stringify(x.state),before);
  x.record.generateResponse.entries[0].sense.contexts[0].translation='这是内容分叉，不能把它与原稿合并。';
  const conflict=x.plan();assert.equal(conflict.counts.conflicts,1);assert(conflict.conflicts[0].issues.includes('multiple-generated-versions'));assert.equal(conflict.counts.missing+conflict.counts['review-existing']+conflict.counts['repair-existing'],0);
 }
});

test('legacy explicit wrapper defaults leave all omitted original identity fields absent across paid recovery sources',{timeout:10000},async t=>{
 const x=await fixture(t,{mode:'repair',name:'legacy-repair',identityFields:{version:9}});
 Object.assign(x.input,{kind:'word',caseSensitive:false,variants:[]});x.summary.manifestHash=hash(x.manifest);
 const before=JSON.stringify(x.state),p=x.plan();assert.equal(p.counts.conflicts,0);assert.equal(p.counts.retained,1);assert.equal(p.recoveredEntries.length,1);
 assert.deepEqual(p.retained[0].sourceEntryHashes,[entryHash(x.entry)]);assert.equal(p.retained[0].existingEntry.version,9);
 for(const field of ['kind','caseSensitive','variants'])assert.equal(Object.hasOwn(p.retained[0].existingEntry,field),false);
 assert(p.retained[0].recoveredFrom.includes('accepted'));assert(p.retained[0].recoveredFrom.includes('normalizedEntries'));assert(p.retained[0].recoveredFrom.includes('generateResponse'));assert.equal(JSON.stringify(x.state),before);
});
test('unknown pipelines, stale hashes, ID collisions and locked chunks never enter paid queues',{timeout:10000},async t=>{
 for(const change of [x=>x.state.fingerprint='changed',x=>x.state.protocolHash='unknown',x=>x.state.accepted[0].entryHash='stale',x=>x.state.rejected.push(x.state.accepted[0]),x=>x.options.canonicalDrafts.push(x.options.canonicalDrafts[0]),x=>x.record.ids=['someone-else']]){const x=await fixture(t);change(x);const p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts.missing+p.counts['repair-existing']+p.counts['review-existing'],0);}
 const x=await fixture(t);x.phase.states['0001'].locked=true;const p=x.plan();assert.equal(p.counts.deferredChunks,1);assert.equal(p.counts.retained,0);assert.equal(p.counts.missing,0);
});
test('pinned common priorities suppress older QA, and metadata source hashes cannot be silently changed',{timeout:10000},async t=>{
 const old=await fixture(t),common=await fixture(t,{mode:'repair',name:'common-nva-repair',metadata:true});delete common.record.reviewResponse;delete common.record.reviewRawResponse;
 common.options.phases.unshift(old.phase);common.options.priorities={items:[{id:'adjust'}]};let p=common.plan();assert.equal(p.counts['review-existing'],1);assert.equal(p.queues['review-existing'].items[0].stage,'common-nva-repair');assert.equal(p.counts.retained,0);assert.equal(p.counts.supersededSources,1);
 old.options.priorities={items:[{id:'adjust'}]};p=old.plan();assert.equal(p.counts.supersededSources,1);assert.equal(p.counts.missing+p.counts['review-existing']+p.counts['repair-existing'],0);
 common.options.metadataSourceHash=hash('changed wrapper');p=common.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts['review-existing'],0);
});

test('new explicit metadata review phases preserve complete NVA wrappers without gaining common priority',{timeout:10000},async t=>{
 const fields={generationNotes:['Retain the independently chosen verb meaning.'],metadataRecheckInstructions:{ipa:'Recheck both varieties.',forms:'Use only actual verb forms.'},metadataReview:{required:true}};
 const x=await fixture(t,{mode:'review',name:'secondary-closeout-review-published-meta',metadata:true,explicitMetadata:true,metadataFields:fields});delete x.record.reviewResponse;delete x.record.reviewRawResponse;
 let p=x.plan();assert.equal(p.counts.conflicts,0);assert.equal(p.counts['review-existing'],1);const row=p.queues['review-existing'].items[0];
 assert.equal(row.metadata,true);assert.equal(row.requiresClosure,false);assert.equal(row.referenceBankHash,null);assert.deepEqual(row.adapterInput,x.manifest.adapterItems[0]);
 for(const key of Object.keys(fields))assert.deepEqual(row[key],fields[key]);assert.equal(row.pos,'v.');assert.equal(row.meaning,'调整');
 x.options.priorities={items:[{id:'adjust'}]};p=x.plan();assert.equal(p.counts.supersededSources,1);assert.equal(p.counts['review-existing'],0,'metadata marker does not confer common priority');
 x.options.priorities={items:[]};delete x.manifest.adapterItems;x.summary.manifestHash=hash(x.manifest);p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts['review-existing'],0);
});

test('new metadata reference phases keep exact banks and reject a removed explicit metadata marker',{timeout:10000},async t=>{
 const x=await fixture(t,{reference:true,mode:'review',name:'secondary-closeout-review-ref-meta',metadata:true,explicitMetadata:true,metadataFields:{generationNotes:['Keep the selected adverb sense.']}});delete x.record.reviewResponse;delete x.record.reviewRawResponse;
 let p=x.plan();assert.equal(p.counts.conflicts,0);assert.equal(p.counts['review-existing'],1);const row=p.queues['review-existing'].items[0];assert.equal(row.requiresClosure,true);assert.deepEqual(p.referenceBanks[row.referenceBankHash],refs);assert.deepEqual(row.generationNotes,['Keep the selected adverb sense.']);
 delete x.manifest.metadata;x.summary.manifestHash=hash(x.manifest);p=x.plan();assert.equal(p.counts.conflicts,1);assert.equal(p.counts['review-existing'],0);
});

test('a correctly bound primary-gap common-sense overlay keeps priority without being bought again',{timeout:10000},async t=>{
 const x=await fixture(t,{name:'primary-generation-gaps'});x.options.priorities={items:[structuredClone(x.input)]};x.input.commonSenseCorrectionSource='.local/vocabulary-openai/common-sense-production-targets.json';x.manifest.priorityOverrides={sourceHash:hash(x.options.priorities),deferred:[]};x.summary.manifestHash=hash(x.manifest);const p=x.plan();assert.equal(p.counts.retained,1);assert.equal(p.counts.supersededSources,0);assert.equal(p.counts['review-existing'],0);
 x.input.commonSenseCorrectionSource='different-priority-file.json';x.summary.manifestHash=hash(x.manifest);const held=x.plan();assert.equal(held.counts.retained,0);assert.equal(held.counts.supersededSources,1);assert.equal(held.recoveredEntries.length,1);
});
test('main reads pinned complete snapshots only and writes only new safely labelled project-local snapshots',{timeout:10000},async t=>{
 const x=await fixture(t),put=(file,value)=>{const destination=path.join(x.root,file);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.writeFileSync(destination,JSON.stringify(value,null,2)+'\n');return destination;},job='.local/job',folder=job+'/secondary/'+x.phase.name;
 put(job+'/published-bank.json',x.options.publishedBank);const files=[put(folder+'/manifest.json',x.manifest),put(folder+'/summary.json',x.summary),put(folder+'/0001/state.json',x.state),put(x.output,[x.entry])],snapshots=files.map(file=>[file,fs.readFileSync(file)]);
 const p=main({root:x.root,jobDir:job});assert.equal(p.counts.retained,1);assert.equal(fs.existsSync(path.join(x.root,'.local/vocabulary-openai/secondary-closeout-preflight')),false);
 const outDir='.local/vocabulary-openai/secondary-closeout-preflight';const written=main({root:x.root,jobDir:job,outDir});assert.equal(written.counts.retained,1);assert(fs.existsSync(path.join(x.root,outDir,'review-existing.json')));const previous=fs.readFileSync(path.join(x.root,outDir,'audit.json'));assert.throws(()=>main({root:x.root,jobDir:job,outDir}),/new secondary/);
 const next='.local/vocabulary-openai/secondary-closeout-editorial-20261203_02';assert.equal(main({root:x.root,jobDir:job,outDir:next}).counts.retained,1);assert(fs.existsSync(path.join(x.root,next,'audit.json')));assert.deepEqual(fs.readFileSync(path.join(x.root,outDir,'audit.json')),previous);
 for(const invalid of ['.local/forbidden','.local/vocabulary-openai/secondary-closeout-','.local/vocabulary-openai/secondary-closeout-.hidden','.local/vocabulary-openai/secondary-closeout-good/nested','.local/vocabulary-openai/secondary-closeout-中文','content/secondary-closeout-wrong'])assert.throws(()=>main({root:x.root,jobDir:job,outDir:invalid}),/new secondary/);
 for(const [file,bytes] of snapshots)assert.deepEqual(fs.readFileSync(file),bytes);
});
