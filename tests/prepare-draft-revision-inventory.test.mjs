import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {planRevisionInventory,main,parseRevisionInventoryArgs} from '../scripts/prepare-draft-revision-inventory.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
import {planDraftRevisions} from '../scripts/merge-vocabulary-draft-revisions.mjs';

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
 const x=fixture(t);assert.throws(()=>main({root:x.root,outDir:'content/drafts/changed'}),/仅允许/);assert.throws(()=>main({root:x.root,outDir:'.local/../content/new'}),/相对路径/);assert.throws(()=>main({root:x.root,outDir:'.local/new',insertionTargetFile:'content/words/bad.json'}),/content\/drafts/);
});
