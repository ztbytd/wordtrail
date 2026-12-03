import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {prepareFamilyQueues,main,parseFamilyQueueArgs,SETTLED_STAGES} from '../scripts/prepare-family-queues.mjs';

const sha=value=>createHash('sha256').update(value).digest('hex');
const sourceRefs=[{sourceId:'fixture',entryId:'parent:related:00',parentEntryId:'parent',bookId:'cet4',role:'family',includedInFormalDenominator:false}];
const definitions={
 'adj.':[['ancient','古代的'],['narrow','狭窄的'],['rapid','迅速的'],['silent','安静的']],
 'n.':[['source','来源'],['device','设备'],['entry','入口'],['frame','框架']]
};
const words=Object.fromEntries(Object.entries(definitions).flatMap(([pos,rows])=>rows.map(([id,meaning])=>[id,{id,word:id,pos,meaning,contexts:[{cloze:'The ____ object was placed near the open window.',translation:'那个物体放在敞开的窗户附近。'},{cloze:'We noticed the ____ object beside the large wooden door.',translation:'我们注意到了大木门旁的那个物体。'}],distractors:rows.map(x=>x[0]).filter(x=>x!==id)}])));
const references=[['often','经常'],['soon','不久'],['quietly','安静地'],['slowly','缓慢地']].map(([id,meaning])=>({id,word:id,pos:'adv.',meaning,status:'reference',sourceRefs:[{sourceId:'fixture',entryId:'ref:'+id}]}));
function target(id='creative',pos='adj.',meaning='有创造力的'){
 return {id,word:id,kind:'word',pos,meaning,hint:pos+' '+meaning+'；'+('Preserve complete metadata instructions. '.repeat(6)),bookIds:['cet4'],sourceRefs:structuredClone(sourceRefs),sourceRole:'family',includedInFormalDenominator:false,humanReviewed:false,publicationApproved:false,referenceSelection:{pos,meaning,raw:'selected real reference evidence'},metadataReview:{required:true,forms:{referenceForms:[id+'s'],doNotCopyParentForms:true},pronunciation:{notVerifiedUsUkPair:true}}};
}
function entry(id='creative',{status='draft',pos='adj.',meaning='有创造力的',word=id,variants}={}){
 const bank=Object.keys(words).filter(id=>words[id].pos===pos).slice(0,3);
 return {id,word,status,version:1,kind:'word',...variants&&{variants},phonetic:{us:'/ə/',uk:'/ə/'},senses:[{id,pos,meaning,contexts:[{cloze:'The ____ design uses an entirely new pattern of shapes.',translation:'这个设计使用了一套全新的形状图案。'},{cloze:'A ____ solution helped us solve the difficult design problem.',translation:'一种方案帮助我们解决了棘手的设计问题。'}],distractors:bank}]};
}
const options=items=>({targets:{items},publishedWords:words,references,canonicalEntries:[],queuedInputs:[]});

test('fresh family targets split routes, keep complete metadata and references remain unapproved',()=>{
 const input=options([target(),target('adequately','adv.','充分地')]),before=JSON.stringify(input),plan=prepareFamilyQueues(input);
 assert.equal(plan.counts.nvaGenerate,1);assert.equal(plan.counts.referenceGenerate,1);assert.equal(plan.counts.referenceCompleteContent,0);
 const item=plan.queues.nvaGenerate.items[0];assert.equal(Object.hasOwn(item,'existingEntry'),false);assert.equal(item.sourceRole,'family');assert.equal(item.includedInFormalDenominator,false);
 assert(item.generationNotes.some(x=>x.includes('selected real reference evidence')));assert.deepEqual(item.metadataRecheckInstructions.forms,input.targets.items[0].metadataReview.forms);assert.equal(item.hint,input.targets.items[0].hint);
 assert.deepEqual(plan.queues.referenceGenerate.references,references);assert.equal(plan.referenceClosure.complete,false);assert.equal(plan.queues.referenceGenerate.requiresClosure,true);assert.equal(JSON.stringify(input),before);
});

