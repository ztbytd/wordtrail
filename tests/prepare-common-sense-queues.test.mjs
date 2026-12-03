import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {prepareCommonSenseQueues,main,FINAL_TARGETS_FILE} from '../scripts/prepare-common-sense-queues.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
const sha=value=>createHash('sha256').update(value).digest('hex'),hash=value=>sha(JSON.stringify(value));
const sourceRefs=[{sourceId:'fixture',entryId:'source-row',bookId:'cet4'}];
const words=Object.fromEntries([['ancient','古代的'],['narrow','狭窄的'],['rapid','迅速的'],['silent','安静的']].map(([id,meaning])=>[id,{id,word:id,pos:'adj.',meaning,contexts:[{cloze:'The ____ room has a high ceiling.',translation:'这个房间有很高的天花板。'},{cloze:'I saw a ____ room in that building.',translation:'我在那栋建筑中看到了一个房间。'}],distractors:['ancient','narrow','rapid','silent'].filter(other=>other!==id)}]));
const references=[['often','经常'],['soon','不久'],['quietly','安静地'],['slowly','缓慢地']].map(([id,meaning])=>({id,word:id,pos:'adv.',meaning,status:'reference',sourceRefs}));
function target(id='modern',pos='adj.'){
 return {id,word:id,kind:'word',currentPos:'n.',currentMeaning:'旧名词义',pos,meaning:pos==='adj.'?'现代的':'足够',hint:pos+' Selected teaching sense. '+ 'Full hint must remain intact. '.repeat(8),reason:'Replace an uncommon nominal reading.',sourceRefs,metadataReview:{phonetic:{referencePronunciation:{ipa:'old-legacy',variety:'unspecified'},requiresFreshDraftUsUkReview:true,note:'All old IPA must be independently rechecked.'},forms:{mustNotCopyForSelectedSense:[id+'s'],safeFormsFromFixedReference:[],notes:'Check only true inflections of the selected sense.'},generationRoute:{mode:pos==='adv.'?'reference':'published-nva-bank',requirements:'Use the selected real POS bank.'}}};
}
function entry(id='modern',pos='adj.'){
 return {id,word:id,status:'draft',version:1,phonetic:{us:'/fresh-us/',uk:'/fresh-uk/'},senses:[{id,pos,meaning:pos==='adj.'?'现代的':'足够',contexts:[{cloze:'The ____ house has automatic lighting and computer controls.',translation:'这所房屋有自动照明和电脑控制。'},{cloze:'This ____ hospital uses recently developed medical equipment.',translation:'这家医院使用新近开发的医疗设备。'}],distractors:['ancient','narrow','rapid']}]};
}
const options=items=>({targets:{schema:1,items},publishedWords:words,references,canonicalDrafts:[]});
function proof(input,existing){
 const manifest={stage:'primary-generation-gaps',mode:'generate',batchSize:1,priorityOverrides:{sourceHash:hash(input.targets)},items:input.targets.items.map(item=>({...structuredClone(item),commonSenseCorrectionSource:FINAL_TARGETS_FILE}))};
 const state={kind:'compact-openai-vocabulary',mode:'generate',lastRun:{stopped:null},accepted:[{entry:structuredClone(existing),entryHash:entryHash(existing)}],rejected:[]};
 return {manifest,state,complete:true,manifestFile:'.local/job/secondary/primary-generation-gaps/manifest.json',manifestSHA:hash(manifest),stateFile:'.local/job/secondary/primary-generation-gaps/0001/state.json',stateSHA:hash(state),inputIds:[existing.id]};
}

test('canonical drafts always need repair without explicit overlay proof, preserving full notes, forms and hashes',()=>{
 const t=target(),existing=entry();existing.forms=['moderns'];existing.phonetic={us:'/old-noun/',uk:'/old-noun/'};const input=options([t]);input.canonicalDrafts=[{entry:existing,file:'content/drafts/old.json',fileSHA:'a'.repeat(64)}];const before=JSON.stringify(input),plan=prepareCommonSenseQueues(input),[queued]=plan.queues.nvaRepair.items;
 assert.equal(plan.counts.nvaRepair,1);assert.equal(plan.counts.retained,0);assert.equal(queued.originalEntryHash,entryHash(existing));assert.deepEqual(queued.existingEntry,existing);assert.equal(queued.input.hint,t.hint);assert(queued.hint.length>140);assert(queued.generationNotes.includes(t.hint));assert.deepEqual(queued.metadataRecheckInstructions,t.metadataReview);assert(queued.repairIssues.some(issue=>issue.includes('moderns')));assert(queued.repairIssues.some(issue=>issue.includes('old-noun')));assert.equal(JSON.stringify(input),before);assert.equal(queued.humanReviewed,false);assert.equal(queued.publicationApproved,false);
 // Target's semantic default kind is compatible, but must not add an absent
 // canonical identity field that the final strict merge would reject.
 assert.equal(Object.hasOwn(queued,'kind'),false);assert.equal(Object.hasOwn(queued,'caseSensitive'),false);assert.equal(Object.hasOwn(queued,'variants'),false);assert.equal(queued.version,1);
});

