import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {planRevisionInventory,replayRepairRawBridges,main,parseRevisionInventoryArgs} from '../scripts/prepare-draft-revision-inventory.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
import {planDraftRevisions} from '../scripts/merge-vocabulary-draft-revisions.mjs';
import {secondaryFingerprint,metadataPipelineHash} from '../scripts/prepare-secondary-closeout.mjs';
import {createQualityAdapter} from '../scripts/vocabulary-quality-protocol.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),objectHash=value=>sha(JSON.stringify(value));
const copy=value=>structuredClone(value);
function entry(id='adjust'){
 return {id,word:id,status:'draft',version:1,kind:'word',caseSensitive:false,variants:[],senses:[{id,pos:'v.',meaning:'调整',contexts:[{cloze:'We must ____ the seat before departure.',translation:'出发前，我们必须调整座位。'},{cloze:'Please ____ this setting to match the room.',translation:'请调整此设置以适合房间。'}],distractors:['discard','invite','borrow']}]};
}
function revise(original,n){const next=copy(original);next.senses[0].contexts[0].translation='修订'+n+'：出发前，我们必须调整座位。';return next;}
const canonical=entry=>({entry,file:'content/drafts/base.json',fileSha256:'a'.repeat(64)});
const candidate=(original,next,{priority='generic',acceptance='accepted',...rest}={})=>({entry:next,parentHash:entryHash(original),originalEntry:original,entryHash:entryHash(next),priority,acceptance,evidenceErrors:[],evidence:{state:{file:'test-state.json',sha256:'b'.repeat(64)}},...rest});

test('A to B to D requires each exact original hash and does not depend on candidate order',()=>{
 const a=entry(),b=revise(a,'B'),d=revise(a,'D'),candidates=[candidate(b,d),candidate(a,b)];
 const plan=planRevisionInventory({canonicalEntries:[canonical(a)],candidates});
 assert.equal(plan.counts.proposedChanges,1);assert.equal(plan.selections[0].newEntryHash,entryHash(d));assert.equal(plan.selections[0].originalEntryHash,entryHash(a));
 assert.deepEqual(plan.entries[0].chain.map(e=>[e.from,e.to]),[[entryHash(a),entryHash(b)],[entryHash(b),entryHash(d)]]);
 const disconnected=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(b,d)]});assert.equal(disconnected.selections.length,0);assert.equal(disconnected.entries[0].unreachable.length,1);
 const bad=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,b),candidate(b,d,{parentHash:entryHash(a)})]});assert.equal(bad.selections[0].newEntryHash,entryHash(b));assert(bad.entries[0].candidates[1].evidenceErrors.includes('original-entry-hash-mismatch'));
});

test('same-priority hash forks conflict; an explicit manual candidate wins over generic but not over a common correction',()=>{
 const a=entry(),b=revise(a,'manual'),c=revise(a,'generic');
 const fork=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,b),candidate(a,c)]});assert.equal(fork.entries[0].status,'conflict');assert.equal(fork.selections.length,0);
 const manual=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,c),candidate(a,b,{priority:'manual',acceptance:'manual-proposal'})]});assert.equal(manual.selections[0].newEntryHash,entryHash(b));
 const unboundManual=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,c),candidate(a,b,{priority:'manual',acceptance:'manual-proposal',evidenceErrors:['manual-not-frozen']})]});assert.equal(unboundManual.entries[0].status,'awaiting-manual-evidence');assert.equal(unboundManual.selections.length,0);
 const target={id:a.id,word:a.word,pos:'adj.',meaning:'调整过的'},common=copy(c);common.senses[0].pos=target.pos;common.senses[0].meaning=target.meaning;
 const awaiting=planRevisionInventory({canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[candidate(a,b,{priority:'manual',acceptance:'manual-proposal'})]});assert.equal(awaiting.entries[0].status,'awaiting-common-revision');
 const selected=planRevisionInventory({canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[candidate(a,b,{priority:'manual',acceptance:'manual-proposal'}),candidate(a,common,{priority:'common'})]});assert.equal(selected.selections[0].newEntryHash,entryHash(common));
 const later=revise(common,'descendant');const descendant=planRevisionInventory({canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[candidate(common,later),candidate(a,common,{priority:'common'})]});assert.equal(descendant.selections[0].newEntryHash,entryHash(later));
});

test('rejected/incomplete B may prove lineage to accepted D, but only accepted endpoints and bound edges can enter changes',()=>{
 const a=entry(),b=revise(a,'B'),d=revise(a,'D');
 for(const acceptance of ['rejected','reviewIncomplete']){
  const middle=candidate(a,b,{acceptance});assert.equal(planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[middle]}).selections.length,0);
  const plan=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[middle,candidate(b,d)]});assert.equal(plan.selections[0].newEntryHash,entryHash(d));assert.equal(plan.entries[0].chain[0].acceptance,acceptance);assert.equal(plan.entries[0].chain[1].acceptance,'accepted');
 }
 const unbound=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,b,{evidenceErrors:['stale-source-file']}),candidate(b,d)]});assert.equal(unbound.selections.length,0);
 const plan=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,b),candidate(b,d,{acceptance:'rejected'})]});assert.equal(plan.selections[0].newEntryHash,entryHash(b));assert.equal(plan.counts.rejected,1);
});

test('accepted B-to-B review can validate reachable rejected B without creating reachability or raising rank',()=>{
 const a=entry(),b=revise(a,'B'),edge=candidate(a,b,{acceptance:'rejected'}),review=candidate(b,b,{priority:'manual',acceptance:'accepted',candidateKey:'same-hash-review'});
 const plan=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[edge,review]});assert.equal(plan.selections[0].newEntryHash,entryHash(b));assert.equal(plan.entries[0].priority,'generic');assert.equal(plan.entries[0].chain.length,1);assert.equal(plan.entries[0].chain[0].acceptance,'rejected');assert.equal(plan.entries[0].acceptanceEvidence[0].candidateKey,'same-hash-review');
 const missing=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[review]});assert.equal(missing.selections.length,0);assert.equal(missing.entries[0].unreachable.length,1);
 const stale=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[edge,{...review,evidenceErrors:['stale-review-entry-hash']}]});assert.equal(stale.selections.length,0);
});