test('reuse complete canonical spelling/explicit variant, reserve queued work without counting it complete',()=>{
 const input=options([target(),{...target('colourful'),variants:['colorful']},target('pending')]);
 input.canonicalEntries=[{entry:entry(),file:'content/drafts/a.json'},{entry:entry('colorful',{word:'colorful',variants:['colourful']}),file:'content/drafts/b.json'}];
 input.queuedInputs=[{file:'.local/other-queue.json',sha256:'a'.repeat(64),items:[target('pending')]}];const plan=prepareFamilyQueues(input);
 assert.equal(plan.counts.retained,2);assert.equal(plan.counts.reserved,1);assert.equal(plan.counts.nvaGenerate,0);
 assert.equal(plan.retained.find(x=>x.id==='colourful').existingEntryId,'colorful');assert.equal(plan.reserved[0].generated,false);assert.equal(plan.reserved[0].contentComplete,false);assert.equal(plan.retained[0].contentComplete,true);
 const different=options([target()]);different.canonicalEntries=[entry('creative',{meaning:'旧的不同义项'})];const reused=prepareFamilyQueues(different).retained[0];assert.equal(reused.selectedSenseExactMatch,false);assert.equal(reused.requiresSenseMappingReview,true);
});

test('reference-only rows never become complete content or queued ownership; partial canonical owners block duplicate generation',()=>{
 const input=options([target('adequately','adv.','充分地'),target('unfinished')]);
 input.references=[...references,{id:'adequately',word:'adequately',pos:'adv.',meaning:'充分地',status:'reference',sourceRefs:[{sourceId:'fixture',entryId:'ref:adequately'}]}];
 input.queuedInputs=[{file:'.local/bank-as-queue.json',items:[input.references.at(-1)]}];input.canonicalEntries=[{id:'unfinished',word:'unfinished',status:'reference'}];
 const plan=prepareFamilyQueues(input);assert.equal(plan.counts.referenceGenerate,1);assert.equal(plan.counts.retained,0);assert.equal(plan.counts.reserved,0);assert.equal(plan.counts.ignoredReferenceOwnershipRows,1);assert.equal(plan.counts.blocked,1);assert.equal(plan.blocked[0].contentComplete,false);assert.match(plan.blocked[0].issues[0],/incomplete-canonical/);
});

test('canonical/queued ID collisions, duplicate owners and historical IDs fail closed',()=>{
 const input=options([target('collision'),target('double'),target('historical'),target('queuedcollision'),{...target('physical'),id:'source:related:0'}]);
 input.canonicalEntries=[entry('collision',{word:'different'}),{entry:entry('double'),file:'a.json'},{entry:entry('double'),file:'b.json'}];input.publishedIds=['historical'];input.queuedInputs=[{file:'.local/queue.json',items:[{id:'queuedcollision',word:'other',pos:'adj.',meaning:'别的'}]}];
 const plan=prepareFamilyQueues(input);assert.equal(plan.counts.nvaGenerate,0);assert.equal(plan.blocked.length,5);assert(plan.blocked.some(x=>x.issues.includes('noncanonical-target-ID')));assert(plan.blocked.some(x=>x.issues.includes('multiple-canonical-owners')));assert(plan.blocked.some(x=>x.issues.includes('queued-ID-owned-by-different-spelling')));assert(plan.blocked.some(x=>x.issues.includes('historical-published-ID-without-reusable-course')));
});

test('base and reviewed extras merge identical selections and all source refs, but never override a different sense',()=>{
 const first=target(),second=target();second.bookIds=['cet6'];second.sourceRefs=[{...sourceRefs[0],entryId:'other:related:00',bookId:'cet6'}];second.metadataReview.extraCheck='keep this evidence';
 const input=options([first]);input.extraTargets={items:[second,target('newhold')]};const before=JSON.stringify(input),plan=prepareFamilyQueues(input);
 assert.equal(plan.counts.baseTargets,1);assert.equal(plan.counts.extraTargets,2);assert.equal(plan.counts.mergedUniqueTargets,2);assert.equal(plan.counts.nvaGenerate,2);
 const merged=plan.queues.nvaGenerate.items.find(x=>x.id==='creative');assert.deepEqual(merged.bookIds,['cet4','cet6']);assert.equal(merged.sourceRefs.length,2);assert.equal(merged.familyQueueOrigins.length,2);assert(JSON.stringify(merged.metadataRecheckInstructions).includes('keep this evidence'));assert.equal(JSON.stringify(input),before);
 input.extraTargets.items[0].meaning='冲突的义项';const blocked=prepareFamilyQueues(input);assert.equal(blocked.counts.nvaGenerate,1);assert(blocked.blocked[0].issues.includes('conflicting-base-extra-target'));
});