test('four routes are ID-exclusive and reference drafts stay explicitly dependency-pending',()=>{
 const ts=[target('modern'),target('recent'),target('enough','adv.'),target('meanwhile','adv.')],input=options(ts);input.canonicalDrafts=[entry('modern'),entry('meanwhile','adv.')];const plan=prepareCommonSenseQueues(input);
 assert.deepEqual(Object.fromEntries(['nvaGenerate','nvaRepair','referenceGenerate','referenceRepair','conflicts'].map(name=>[name,plan.counts[name]])),{nvaGenerate:1,nvaRepair:1,referenceGenerate:1,referenceRepair:1,conflicts:0});assert.equal(plan.counts.uniqueTargets,4);
 const all=Object.values(plan.queues).flatMap(queue=>queue.items);assert.equal(new Set(all.map(item=>item.id)).size,4);assert.equal(plan.queues.referenceGenerate.requiresClosure,true);assert.equal(plan.queues.referenceRepair.requiresClosure,true);assert.deepEqual(plan.queues.referenceRepair.references,references);assert(plan.references.every(ref=>ref.status==='reference'&&!ref.contexts));assert.equal(plan.canonicalReplacementApproved,false);
});

test('retention requires the exact final document overlay and the accepted/canonical hash chain',()=>{
 const input=options([target()]),existing=entry();input.canonicalDrafts=[existing];input.overlayEvidence=[proof(input,existing)];const plan=prepareCommonSenseQueues(input);assert.equal(plan.counts.retained,1);assert.equal(plan.counts.nvaRepair,0);assert.equal(plan.retained[0].overlayEvidence.sourceHash,hash(input.targets));assert.equal(plan.retained[0].overlayEvidence.stateSHA,input.overlayEvidence[0].stateSHA);assert.equal(plan.retained[0].machineAcceptanceNotHumanApproval,true);assert.equal(plan.retained[0].humanReviewed,false);
});

test('stale source, mismatched input, missing/duplicate accepted evidence and non-draft status never retain',()=>{
 const changes=[p=>p.manifest.priorityOverrides.sourceHash='f'.repeat(64),p=>p.manifest.items[0].commonSenseCorrectionSource='different.json',p=>p.manifest.items[0].hint='wrong instructions',p=>p.manifest.items[0].reference={wrong:true},p=>p.manifest.stage='ordinary-generation',p=>p.state.accepted[0].entryHash='e'.repeat(64),p=>p.state.accepted[0].entry.forms=['changed'],p=>p.state.accepted[0].entry.status='published',p=>p.state.accepted.push(p.state.accepted[0]),p=>p.state.rejected=[p.state.accepted[0]],p=>p.complete=false,p=>p.locked=true,p=>p.state.lastRun.stopped='paused',p=>p.inputIds=['another'],p=>delete p.stateSHA];
 for(const change of changes){const input=options([target()]),existing=entry();input.canonicalDrafts=[existing];const p=proof(input,existing);change(p);input.overlayEvidence=[p];const plan=prepareCommonSenseQueues(input);assert.equal(plan.counts.retained,0);assert.equal(plan.counts.nvaRepair,1);}
});

test('known forbidden old-POS forms or a copied unspecified IPA are repair work even with an overlay claim',()=>{
 for(const change of [e=>e.forms=['moderns'],e=>e.phonetic.uk='/old-legacy/',e=>e.senses[0].pos='n.']){const input=options([target()]),existing=entry();change(existing);input.canonicalDrafts=[existing];input.overlayEvidence=[proof(input,existing)];const plan=prepareCommonSenseQueues(input);assert.equal(plan.counts.retained,0);assert.equal(plan.counts.nvaRepair,1);assert(plan.queues.nvaRepair.items[0].issues.length>1);}
});