test('verified common meaning equivalence matches only its exact target, accepted content and source without granting acceptance or priority',()=>{
 const a=entry(),b=revise(a,'B'),target={id:a.id,word:a.word,pos:'v.',meaning:'调整'};b.senses[0].meaning='调整（改变位置）';
 const c=candidate(a,b,{priority:'common'}),mapping={verified:true,id:a.id,targetHash:objectHash(target),entryHash:entryHash(b),expected:{pos:'v.',meaning:'调整'},actual:{pos:'v.',meaning:b.senses[0].meaning},sourceState:copy(c.evidence.state)};
 const options={canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[c]};assert.equal(planRevisionInventory(options).selections.length,0);
 assert.equal(planRevisionInventory({...options,commonMeaningEquivalences:[mapping]}).selections[0].newEntryHash,entryHash(b));
 for(const stale of [{...mapping,verified:false},{...mapping,targetHash:'f'.repeat(64)},{...mapping,entryHash:'f'.repeat(64)},{...mapping,sourceState:{...mapping.sourceState,sha256:'f'.repeat(64)}}])assert.equal(planRevisionInventory({...options,commonMeaningEquivalences:[stale]}).selections.length,0);
 assert.equal(planRevisionInventory({...options,candidates:[{...c,acceptance:'rejected'}],commonMeaningEquivalences:[mapping]}).selections.length,0);
 assert.equal(planRevisionInventory({...options,candidates:[{...c,priority:'generic'}],commonMeaningEquivalences:[mapping]}).selections.length,0);
 const sibling=revise(b,'old-primary');assert.equal(planRevisionInventory({...options,candidates:[candidate(a,sibling,{priority:'common'})],commonMeaningEquivalences:[mapping]}).selections.length,0);
});

test('already current same-hash accepted common content needs no revision and unaccepted current content remains pending',()=>{
 const a=entry(),target={id:a.id,word:a.word,pos:'v.',meaning:'调整'},c=candidate(a,a,{priority:'common'}),options={canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[c]};
 const plan=planRevisionInventory(options);assert.equal(plan.entries[0].status,'already-current-common');assert.equal(plan.counts.alreadyCurrentCommon,1);assert.equal(plan.selections.length,0);assert.equal(plan.entries[0].selectedHash,entryHash(a));
 assert.equal(planRevisionInventory({...options,candidates:[{...c,acceptance:'rejected'}]}).entries[0].status,'awaiting-common-revision');
});

test('published/history/sense IDs, duplicate owners and every identity field are protected',()=>{
 const a=entry(),b=revise(a,'B');
 for(const protectedIds of [[a.id],[a.senses[0].id]])assert.equal(planRevisionInventory({canonicalEntries:[canonical(a)],protectedIds,candidates:[candidate(a,b)]}).entries[0].status,'protected');
 const duplicate=planRevisionInventory({canonicalEntries:[canonical(a),{entry:a,file:'content/drafts/second.json'}],candidates:[candidate(a,b)]});assert.equal(duplicate.entries[0].reason,'multiple-canonical-owners');
 for(const mutate of [e=>e.version++,e=>e.word='alter',e=>e.kind='phrase',e=>e.caseSensitive=true,e=>e.variants=['adjusted'],e=>e.senses[0].id='adjust_2',e=>e.status='published',e=>e.humanReviewed=true]){
  const next=copy(b);mutate(next);const plan=planRevisionInventory({canonicalEntries:[canonical(a)],candidates:[candidate(a,next)]});assert.equal(plan.selections.length,0);
 }
 const senseOnly=entry('alter');senseOnly.senses[0].id='alter_action';assert.equal(planRevisionInventory({canonicalEntries:[canonical(senseOnly)],protectedIds:['alter_action'],candidates:[candidate(senseOnly,revise(senseOnly,'B'))]}).entries[0].status,'protected');
});

function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-revision-inventory-'));
 t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-revision-inventory-'));fs.rmSync(root,{recursive:true,force:true});});
 const put=(name,value)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;};
 const get=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8')),a=entry();put('content/drafts/base.json',[a]);put('content/published-ids.json',[]);put('.local/common.json',{items:[]});
 return {root,put,get,a};
}
function phase(x,stage,original,next,{acceptance='accepted',mode='repair'}={}){
 const job='.local/job',dir=job+'/secondary/'+stage,queueFile='.local/queues/'+stage+'.json';
 const input={items:[mode==='repair'||mode==='review'?{id:original.id,word:original.word,existingEntry:original,originalEntryHash:entryHash(original)}:{id:next.id,word:next.word}]};x.put(queueFile,input);
 const manifest={stage,inputHash:objectHash(input),items:mode==='review'?input.items.map(i=>i.existingEntry):input.items,...mode==='review'&&{reviewProjection:true,adapterItems:input.items},mode,batchSize:5};x.put(dir+'/manifest.json',manifest);
 const row={entry:next,entryHash:entryHash(next),humanReviewed:false},record={ids:[next.id],status:'complete',normalizedEntries:[next],...mode==='repair'&&{originalHashes:[{entryId:original.id,entryHash:entryHash(original)}]}};
 const state={kind:'compact-openai-vocabulary',mode,records:{1:record},accepted:acceptance==='accepted'?[row]:[],rejected:acceptance==='rejected'?[row]:[],lastRun:{stopped:null},humanReviewed:false,publicationApproved:false};x.put(dir+'/0001/state.json',state);
 const output='content/proposals/openai-full-'+stage+'-0001.json';x.put(output,[next]);
 const status=acceptance==='accepted'?'machine-accepted':acceptance==='rejected'?'needs-repair':'review-incomplete';x.put('content/quality/openai-full-'+stage+'-0001.json',{stateHash:objectHash(state),manifestHash:objectHash(manifest),entries:[{entryId:next.id,entryHash:entryHash(next),status}]});
 x.put(dir+'/summary.json',{stage,manifestHash:objectHash(manifest),chunks:{'0001':{status:'complete',input:1,output}}});return {dir,queueFile,state,manifest,output};
}