test('dependency audit requires actual matching content and closed dependencies, not dictionary rows',()=>{
 const input=options([target('adequately','adv.','充分地')]);let plan=prepareFamilyQueues(input);assert(plan.referenceAvailability.every(x=>x.contentComplete===false));
 input.canonicalEntries=references.map(ref=>({id:ref.id,word:ref.word,status:'draft',version:1,phonetic:{us:'/ə/',uk:'/ə/'},senses:[{id:ref.id,pos:'adv.',meaning:ref.meaning,contexts:[{cloze:'They ____ walked home after the long meeting ended.',translation:'长时间的会议结束后，他们走回了家。'},{cloze:'We ____ waited near the door until the meeting ended.',translation:'我们在门边等到会议结束。'}],distractors:references.filter(x=>x.id!==ref.id).map(x=>x.id)}]}));
 plan=prepareFamilyQueues(input);assert.equal(plan.counts.referenceCompleteContent,4);assert.equal(plan.counts.referenceDependenciesClosed,4);assert.equal(plan.referenceClosure.complete,false);
 input.canonicalEntries[0].senses[0].distractors[0]='unmade-reference';plan=prepareFamilyQueues(input);assert.equal(plan.counts.referenceCompleteContent,4);assert.equal(plan.counts.referenceDependenciesClosed,0);
});

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-family-queues-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-family-queues-'));fs.rmSync(root,{recursive:true,force:true});});
 const put=(file,value,{raw=false}={})=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,raw?value:JSON.stringify(value,null,2)+'\n');return {file,sha256:sha(fs.readFileSync(p))};};
 put('.local/targets.json',{items:[target()]});put('.local/refs.json',{references});put('content/words/published.json',Object.entries(words).map(([id,w])=>({...entry(id,{status:'published',pos:w.pos,meaning:w.meaning}),senses:[{id,pos:w.pos,meaning:w.meaning,contexts:w.contexts,distractors:w.distractors}]})));
 return {root,put,args:{root,targetsFile:'.local/targets.json',referenceFile:'.local/refs.json',jobDir:'.local/job',queuedFiles:[]}};
}
function settledFixture(f){const phaseSummaries=[f.put('.local/job/summary.json',{processed:0,targetCount:0,chunks:{}}),...SETTLED_STAGES.map(stage=>f.put('.local/job/secondary/'+stage+'/empty-phase.json',{empty:true,target:0}))],controllerLogs=[f.put('.local/finish.log',JSON.stringify({event:'paid_closeout_walk_finished',exitCode:0})+'\n',{raw:true})];return {phaseSummaries,controllerLogs};}

test('filesystem refresh writes only a fresh .local snapshot and preserves inputs, planned items reserve but bank.references do not',t=>{
 const f=fixture(t),queued=f.put('.local/queued.json',{items:[target('other')],references:[{id:'creative',word:'creative',status:'reference'}]}),before=fs.readFileSync(path.join(f.root,'.local/targets.json'));
 const plan=main({...f.args,queuedFiles:[queued.file],outDir:'.local/snapshot'});assert.equal(plan.counts.nvaGenerate,1);assert.equal(plan.dispatchSettled,false);assert(fs.existsSync(path.join(f.root,'.local/snapshot/nvaGenerate.json')));assert(fs.existsSync(path.join(f.root,'.local/snapshot/referenceGenerate.json')));assert(fs.existsSync(path.join(f.root,'.local/snapshot/plan.json')));assert.deepEqual(fs.readFileSync(path.join(f.root,'.local/targets.json')),before);
 assert.throws(()=>main({...f.args,outDir:'.local/snapshot'}),/新的/);assert.throws(()=>main({...f.args,outDir:'content/forbidden'}),/新的/);assert.throws(()=>main({...f.args,outDir:'.local/family-final'}),/assertSettled/);assert.equal(fs.existsSync(path.join(f.root,'.local/family-final')),false);
});