test('published, duplicate, invalid and explicitly changed identities become conflicts instead of generation',()=>{
 for(const setup of [x=>x.publishedIds=['modern'],x=>x.publishedWords={...words,modern:{word:'modern'}},x=>x.targets.items.push(structuredClone(x.targets.items[0])),x=>x.canonicalDrafts=[entry(),entry()],x=>x.canonicalDrafts=[{...entry(),word:'different'}],x=>x.canonicalDrafts=[{...entry(),status:'reviewed'}],x=>x.canonicalDrafts=[{...entry(),senses:[]}],x=>x.targets.items[0].version=2,x=>x.targets.items[0].kind='phrase',x=>x.targets.items[0].caseSensitive=true,x=>x.targets.items[0].variants=['alternate']]){
  const input=options([target()]);input.canonicalDrafts=[entry()];setup(input);const plan=prepareCommonSenseQueues(input);assert.equal(plan.counts.conflicts,1);assert.equal(plan.counts.nvaGenerate,0);assert.equal(plan.counts.nvaRepair,0);assert.equal(plan.counts.retained,0);
 }
 const input=options([target()]),existing={...entry(),version:3,kind:'word',caseSensitive:true,variants:['ModernVariant']};delete input.targets.items[0].kind;input.canonicalDrafts=[existing];const [queued]=prepareCommonSenseQueues(input).queues.nvaRepair.items;assert.equal(queued.version,3);assert.equal(queued.caseSensitive,true);assert.deepEqual(queued.variants,['ModernVariant']);
});

test('unavailable candidate pools are reported as conflicts without laundering references into published content',()=>{
 const input=options([target()]);input.publishedWords={};let plan=prepareCommonSenseQueues(input);assert.equal(plan.counts.conflicts,1);assert.match(plan.queues.conflicts.items[0].issues[0],/candidate-bank/);
 const adv=options([target('enough','adv.')]);adv.references=references.slice(0,2);plan=prepareCommonSenseQueues(adv);assert.equal(plan.counts.conflicts,1);assert.equal(plan.counts.referenceGenerate,0);
});

test('main is read-only by default, reads only complete unlocked overlay chunks and writes only a new .local directory',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-common-queues-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-common-queues-'));fs.rmSync(root,{recursive:true,force:true});});
 const put=(file,value)=>{const name=path.join(root,file);fs.mkdirSync(path.dirname(name),{recursive:true});fs.writeFileSync(name,JSON.stringify(value,null,2)+'\n');return name;};
 const input=options([target()]),existing=entry(),overlay=proof(input,existing),jobDir='.local/job';put(FINAL_TARGETS_FILE,input.targets);put('.local/references.json',{references});put(jobDir+'/published-bank.json',{words});const draft=put('content/drafts/old.json',[existing]),manifest=put(jobDir+'/secondary/primary-generation-gaps/manifest.json',overlay.manifest),summary=put(jobDir+'/secondary/primary-generation-gaps/summary.json',{manifestHash:hash(overlay.manifest),chunks:{'0001':{status:'complete'},'0002':{status:'paused'}}}),state=put(jobDir+'/secondary/primary-generation-gaps/0001/state.json',overlay.state);put(jobDir+'/secondary/primary-generation-gaps/0002/state.json',{mustNotRead:'paused'});
 const tracked=[draft,manifest,summary,state].map(file=>[file,fs.readFileSync(file)]),args={root,jobDir:path.join(root,jobDir),referenceFile:'.local/references.json'};
 let plan=main(args);assert.equal(plan.counts.retained,1);assert.equal(plan.evidence.targets.sha256,sha(fs.readFileSync(path.join(root,FINAL_TARGETS_FILE))));assert.notEqual(plan.source.sourceHash,plan.evidence.targets.sha256);assert.equal(fs.existsSync(path.join(root,'content/reviews')),false);
 const outDir='.local/new-plan';plan=main({...args,outDir});assert.equal(plan.counts.retained,1);assert(fs.existsSync(path.join(root,outDir,'references.json')));assert(fs.existsSync(path.join(root,outDir,'nvaRepair.json')));assert.throws(()=>main({...args,outDir}),/新的/);assert.throws(()=>main({...args,outDir:'content/forbidden'}),/新的/);
 const lock=state+'.lock';fs.writeFileSync(lock,'owned live sentinel');plan=main(args);assert.equal(plan.counts.retained,0);assert.equal(plan.counts.nvaRepair,1);for(const [file,bytes] of tracked)assert.deepEqual(fs.readFileSync(file),bytes);
});