function failedCommonThenGeneric(x,{acceptance='accepted'}={}){
 const a=entry('worthy');a.senses[0].pos='n.';a.senses[0].meaning='杰出人物';x.put('content/drafts/base.json',[a]);const c=revise(a,'new-C');c.senses[0].pos='adj.';c.senses[0].meaning='值得的';
 const target={id:'worthy',word:'worthy',pos:'adj.',meaning:'值得的',sourceRefs:[{sourceId:'fixture',entryId:'common-row'}]},common={items:[target]},commonFile='.local/common.json';x.put(commonFile,common);const metadataFile='.local/common-metadata-adapter.mjs';x.put(metadataFile,'fixture metadata source');
 const original={...target,existingEntry:a,originalEntryHash:entryHash(a),commonSenseCorrectionSource:commonFile,commonSenseSourceHash:objectHash(common),generationNotes:['Recheck the chosen POS and forms.'],metadataReview:{required:true},repairIssues:[]},originDir='.local/job/secondary/common-nva-repair',originQueue='.local/queues/original-common.json',originInput={items:[original]},bank={words:{},books:[]};x.put(originQueue,originInput);x.put('.local/job/published-bank.json',bank);
 const originManifest={stage:'common-nva-repair',mode:'repair',batchSize:5,items:[original],references:null,inputHash:objectHash(originInput),publishedBankHash:objectHash(bank)},protocolHash=metadataPipelineHash(createQualityAdapter().hash,[original],sha(fs.readFileSync(path.join(x.root,metadataFile)))),originState={kind:'compact-openai-vocabulary',mode:'repair',model:'gpt-6.1-sol',protocolHash,fingerprint:secondaryFingerprint([original],{mode:'repair',batchSize:5,protocolHash,publishedWords:bank.words}),records:{1:{ids:['worthy'],status:'failed',phase:'generate',error:'OpenAI transport failed; original unknown reservation retained',originalHashes:[{entryId:'worthy',entryHash:entryHash(a)}]}},accepted:[],rejected:[],lastRun:{stopped:null},humanReviewed:false,publicationApproved:false};
 x.put(originDir+'/manifest.json',originManifest);x.put(originDir+'/0001/state.json',originState);x.put(originDir+'/summary.json',{stage:'common-nva-repair',target:1,processed:1,manifestHash:objectHash(originManifest),chunks:{'0001':{status:'complete',input:1,generated:0,pending:1,output:'content/proposals/missing-original-common.json'}}});
 const p=phase(x,'secondary-closeout-repair-published-metadata-12345678',a,c,{acceptance}),wrapper={...original,stage:'common-nva-repair',chunk:'0001',recordId:'1',input:original,originalAdapterHash:protocolHash,originalStateSHA:sha(fs.readFileSync(path.join(x.root,originDir+'/0001/state.json'))),evidence:{manifestPath:originDir+'/manifest.json',manifestSHA:sha(fs.readFileSync(path.join(x.root,originDir+'/manifest.json'))),statePath:originDir+'/0001/state.json',stateSHA:sha(fs.readFileSync(path.join(x.root,originDir+'/0001/state.json'))),recordPath:originDir+'/0001/state.json#/records/1'}};
 const refresh=()=>{const doc={items:[wrapper]};x.put(p.queueFile,doc);p.manifest.items=doc.items;p.manifest.inputHash=objectHash(doc);p.manifest.metadata=true;x.put(p.dir+'/manifest.json',p.manifest);const summary=x.get(p.dir+'/summary.json');summary.manifestHash=objectHash(p.manifest);x.put(p.dir+'/summary.json',summary);const qualityFile='content/quality/openai-full-secondary-closeout-repair-published-metadata-12345678-0001.json',quality=x.get(qualityFile);quality.manifestHash=objectHash(p.manifest);x.put(qualityFile,quality);};refresh();
 return {a,c,wrapper,refresh,originDir,originState,originQueue,options:{root:x.root,jobDir:'.local/job',commonTargetsFile:commonFile,queueFiles:{'common-nva-repair':originQueue,'secondary-closeout-repair-published-metadata-12345678':p.queueFile}}};
}

test('an accepted generic A-to-C repair inherits verified common intent when the original common request produced no B',t=>{
 const x=fixture(t),source=failedCommonThenGeneric(x),result=main({...source.options,outDir:'.local/verified-common'});assert.equal(result.changes,1);const row=x.get('.local/verified-common/report.json').entries.find(r=>r.id==='worthy');assert.equal(row.priority,'common');assert.equal(row.selectedHash,entryHash(source.c));assert.equal(row.chain.length,1);assert.equal(row.chain[0].from,entryHash(source.a));const candidate=row.candidates.find(c=>c.evidence.stage.startsWith('secondary-closeout-'));assert.equal(candidate.evidenceErrors.length,0);assert.equal(candidate.priority,'common');assert.equal(candidate.evidence.commonPriorityProvenance.grantsAcceptance,false);assert.equal(candidate.evidence.commonPriorityProvenance.grantsReachability,false);assert.equal(x.get('.local/verified-common/report.json').snapshot.inheritedCommonCodeSources.length,1);
 const rejected=fixture(t),pending=failedCommonThenGeneric(rejected,{acceptance:'rejected'});assert.equal(main({...pending.options,outDir:'.local/rejected-common'}).changes,0);assert.equal(rejected.get('.local/rejected-common/report.json').entries.find(r=>r.id==='worthy').status,'awaiting-common-revision');
});

test('forged common SHA, queue, original fingerprint or target labels never grant inherited common priority',t=>{
 for(const mutation of ['state-SHA','queue','fingerprint','target']){
  const x=fixture(t),s=failedCommonThenGeneric(x);if(mutation==='state-SHA')s.wrapper.evidence.stateSHA='f'.repeat(64);
  if(mutation==='queue'){const input=x.get(s.originQueue);input.items[0].hint='Changed unbound queue';x.put(s.originQueue,input);}
  if(mutation==='fingerprint'){s.originState.fingerprint='f'.repeat(64);x.put(s.originDir+'/0001/state.json',s.originState);const digest=sha(fs.readFileSync(path.join(x.root,s.originDir+'/0001/state.json')));s.wrapper.originalStateSHA=digest;s.wrapper.evidence.stateSHA=digest;}
  if(mutation==='target')s.wrapper.meaning='另一义项';s.refresh();assert.equal(main({...s.options,outDir:'.local/forged-'+mutation}).changes,0);const rows=x.get('.local/forged-'+mutation+'/report.json').entries.find(r=>r.id==='worthy').candidates;assert(rows.some(c=>c.evidenceErrors.some(e=>e.startsWith('unverified-inherited-common-priority:'))));assert(!rows.some(c=>c.evidence.commonPriorityProvenance));
 }
});

test('metadata fields and family provenance alone remain generic and cannot override a reserved common target',t=>{
 for(const origin of [undefined,'family-nva']){const x=fixture(t),s=failedCommonThenGeneric(x);if(origin===undefined)delete s.wrapper.stage;else s.wrapper.stage=origin;s.refresh();assert.equal(main({...s.options,outDir:'.local/ordinary-metadata'}).changes,0);const candidate=x.get('.local/ordinary-metadata/report.json').entries.find(r=>r.id==='worthy').candidates.find(c=>c.evidence.stage.startsWith('secondary-closeout-'));assert.equal(candidate.priority,'generic');assert.equal(candidate.evidence.commonPriorityProvenance,undefined);}
});

function additionalTargets(x,items){
 const sourceFile='content/quality/extra-source.json',reviewFile='content/quality/extra-review.json',targetsFile='.local/extra-common.json';
 x.put(sourceFile,{kind:'agent-review',frozen:true,humanReviewed:false,publicationApproved:false,items:items.map(({id,word,pos,meaning})=>({id,word,pos,meaning,evidence:'Frozen dictionary sense review.'}))});
 const document={frozen:true,humanReviewed:false,publicationApproved:false,items},review={frozen:true,humanReviewed:false,publicationApproved:false,sourceEvidence:{file:sourceFile,sha256:sha(fs.readFileSync(path.join(x.root,sourceFile)))},items:items.map(target=>({id:target.id,targetHash:objectHash(target),word:target.word,pos:target.pos,meaning:target.meaning}))};
 const refresh=()=>{x.put(reviewFile,review);document.sourceReview={file:reviewFile,sha256:sha(fs.readFileSync(path.join(x.root,reviewFile)))};x.put(targetsFile,document);};refresh();return {targetsFile,reviewFile,sourceFile,review,document,refresh};
}