test('final pin binds all settled evidence, checks coordinator locks and finish exit status, not content success',t=>{
 const f=fixture(t),proof=settledFixture(f);f.put('.local/job/master.lock','live coordinator',{raw:true});assert.throws(()=>main({...f.args,assertSettled:true,settledProof:proof,outDir:'.local/family-final'}),/协调锁/);fs.unlinkSync(path.join(f.root,'.local/job/master.lock'));
 const stale=structuredClone(proof);stale.phaseSummaries[0].sha256='0'.repeat(64);assert.throws(()=>main({...f.args,assertSettled:true,settledProof:stale,outDir:'.local/family-final'}),/hash/);
 const badLog=f.put('.local/finish-bad.log',JSON.stringify({event:'paid_closeout_walk_finished',exitCode:1})+'\n',{raw:true});assert.throws(()=>main({...f.args,assertSettled:true,settledProof:{...proof,controllerLogs:[badLog]},outDir:'.local/family-final'}),/exitCode 0/);
 const incomplete=f.put('.local/job/summary.json',{processed:1,targetCount:2,chunks:{'0001':{status:'complete'}}});const moving=structuredClone(proof);moving.phaseSummaries[0]=incomplete;assert.throws(()=>main({...f.args,assertSettled:true,settledProof:moving,outDir:'.local/family-final'}),/停稳/);
 const visited=f.put('.local/job/summary.json',{processed:1,targetCount:1,chunks:{'0001':{status:'complete',failedBatches:1}}});proof.phaseSummaries[0]=visited;
 const result=main({...f.args,assertSettled:true,settledProof:proof,outDir:'.local/family-final'});assert.equal(result.dispatchSettled,true);assert.equal(result.counts.nvaGenerate,1);assert.match(result.settledProof.proves,/not-content-quality/);assert.equal(JSON.parse(fs.readFileSync(path.join(f.root,'.local/family-final/plan.json'))).counts.nvaGenerate,1);
});

test('CLI accepts explicit extra targets, multiple queued inputs and settle assertion without dispatching',()=>{
 assert.deepEqual(parseFamilyQueueArgs(['--extra-targets-file','.local/extra.json','--queued','.local/a.json','--queued','.local/b.json','--assert-settled','--settled-proof','.local/proof.json']),{extraTargetsFile:'.local/extra.json',queuedFiles:['.local/a.json','.local/b.json'],assertSettled:true,settledProofFile:'.local/proof.json'});
 assert.throws(()=>parseFamilyQueueArgs(['--unsafe']),/参数无效/);
});

test('production empty-phase markers require exact input conservation and final rejects remaining worker state locks',t=>{
 const f=fixture(t),proof=settledFixture(f),file='.local/job/secondary/'+SETTLED_STAGES[0]+'/empty-phase.json';
 proof.phaseSummaries[1]=f.put(file,{inputCount:2,priorityDeferred:[{id:'a',reason:'use-reviewed-common-sense-stage',pos:'adj.'}],skippedNonRunnable:0});
 assert.throws(()=>main({...f.args,assertSettled:true,settledProof:proof,outDir:'.local/family-final'}),/零可派发/);
 proof.phaseSummaries[1]=f.put(file,{inputCount:2,priorityDeferred:[{id:'a',reason:'use-reviewed-common-sense-stage',pos:'adj.'}],skippedNonRunnable:1});
 f.put('.local/job/primary-0001/state.json.lock','still running',{raw:true});
 assert.throws(()=>main({...f.args,assertSettled:true,settledProof:proof,outDir:'.local/family-final'}),/state锁/);fs.unlinkSync(path.join(f.root,'.local/job/primary-0001/state.json.lock'));
 const result=main({...f.args,assertSettled:true,settledProof:proof,outDir:'.local/family-final'});assert.equal(result.dispatchSettled,true);assert.equal(result.counts.nvaGenerate,1);
});
