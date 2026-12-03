import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {planDraftRevisions,mergeDraftRevisions,main} from '../scripts/merge-vocabulary-draft-revisions.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function entry(id='adjust'){return {id,word:id,status:'draft',version:1,kind:'word',caseSensitive:false,variants:[],senses:[{id,pos:'v.',meaning:'调整',contexts:[{cloze:'We must ____ the seat before departure.',translation:'出发前，我们必须调节座椅。'},{cloze:'Please ____ this setting to match the room.',translation:'请调节这个设置，以适合房间。'}],distractors:['discard','invite','borrow']}]};}
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-draft-merge-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-draft-merge-'));fs.rmSync(root,{recursive:true,force:true});});
 const put=(name,value)=>{const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');return file;},original=entry(),other=entry('alter'),next=structuredClone(original);next.senses[0].contexts[0].translation='出发之前，我们必须调整座位。';
 const target=put('content/drafts/first.json',[original,other]),proposal=put('content/proposals/edit.json',[next]),changes=[{id:original.id,targetFile:'content/drafts/first.json',originalEntryHash:entryHash(original),newEntryHash:entryHash(next),proposalFile:'content/proposals/edit.json'}],manifest={changes};
 const state=put('.local/job/state.json',{unchanged:'source evidence'}),ledger=put('.local/ledger.json',{unchanged:'accounting'}),published=put('content/words/published.json',[{...entry('protect'),status:'published'}]),publishedIds=put('content/published-ids.json',['retired']);return {root,put,original,other,next,target,proposal,manifest,state,ledger,published,publishedIds};
}
test('default plan writes nothing; explicit apply preserves other entries and audits exact bytes, with idempotent rerun',t=>{
 const x=fixture(t),before=fs.readFileSync(x.target),protectedFiles=[x.state,x.ledger,x.published,x.publishedIds].map(file=>[file,fs.readFileSync(file)]),plan=planDraftRevisions(x);
 assert.equal(plan.dryRun,true);assert.equal(plan.counts.changed,1);assert.deepEqual(fs.readFileSync(x.target),before);assert.equal(fs.existsSync(path.join(x.root,'content/quality')),false);assert.equal(fs.existsSync(path.join(x.root,'.local/draft-revision-merge.lock')),false);
 const result=mergeDraftRevisions({...x,apply:true});assert.equal(result.dryRun,false);assert.deepEqual(read(x.target),[x.next,x.other]);const audit=path.join(x.root,result.auditFile),record=read(audit),after=fs.readFileSync(x.target),auditBytes=fs.readFileSync(audit);
 assert.equal(record.files[0].originalFileSHA,sha(before));assert.equal(record.files[0].newFileSHA,sha(after));assert.equal(record.changes[0].proposalSHA,sha(fs.readFileSync(x.proposal)));assert.equal(record.changes[0].originalEntryHash,entryHash(x.original));assert.equal(record.changes[0].newEntryHash,entryHash(x.next));assert.equal(record.humanReviewed,false);assert.equal(record.publicationApproved,false);assert.equal(record.changes[0].status,'draft');
 const repeat=mergeDraftRevisions({...x,apply:true});assert.equal(repeat.counts.changed,0);assert.equal(repeat.counts.alreadyApplied,1);assert.deepEqual(fs.readFileSync(x.target),after);assert.deepEqual(fs.readFileSync(audit),auditBytes);for(const [file,bytes] of protectedFiles)assert.deepEqual(fs.readFileSync(file),bytes);
});
test('a stale hash anywhere in the manifest hard-stops before writing any target or audit',t=>{
 const x=fixture(t),second=entry('amend'),revised=structuredClone(second);revised.senses[0].meaning='修订';const file=x.put('content/drafts/second.json',[second]);x.put('content/proposals/second.json',[revised]);x.manifest.changes.push({id:'amend',targetFile:'content/drafts/second.json',proposalFile:'content/proposals/second.json',originalEntryHash:'0'.repeat(64),newEntryHash:entryHash(revised)});
 const bytes=[x.target,file].map(file=>[file,fs.readFileSync(file)]);assert.throws(()=>mergeDraftRevisions({...x,apply:true}),/旧hash冲突/);for(const [file,before] of bytes)assert.deepEqual(fs.readFileSync(file),before);assert.equal(fs.existsSync(path.join(x.root,'content/quality')),false);
});
test('status, identity, review metadata and invalid proposals cannot enter a draft file',t=>{
 for(const mutate of [e=>e.status='reviewed',e=>e.status='published',e=>e.version++,e=>e.word='adjusted',e=>e.kind='phrase',e=>e.caseSensitive=true,e=>e.variants=['adjustment'],e=>e.humanApproved=true,e=>e.publicationApproved=true,e=>e.senses[0].contexts[0].cloze='Missing blank.']){
  const x=fixture(t);mutate(x.next);x.manifest.changes[0].newEntryHash=entryHash(x.next);x.put('content/proposals/edit.json',[x.next]);assert.throws(()=>mergeDraftRevisions({...x,apply:true}));assert.deepEqual(read(x.target),[x.original,x.other]);
 }
 const x=fixture(t);x.original.status='reviewed';x.put('content/drafts/first.json',[x.original,x.other]);assert.throws(()=>planDraftRevisions(x),/canonical必须仍为draft/);
});
test('expectedAbsent insertion needs legal SHA-bound source proof and cannot collide with another draft',t=>{
 const x=fixture(t),source=entry('amend'),next=structuredClone(source);next.senses[0].meaning='修订';const evidenceFile=x.put('.local/salvage.json',{items:[{existingEntry:source}]}),proof={file:'.local/salvage.json',sha256:sha(fs.readFileSync(evidenceFile)),entryPointer:'/items/0/existingEntry',entryHash:entryHash(source)};x.put('content/proposals/insert.json',[next]);
 const manifest={changes:[{id:'amend',targetFile:'content/drafts/rescued.json',proposalFile:'content/proposals/insert.json',expectedAbsent:true,originalEntryHash:null,newEntryHash:entryHash(next),sourceEvidence:proof}]},options={root:x.root,manifest};
 const plan=planDraftRevisions(options);assert.equal(plan.files[0].originalFileSHA,null);assert.equal(fs.existsSync(path.join(x.root,'content/drafts/rescued.json')),false);
 const result=mergeDraftRevisions({...options,apply:true});assert.deepEqual(read(path.join(x.root,'content/drafts/rescued.json')),[next]);assert.equal(result.changes[0].sourceEvidence.entryHash,entryHash(source));assert.equal(mergeDraftRevisions({...options,apply:true}).counts.alreadyApplied,1);
 const y=fixture(t);y.put('content/drafts/another.json',[source]);y.put('content/proposals/insert.json',[next]);assert.throws(()=>planDraftRevisions({root:y.root,manifest}),/另一草稿/);
 const z=fixture(t);z.put('.local/salvage.json',{items:[{existingEntry:source}]});z.put('content/proposals/insert.json',[next]);const bad=structuredClone(manifest);bad.changes[0].sourceEvidence.sha256='f'.repeat(64);assert.throws(()=>planDraftRevisions({root:z.root,manifest:bad}),/source文件SHA/);delete bad.changes[0].sourceEvidence;assert.throws(()=>planDraftRevisions({root:z.root,manifest:bad}),/source合法hash/);
});
test('published IDs, traversal paths and evidence/audit overwrite are protected',t=>{
 for(const setup of [x=>x.put('content/published-ids.json',['adjust']),x=>x.put('content/words/published.json',[{...x.original,status:'published'}]),x=>x.manifest.changes[0].targetFile='content/words/forbidden.json',x=>x.manifest.changes[0].targetFile='content/drafts/../words/forbidden.json',x=>x.manifest.changes.push(x.manifest.changes[0])]){const x=fixture(t);setup(x);assert.throws(()=>mergeDraftRevisions({...x,apply:true}));assert.deepEqual(read(x.target),[x.original,x.other]);}
 const x=fixture(t);assert.throws(()=>mergeDraftRevisions({...x,apply:true,auditFile:'content/drafts/audit.json'}),/越界/);assert.throws(()=>mergeDraftRevisions({...x,apply:true,auditFile:'content/words/audit.json'}),/越界/);
 x.put('content/quality/proposal.json',[x.next]);x.manifest.changes[0].proposalFile='content/quality/proposal.json';assert.throws(()=>mergeDraftRevisions({...x,apply:true,auditFile:'content/quality/proposal.json'}),/不能覆盖输入/);
});
test('a rename failure rolls back earlier files rather than leaving a partially applied manifest',t=>{
 const x=fixture(t),second=entry('amend'),next=structuredClone(second);next.senses[0].meaning='修订';const file=x.put('content/drafts/second.json',[second]);x.put('content/proposals/second.json',[next]);x.manifest.changes.push({id:'amend',targetFile:'content/drafts/second.json',proposalFile:'content/proposals/second.json',originalEntryHash:entryHash(second),newEntryHash:entryHash(next)});
 const snapshots=[x.target,file].map(file=>[file,fs.readFileSync(file)]),rename=fs.renameSync;let calls=0;fs.renameSync=(...args)=>{if(++calls===2)throw new Error('fixture rename failure');return rename(...args);};try{assert.throws(()=>mergeDraftRevisions({...x,apply:true}),/fixture rename failure/);}finally{fs.renameSync=rename;}
 for(const [file,bytes] of snapshots)assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.existsSync(path.join(x.root,'.local/draft-revision-merge.lock')),false);assert.equal(fs.readdirSync(path.join(x.root,'content/quality')).filter(name=>name.endsWith('.json')).length,0);assert.equal(fs.readdirSync(path.join(x.root,'content/drafts')).filter(name=>name.endsWith('.tmp')).length,0);
});
test('CLI is dry-run without --apply and a present lock fails closed',t=>{
 const x=fixture(t);x.put('.local/manifest.json',x.manifest);const before=fs.readFileSync(x.target),plan=main(['--root',x.root,'--manifest','.local/manifest.json']);assert.equal(plan.dryRun,true);assert.deepEqual(fs.readFileSync(x.target),before);
 x.put('.local/draft-revision-merge.lock',{pid:999999,stale:'must not auto-delete'});const lock=path.join(x.root,'.local/draft-revision-merge.lock'),lockBytes=fs.readFileSync(lock);assert.throws(()=>main(['--root',x.root,'--manifest','.local/manifest.json','--apply']),/禁止自动删锁/);assert.deepEqual(fs.readFileSync(lock),lockBytes);
});