test('additional common targets select a new accepted correction without changing original common provenance or queue projections',t=>{
 const x=fixture(t),s=failedCommonThenGeneric(x),a=entry('logo');a.senses[0].pos='n.';a.senses[0].meaning='连合活字';x.put('content/drafts/base.json',[s.a,a]);
 const d=revise(a,'new common sense');d.senses[0].meaning='标志';const extra=additionalTargets(x,[{id:'logo',word:'logo',pos:'n.',meaning:'标志',sourceRefs:[{sourceId:'family',entryId:'logo'}]}]),p=phase(x,'common-extra-six-repair',a,d),options={...s.options,queueFiles:{...s.options.queueFiles,'common-extra-six-repair':p.queueFile}},originalSHA=sha(fs.readFileSync(path.join(x.root,'.local/common.json')));
 assert.equal(main({...options,outDir:'.local/base-targets-only'}).changes,1);
 assert.equal(main({...options,additionalCommonTargetsFile:extra.targetsFile,outDir:'.local/with-additional-targets'}).changes,2);
 const report=x.get('.local/with-additional-targets/report.json'),worthy=report.entries.find(row=>row.id==='worthy'),logo=report.entries.find(row=>row.id==='logo');assert.equal(worthy.selectedHash,entryHash(s.c));assert(worthy.candidates.some(c=>c.evidence.commonPriorityProvenance));assert.equal(logo.selectedHash,entryHash(d));assert.equal(logo.priority,'common');assert.equal(report.snapshot.commonTargets.sha256,originalSHA);assert.equal(report.snapshot.additionalCommonTargets.file,extra.targetsFile);assert.equal(report.additionalCommonTargets.verifiedTargets[0].targetHash,objectHash(extra.document.items[0]));assert.equal(sha(fs.readFileSync(path.join(x.root,'.local/common.json'))),originalSHA);
});

test('additional targets do not grant acceptance or raise generic metadata priority and require the corrected POS and meaning',t=>{
 for(const situation of ['rejected','generic','wrong-pos','wrong-meaning']){const x=fixture(t),a=entry('terminate');a.senses[0].pos='adj.';a.senses[0].meaning='有结尾的';x.put('content/drafts/base.json',[a]);const d=revise(a,'new terminal');d.senses[0].pos=situation==='wrong-pos'?'adj.':'v.';d.senses[0].meaning=situation==='wrong-meaning'?'俯视':'终止';const extra=additionalTargets(x,[{id:'terminate',word:'terminate',pos:'v.',meaning:'终止'}]),stage=situation==='generic'?'generic-metadata':'common-extra-six-repair',p=phase(x,stage,a,d,{acceptance:situation==='rejected'?'rejected':'accepted'});const result=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',additionalCommonTargetsFile:extra.targetsFile,queueFiles:{[stage]:p.queueFile},outDir:'.local/additional-'+situation});assert.equal(result.changes,0,situation);assert.equal(x.get('.local/additional-'+situation+'/report.json').entries[0].status,'awaiting-common-revision',situation);}
});

test('additional target files fail closed on stale review/source bindings, changed targets, duplicates or original target overlap',t=>{
 for(const mutation of ['review-SHA','source-SHA','target','duplicate','original-overlap']){const x=fixture(t),target={id:'logo',word:'logo',pos:'n.',meaning:'标志'},extra=additionalTargets(x,[target]);if(mutation==='review-SHA')extra.document.sourceReview.sha256='f'.repeat(64);if(mutation==='source-SHA'){extra.review.sourceEvidence.sha256='f'.repeat(64);extra.refresh();}if(mutation==='target')target.meaning='另一义项';if(mutation==='duplicate'){extra.review.items.push(copy(extra.review.items[0]));extra.refresh();}if(mutation==='original-overlap')x.put('.local/common.json',{items:[target]});x.put(extra.targetsFile,extra.document);assert.throws(()=>main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',additionalCommonTargetsFile:extra.targetsFile,outDir:'.local/bad-additional'}),/Additional common targets/);assert.equal(fs.existsSync(path.join(x.root,'.local/bad-additional')),false);}
});

test('a frozen additional-target review can bind per-target primary URLs without inventing a local source-report hash',t=>{
 const x=fixture(t),target={id:'logo',word:'logo',pos:'n.',meaning:'标志'},extra=additionalTargets(x,[target]);delete extra.review.sourceEvidence;extra.review.items[0].sources=['https://dictionary.example.test/logo'];extra.refresh();
 const options={root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',additionalCommonTargetsFile:extra.targetsFile};assert.equal(main({...options,outDir:'.local/web-source-review'}).changes,0);const report=x.get('.local/web-source-review/report.json');assert.deepEqual(report.additionalCommonTargets.sourceEvidence,[]);assert(report.snapshot.inputFiles.some(row=>row.file===extra.reviewFile));
 delete extra.review.items[0].sources;extra.refresh();assert.throws(()=>main({...options,outDir:'.local/no-source-review'}),/missing row source evidence/);
});

function additionalEquivalence(x){
 const a=entry('logo');a.senses[0].pos='n.';a.senses[0].meaning='连合活字';x.put('content/drafts/base.json',[a]);const b=revise(a,'accepted common correction');b.senses[0].meaning='标志（代表公司的图形或符号）';
 const target={id:'logo',word:'logo',pos:'n.',meaning:'标志'},extra=additionalTargets(x,[target]),p=phase(x,'common-extra-six-repair',a,b),stateFile=p.dir+'/0001/state.json';
 const row={id:target.id,targetHash:objectHash(target),entryHash:entryHash(b),expected:{pos:target.pos,meaning:target.meaning},actual:{pos:'n.',meaning:b.senses[0].meaning},sourceState:{file:stateFile,sha256:sha(fs.readFileSync(path.join(x.root,stateFile))),recordId:'1'},agentEditorialDecision:'same-selected-common-sense',humanReviewed:false,publicationApproved:false};
 const reviewFile='content/quality/additional-equivalence-review.json',equivalenceFile='content/quality/additional-equivalence.json',review={frozen:true,humanReviewed:false,publicationApproved:false,items:[{...copy(row),word:target.word,sources:['https://dictionary.example.test/logo']}]},document={kind:'agent-editorial-common-meaning-equivalences',frozen:true,humanReviewed:false,publicationApproved:false,targetSource:{file:extra.targetsFile,sha256:sha(fs.readFileSync(path.join(x.root,extra.targetsFile)))},items:[row]},refresh=()=>{x.put(reviewFile,review);document.sourceReview={file:reviewFile,sha256:sha(fs.readFileSync(path.join(x.root,reviewFile)))};x.put(equivalenceFile,document);};refresh();
 return {a,b,p,target,extra,row,review,document,reviewFile,equivalenceFile,refresh,options:{root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',additionalCommonTargetsFile:extra.targetsFile,queueFiles:{'common-extra-six-repair':p.queueFile}}};
}

test('additional meaning equivalence selects only its exact accepted hash and leaves original target/equivalence documents separate',t=>{
 const x=fixture(t),s=additionalEquivalence(x);assert.equal(main({...s.options,outDir:'.local/additional-no-equivalence'}).changes,0);assert.equal(main({...s.options,additionalCommonMeaningEquivalencesFile:s.equivalenceFile,outDir:'.local/additional-equivalent'}).changes,1);const report=x.get('.local/additional-equivalent/report.json');assert.equal(report.entries[0].selectedHash,entryHash(s.b));assert.equal(report.additionalCommonMeaningEquivalences.verifiedMappings.length,1);assert.equal(report.commonMeaningEquivalences,undefined);assert(report.snapshot.inputFiles.some(source=>source.file===s.reviewFile));
 const other=revise(s.b,'unreviewed same-label newer hash'),p=phase(x,'common-extra-later',s.b,other);assert.equal(main({...s.options,queueFiles:{...s.options.queueFiles,'common-extra-later':p.queueFile},additionalCommonMeaningEquivalencesFile:s.equivalenceFile,outDir:'.local/additional-no-generalization'}).changes,1);const later=x.get('.local/additional-no-generalization/report.json').entries[0];assert.equal(later.selectedHash,entryHash(s.b));assert(later.candidates.find(c=>c.entryHash===entryHash(other)).targetErrors.includes('common-target-mismatch'));
});

test('additional equivalences refuse wrong target pools, stale accepted sources, rejected content and missing or contradictory independent primary reviews',t=>{
 for(const mutation of ['original-pool','target-SHA','state-SHA','rejected','missing-review','review-SHA','review-label','duplicate-review']){const x=fixture(t),s=additionalEquivalence(x);if(mutation==='original-pool')s.document.targetSource={file:'.local/common.json',sha256:sha(fs.readFileSync(path.join(x.root,'.local/common.json')))};if(mutation==='target-SHA')s.document.targetSource.sha256='f'.repeat(64);if(mutation==='state-SHA')s.row.sourceState.sha256='f'.repeat(64);if(mutation==='rejected'){const file=s.row.sourceState.file,state=x.get(file);state.rejected=state.accepted;state.accepted=[];x.put(file,state);s.row.sourceState.sha256=sha(fs.readFileSync(path.join(x.root,file)));}if(mutation==='review-label'){s.review.items[0].actual.meaning='another sense';s.refresh();}if(mutation==='duplicate-review'){s.review.items.push(copy(s.review.items[0]));s.refresh();}if(mutation==='missing-review')delete s.document.sourceReview;if(mutation==='review-SHA')s.document.sourceReview.sha256='f'.repeat(64);x.put(s.equivalenceFile,s.document);assert.throws(()=>main({...s.options,additionalCommonMeaningEquivalencesFile:s.equivalenceFile,outDir:'.local/bad-additional-equivalence'}),/Common meaning equivalence/,mutation);assert.equal(fs.existsSync(path.join(x.root,'.local/bad-additional-equivalence')),false);}
});

test('a rejected expanded common label is a source-verified generic lineage bridge to a later exact accepted target, never an accepted endpoint',()=>{
 const a=entry('oversee');a.senses[0].meaning='俯视';const c=revise(a,'old-C'),d=revise(c,'rejected-D'),e=revise(d,'accepted-E');d.senses[0].meaning='监督；监管工作以确保正确完成';e.senses[0].meaning='监督';const target={id:'oversee',word:'oversee',pos:'v.',meaning:'监督'},base=candidate(a,c),bridge=candidate(c,d,{priority:'common',acceptance:'rejected'}),last=candidate(d,e,{priority:'common'}),options={canonicalEntries:[canonical(a)],commonTargets:[target],candidates:[base,bridge,last]};
 const plan=planRevisionInventory(options);assert.equal(plan.selections[0].newEntryHash,entryHash(e));assert.equal(plan.selections[0].chain.length,3);assert.equal(plan.entries[0].priority,'common');const middle=plan.entries[0].candidates.find(row=>row.entryHash===entryHash(d));assert.deepEqual(middle.evidenceErrors,[]);assert.deepEqual(middle.targetErrors,['common-target-mismatch']);assert.equal(middle.priority,'generic');assert.equal(middle.declaredPriority,'common');assert.equal(middle.acceptance,'rejected');
 for(const changes of [{...bridge,evidenceErrors:['stale-source-state']},{...bridge,parentHash:'f'.repeat(64)},{...bridge,entry:{...d,version:2}}])assert.equal(planRevisionInventory({...options,candidates:[base,changes,last]}).selections.length,0);
 for(const acceptance of ['rejected','reviewIncomplete','accepted'])assert.equal(planRevisionInventory({...options,candidates:[base,{...bridge,acceptance}]}).selections.length,0,acceptance+' wrong-label endpoint');
 assert.equal(planRevisionInventory({...options,candidates:[base,bridge,{...last,acceptance:'rejected'}]}).selections.length,0);assert.equal(planRevisionInventory({...options,candidates:[base,bridge,{...last,priority:'generic'}]}).selections.length,0,'wrong-label bridge must not grant common rank');
 const wrongPos=copy(d);wrongPos.senses[0].pos='n.';assert.equal(planRevisionInventory({...options,candidates:[base,candidate(c,wrongPos,{priority:'common'})]}).selections.length,0);
});

test('filesystem oversee A-to-C-to-expanded-rejected-D-to-exact-accepted-E preserves source checks and resolves the actual failure shape',t=>{
 const x=fixture(t),a=entry('oversee');a.senses[0].meaning='俯视';x.put('content/drafts/base.json',[a]);const c=revise(a,'C'),d=revise(c,'D'),e=revise(d,'E');d.senses[0].meaning='监督；监管工作以确保正确完成';e.senses[0].meaning='监督';const extra=additionalTargets(x,[{id:'oversee',word:'oversee',pos:'v.',meaning:'监督'}]),pc=phase(x,'generic-old-repair',a,c),pd=phase(x,'common-extra-six-repair',c,d,{acceptance:'rejected'}),pe=phase(x,'common-extra-oversee-retry',d,e),options={root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',additionalCommonTargetsFile:extra.targetsFile,queueFiles:{'generic-old-repair':pc.queueFile,'common-extra-six-repair':pd.queueFile,'common-extra-oversee-retry':pe.queueFile}},before=fs.readFileSync(path.join(x.root,'content/drafts/base.json'));
 assert.equal(main({...options,outDir:'.local/oversee-fixed'}).changes,1);const row=x.get('.local/oversee-fixed/report.json').entries[0];assert.equal(row.selectedHash,entryHash(e));assert.equal(row.unreachable.length,0);assert.deepEqual(row.chain.map(edge=>edge.to),[entryHash(c),entryHash(d),entryHash(e)]);assert.equal(row.chain[1].acceptance,'rejected');assert.deepEqual(fs.readFileSync(path.join(x.root,'content/drafts/base.json')),before);
 pd.state.records[1].originalHashes[0].entryHash='f'.repeat(64);x.put(pd.dir+'/0001/state.json',pd.state);const qfile='content/quality/openai-full-common-extra-six-repair-0001.json',quality=x.get(qfile);quality.stateHash=objectHash(pd.state);x.put(qfile,quality);assert.equal(main({...options,outDir:'.local/oversee-bad-parent'}).changes,0);const blocked=x.get('.local/oversee-bad-parent/report.json').entries[0];assert(blocked.candidates.find(c=>c.entryHash===entryHash(d)).evidenceErrors.includes('repair-original-hash-mismatch'));assert(blocked.unreachable.some(c=>c.entryHash===entryHash(e)));
});

function rawRepairChunk(x){
 const ids=['adjust','alter','amend','adapt','align'],originals=ids.map(id=>entry(id)),words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(x=>x!==id)}])),bank={words,books:[]},stage='secondary-closeout-repair-published-metadata-raw',dir='.local/job/secondary/'+stage,queueFile='.local/raw-repair-queue.json';x.put('content/drafts/base.json',originals);x.put('.local/job/published-bank.json',bank);x.put('.local/common-metadata-adapter.mjs','fixed raw repair metadata');
 const wrappers=originals.map(original=>({id:original.id,word:original.word,pos:'v.',meaning:'调整',existingEntry:original,originalEntryHash:entryHash(original),generationNotes:['Fix this paid draft.'],metadataReview:{required:true}})),queue={metadata:true,items:wrappers},manifest={stage,items:wrappers,references:null,metadata:true,mode:'repair',batchSize:5,inputHash:objectHash(queue),publishedBankHash:objectHash(bank)},triples=[['protect','borrow','reduce'],['protect','borrow','attend'],['protect','reduce','attend'],['protect','reduce','attend'],['borrow','reduce','attend']],values=ids.map((id,index)=>({id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ the seat before the next trip.',translation:'请在下次出发前调整座位。'},{cloze:'You can ____ this setting to fit the room.',translation:'你可以调整这个设置以适合房间。'},{cloze:'We should ____ the volume before the music starts.',translation:'音乐开始前，我们应该调整音量。'}],distractors:triples[index],collocations:[]}})),metadataSHA=sha(fs.readFileSync(path.join(x.root,'.local/common-metadata-adapter.mjs'))),protocolHash=metadataPipelineHash(createQualityAdapter().hash,wrappers,metadataSHA),state={kind:'compact-openai-vocabulary',mode:'repair',model:'gpt-6.1-sol',protocolHash,fingerprint:secondaryFingerprint(wrappers,{mode:'repair',batchSize:5,protocolHash,publishedWords:words}),records:{1:{ids,status:'failed',phase:'generate',error:'adapt and amend repeat an unordered distractor triple',originalHashes:originals.map(e=>({entryId:e.id,entryHash:entryHash(e)})),generateResponse:{entries:values},generateRawResponse:{content:JSON.stringify({entries:values}),finishReason:'stop'}}},accepted:[],rejected:[],lastRun:{stopped:null},humanReviewed:false,publicationApproved:false};
 x.put(queueFile,queue);x.put(dir+'/manifest.json',manifest);const stateFile=dir+'/0001/state.json',refresh=()=>{x.put(stateFile,state);};refresh();x.put(dir+'/summary.json',{stage,target:5,processed:5,manifestHash:objectHash(manifest),chunks:{'0001':{status:'complete',input:5,generated:0,pending:5,output:'content/proposals/raw-batch-not-exported.json'}}});return {stage,dir,state,stateFile,values,bank,originals,refresh,options:{root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:{[stage]:queueFile}}};
}

test('repair raw C supplies only nonaccepting A-to-C bridges, permitting a later exact accepted review or repair descendant',t=>{
 const x=fixture(t),source=rawRepairChunk(x),before=fs.readFileSync(path.join(x.root,source.stateFile));const first=main({...source.options,outDir:'.local/raw-only'});assert.equal(first.changes,0);const row=x.get('.local/raw-only/report.json').entries.find(e=>e.id==='amend'),bridge=row.candidates[0],c=bridge.evidence.rawRecovery.entry;assert.equal(bridge.acceptance,'reviewIncomplete');assert.equal(bridge.sourceEvidence,null);assert.equal(bridge.evidence.rawRecovery.grantsAcceptance,false);assert(bridge.evidence.rawRecovery.wholeBatchProtocolErrors.includes('original-batch-repeated-distractor-triple'));assert.equal(bridge.evidence.rawRecovery.rawContentSHA256,sha(source.state.records[1].generateRawResponse.content));assert.equal(bridge.parentHash,entryHash(source.originals.find(e=>e.id==='amend')));assert.equal(bridge.evidenceErrors.length,0);assert.deepEqual(fs.readFileSync(path.join(x.root,source.stateFile)),before);
 const review=phase(x,'raw-C-review',c,c,{mode:'review'}),queues={...source.options.queueFiles,'raw-C-review':review.queueFile};const reviewed=main({...source.options,queueFiles:queues,outDir:'.local/raw-reviewed'});assert.equal(reviewed.changes,1);const reviewedRow=x.get('.local/raw-reviewed/report.json').entries.find(e=>e.id==='amend');assert.equal(reviewedRow.selectedHash,entryHash(c));assert.equal(reviewedRow.chain[0].acceptance,'reviewIncomplete');assert.equal(reviewedRow.acceptanceEvidence.length,1);
 const d=revise(c,'accepted-D'),repair=phase(x,'raw-C-repair',c,d);queues['raw-C-repair']=repair.queueFile;assert.equal(main({...source.options,queueFiles:queues,outDir:'.local/raw-descendant'}).changes,1);const selected=x.get('.local/raw-descendant/report.json').entries.find(e=>e.id==='amend');assert.deepEqual(selected.chain.map(edge=>[edge.from,edge.to]),[[bridge.parentHash,entryHash(c)],[entryHash(c),entryHash(d)]]);assert.equal(selected.selectedHash,entryHash(d));
});

test('raw repair bridges reject bad fingerprint, original hashes, ambiguous wire content and strict-normalizer identity errors',t=>{
 for(const mutation of ['fingerprint','original-hash','wire','wire-duplicate','schema']){
  const x=fixture(t),source=rawRepairChunk(x),record=source.state.records[1];
  if(mutation==='fingerprint')source.state.fingerprint='f'.repeat(64);
  if(mutation==='original-hash')record.originalHashes[0].entryHash='f'.repeat(64);
  if(mutation==='wire'||mutation==='wire-duplicate'){const raw=structuredClone(record.generateResponse);if(mutation==='wire-duplicate')raw.entries.push(structuredClone(raw.entries[0]));raw.entries.at(mutation==='wire-duplicate'?-1:0).sense.contexts[0].translation='矛盾的原始响应。';record.generateRawResponse.content=JSON.stringify(raw);}
  if(mutation==='schema'){record.generateResponse.entries[0].unexpectedIdentity='fake';record.generateRawResponse.content=JSON.stringify(record.generateResponse);}
  source.refresh();assert.equal(main({...source.options,outDir:'.local/raw-invalid-'+mutation}).changes,0,mutation);const report=x.get('.local/raw-invalid-'+mutation+'/report.json');assert(!report.entries.find(row=>row.id==='adjust')?.candidates.some(c=>c.evidence.rawRecovery),mutation);assert(report.sourceIssues.some(row=>row.reason==='repair-raw-bridge-unverified'&&row.id==='adjust'),mutation);
 }
});

test('filesystem inventory binds queue/state/original hashes and emits a valid dry-run A to B to D without changing inputs',t=>{
 const x=fixture(t),b=revise(x.a,'B'),d=revise(x.a,'D'),p=phase(x,'legacy-repair',x.a,b),q=phase(x,'primary-qa-repair',b,d),before=fs.readFileSync(path.join(x.root,'content/drafts/base.json'));
 const result=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/inventory',queueFiles:{'legacy-repair':p.queueFile,'primary-qa-repair':q.queueFile}});
 assert.equal(result.changes,1);const report=x.get('.local/inventory/report.json'),manifest=x.get('.local/inventory/manifest.json');assert.equal(report.entries[0].chain.length,2);assert.equal(report.counts.accepted,2);
 assert.equal(manifest.changes[0].newEntryHash,entryHash(d));assert.equal(manifest.changes[0].originalEntryHash,entryHash(x.a));assert.equal(manifest.changes[0].targetFile,'content/drafts/base.json');
 assert.equal(planDraftRevisions({root:x.root,manifestFile:'.local/inventory/manifest.json'}).counts.changed,1);assert.equal(x.get('.local/inventory/merge-dry-run.json').dryRun,true);assert.deepEqual(fs.readFileSync(path.join(x.root,'content/drafts/base.json')),before);
 assert.equal(x.get('.local/inventory/merge-dry-run.json').manifestSHA,sha(fs.readFileSync(path.join(x.root,'.local/inventory/manifest.json'))));
 assert.equal(report.entries[0].candidates[0].evidence.sourceQueue.sha256,sha(fs.readFileSync(path.join(x.root,p.queueFile))));assert.equal(fs.existsSync(path.join(x.root,'.local/draft-revision-merge.lock')),false);
 assert.throws(()=>main({root:x.root,outDir:'.local/inventory'}),/已存在/);
});

test('filesystem meaning equivalences pin frozen editorial evidence and fail closed on stale targets, source state, duplicate or unaccepted entries',t=>{
 const x=fixture(t),target={id:x.a.id,word:x.a.word,pos:'v.',meaning:'调整'},b=revise(x.a,'expanded');b.senses[0].meaning='调整（改变位置）';x.put('.local/common.json',{items:[target]});const p=phase(x,'common-nva-repair',x.a,b),equivFile='content/quality/equivalences.json',stateFile=p.dir+'/0001/state.json';
 const row={id:x.a.id,targetHash:objectHash(target),entryHash:entryHash(b),expected:{pos:'v.',meaning:'调整'},actual:{pos:'v.',meaning:b.senses[0].meaning},sourceState:{file:stateFile,sha256:sha(fs.readFileSync(path.join(x.root,stateFile))),recordId:'1'},agentEditorialDecision:'same-selected-common-sense',humanReviewed:false,publicationApproved:false};
 const document={kind:'agent-editorial-common-meaning-equivalences',frozen:true,humanReviewed:false,publicationApproved:false,targetSource:{file:'.local/common.json',sha256:sha(fs.readFileSync(path.join(x.root,'.local/common.json')))},items:[row]};x.put(equivFile,document);
 const options={root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:{'common-nva-repair':p.queueFile}};assert.equal(main({...options,outDir:'.local/without'}).changes,0);
 assert.equal(main({...options,commonMeaningEquivalencesFile:equivFile,outDir:'.local/with'}).changes,1);const report=x.get('.local/with/report.json');assert.equal(report.counts.accepted,1);assert.equal(report.entries[0].priority,'common');assert(report.snapshot.inputFiles.some(r=>r.file===equivFile));assert.equal(report.commonMeaningEquivalences.verifiedMappings.length,1);
 const cases=[d=>d.frozen=false,d=>d.items.push(copy(row)),d=>d.items[0].targetHash='f'.repeat(64),d=>d.items[0].sourceState.sha256='f'.repeat(64),d=>d.items[0].actual.meaning='另一义项'];
 cases.forEach((mutate,i)=>{const bad=copy(document);mutate(bad);x.put(equivFile,bad);assert.throws(()=>main({...options,commonMeaningEquivalencesFile:equivFile,outDir:'.local/bad-'+i}),/Common meaning equivalence/);});
 const state=copy(p.state);state.rejected=state.accepted;state.accepted=[];x.put(stateFile,state);const rejected=copy(document);rejected.items[0].sourceState.sha256=sha(fs.readFileSync(path.join(x.root,stateFile)));x.put(equivFile,rejected);assert.throws(()=>main({...options,commonMeaningEquivalencesFile:equivFile,outDir:'.local/unaccepted'}),/accepted entry hash mismatch/);
 assert.deepEqual(parseRevisionInventoryArgs(['--common-meaning-equivalences-file',equivFile]),{commonMeaningEquivalencesFile:equivFile});
});

test('a newly named reviewProjection phase binds original wrappers and accepts reachable B after failed repair',t=>{
 const x=fixture(t),b=revise(x.a,'B'),p=phase(x,'legacy-repair',x.a,b,{acceptance:'rejected'}),q=phase(x,'secondary-closeout-review-published',b,b,{mode:'review'}),queues={'legacy-repair':p.queueFile,'secondary-closeout-review-published':q.queueFile};
 const result=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:queues,outDir:'.local/inventory'});assert.equal(result.changes,1);
 const row=x.get('.local/inventory/report.json').entries[0];assert.equal(row.selectedHash,entryHash(b));assert.equal(row.priority,'generic');assert.equal(row.acceptanceEvidence.length,1);assert(row.candidates.every(c=>c.evidenceErrors.length===0));
 const manifest=x.get(q.dir+'/manifest.json');delete manifest.adapterItems;x.put(q.dir+'/manifest.json',manifest);const summary=x.get(q.dir+'/summary.json');summary.manifestHash=objectHash(manifest);x.put(q.dir+'/summary.json',summary);
 assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:queues,outDir:'.local/invalid'}).changes,0);
});

test('stale originalHashes, queue projections, quality hashes and locked chunks remain unselected',t=>{
 for(const mutation of ['original','queue','quality','locked']){
  const x=fixture(t),p=phase(x,'legacy-repair',x.a,revise(x.a,'B'));
  if(mutation==='original'){p.state.records[1].originalHashes[0].entryHash='f'.repeat(64);x.put(p.dir+'/0001/state.json',p.state);}
  if(mutation==='queue'){const q=x.get(p.queueFile);q.items[0].originalEntryHash='f'.repeat(64);x.put(p.queueFile,q);}
  if(mutation==='quality'){const f='content/quality/openai-full-legacy-repair-0001.json',q=x.get(f);q.stateHash='f'.repeat(64);x.put(f,q);}
  if(mutation==='locked')x.put(p.dir+'/0001/state.json.lock',{pid:123});
  const result=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:{'legacy-repair':p.queueFile},outDir:'.local/inventory'});assert.equal(result.changes,0);
  const report=x.get('.local/inventory/report.json');if(mutation==='locked')assert.equal(report.skipped[0].reason,'state-locked');else assert(report.entries[0].candidates.some(c=>c.evidenceErrors.length));
 }
});

test('frozen manual source/proposal hashes are mandatory and a common pending decision holds the old sense',t=>{
 const x=fixture(t),b=revise(x.a,'manual'),name='openai-final-primary-blind-sample-repairs-20261203.json';x.put('content/proposals/'+name,[b]);
 const source='.local/manual-source.json';x.put(source,[{entry:x.a}]);const sourceSHA=sha(fs.readFileSync(path.join(x.root,source)));
 x.put('content/quality/'+name,{humanReviewed:false,publicationApproved:false,sourceManifest:{path:source,sha256:sourceSHA},proposalFileSha256:sha(fs.readFileSync(path.join(x.root,'content/proposals/'+name))),entries:[{entryId:x.a.id,originalEntryHash:entryHash(x.a),proposedEntryHash:entryHash(b)}]});
 const r=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/first'});assert.equal(r.changes,1);assert.equal(x.get('.local/first/report.json').entries[0].priority,'manual');
 x.put('.local/common.json',{items:[{id:x.a.id,word:x.a.word,pos:'n.',meaning:'调整'}]});assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/second'}).changes,0);
 x.put(source,[]);assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/third'}).changes,0);const c=x.get('.local/third/report.json').entries[0].candidates[0];assert(c.evidenceErrors.some(e=>e.startsWith('stale-source-file')));
});

test('final five-word audit supports separate source SHA fields, but frozen:false cannot be promoted',t=>{
 const x=fixture(t),b=revise(x.a,'manual'),name='openai-final-primary-blind-repairs-20261203.json';x.put('content/proposals/'+name,[b]);
 const stateFile='.local/manual/state.json';x.put(stateFile,{accepted:[{entry:x.a}]});
 const audit={humanReviewed:false,publicationApproved:false,frozen:false,proposal:{path:'content/proposals/'+name,sha256:sha(fs.readFileSync(path.join(x.root,'content/proposals/'+name)))},entries:[{entryId:x.a.id,originalEntryHash:entryHash(x.a),proposedEntryHash:entryHash(b),sourceState:stateFile,sourceStateSha256:sha(fs.readFileSync(path.join(x.root,stateFile))),sourceDraft:'content/drafts/base.json',sourceDraftSha256:sha(fs.readFileSync(path.join(x.root,'content/drafts/base.json')))}]};x.put('content/quality/'+name,audit);
 assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/before-freeze'}).changes,0);
 assert.deepEqual(x.get('.local/before-freeze/report.json').entries[0].candidates[0].evidenceErrors,['manual-proposal-not-frozen']);
 audit.frozen=true;x.put('content/quality/'+name,audit);assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',outDir:'.local/after-freeze'}).changes,1);
});

test('new generation insertion needs an independent state pointer and cannot create a main/protected ID',t=>{
 const x=fixture(t),fresh=entry('amend'),p=phase(x,'editorial-nva',null,fresh,{mode:'generate'});
 const result=main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:{'editorial-nva':p.queueFile},outDir:'.local/first'});assert.equal(result.changes,1);
 const change=x.get('.local/first/manifest.json').changes[0];assert.equal(change.expectedAbsent,true);assert.equal(change.originalEntryHash,null);assert.equal(change.sourceEvidence.entryPointer,'/accepted/0/entry');assert.equal(planDraftRevisions({root:x.root,manifestFile:'.local/first/manifest.json'}).counts.changed,1);
 x.put('content/published-ids.json',[fresh.id]);assert.equal(main({root:x.root,jobDir:'.local/job',commonTargetsFile:'.local/common.json',queueFiles:{'editorial-nva':p.queueFile},outDir:'.local/second'}).changes,0);
});

test('CLI accepts only planning parameters and output cannot overwrite content, evidence or a linked directory',t=>{
 assert.deepEqual(parseRevisionInventoryArgs(['--out-dir','.local/new','--job-dir','.local/job']),{outDir:'.local/new',jobDir:'.local/job'});assert.throws(()=>parseRevisionInventoryArgs(['--apply']));
 assert.deepEqual(parseRevisionInventoryArgs(['--additional-common-targets-file','.local/extra-common.json']),{additionalCommonTargetsFile:'.local/extra-common.json'});
 assert.deepEqual(parseRevisionInventoryArgs(['--additional-common-meaning-equivalences-file','.local/extra-equivalent.json']),{additionalCommonMeaningEquivalencesFile:'.local/extra-equivalent.json'});
 const x=fixture(t);assert.throws(()=>main({root:x.root,outDir:'content/drafts/changed'}),/仅允许/);assert.throws(()=>main({root:x.root,outDir:'.local/../content/new'}),/相对路径/);assert.throws(()=>main({root:x.root,outDir:'.local/new',insertionTargetFile:'content/words/bad.json'}),/content\/drafts/);
});
