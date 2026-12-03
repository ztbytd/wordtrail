import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {auditDraftDependencies,main} from '../scripts/audit-draft-dependencies.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const contexts=count=>Array.from({length:count},(_,index)=>({cloze:'This ____ appears in the supplied example.',translation:'这个词出现在给出的例句中。',level:index+1}));
const publishedWords=Object.fromEntries(['p','q','r','s'].map((id,index)=>[id,{id,word:id,pos:'n.',meaning:['甲','乙','丙','丁'][index],contexts:contexts(2),distractors:['p','q','r','s'].filter(other=>id!==other)}]));
const draft=(id,distractors=['p','q','r'],options={})=>({id,word:id,status:'draft',version:1,...options,senses:[{id,pos:'n.',meaning:'目标义项',contexts:contexts(3),distractors}]});
const reference=(id,changes={})=>({id,word:id,pos:'n.',meaning:publishedWords[id]?.meaning??'参考义项',status:'reference',sourceRefs:[{sourceId:'fixture-dictionary',entryId:'source-'+id}],...changes});
const binding=(entry,references)=>({entryId:entry.id,entryHash:entryHash(entry),references});

test('missing and incomplete actual content propagate backwards without regeneration or reference substitution',()=>{
 const a=draft('a',['b','p','q']),b=draft('b',['missing','p','q']),c=draft('c',['a','p','q']),before=JSON.stringify([a,b,c]),report=auditDraftDependencies({publishedWords,draftEntries:[a,b,c]});
 assert.equal(report.graphClosed,false);assert.deepEqual(report.missingDependencies,['missing']);
 for(const id of ['a','b','c'])assert.equal(report.nodes.find(node=>node.id===id).closed,false);
 assert.deepEqual(report.transitivePending.find(row=>row.id==='a'),{id:'a',via:'b',cause:{id:'missing',reason:'actual-content-missing'}});
 assert.equal(report.transitivePending.find(row=>row.id==='c').via,'a');assert.equal(JSON.stringify([a,b,c]),before);
 b.senses[0].distractors=['p','q','r'];b.senses[0].contexts=contexts(2);const incomplete=auditDraftDependencies({publishedWords,draftEntries:[a,b,c]});
 assert.deepEqual(incomplete.missingDependencies,[]);assert.equal(incomplete.nodes.find(node=>node.id==='b').locallyComplete,false);assert.equal(incomplete.nodes.find(node=>node.id==='c').closed,false);
});

test('complete actual cycles close; legal old four-distractor drafts only fail the separate exact-new contract diagnostic',()=>{
 const ids=['a','b','c','d'],draftEntries=ids.map(id=>draft(id,ids.filter(other=>other!==id))),cycle=auditDraftDependencies({draftEntries});
 assert.equal(cycle.graphClosed,true);assert.equal(cycle.counts.closedSenses,4);assert.equal(cycle.labelBindingsChecked,false);assert.equal(cycle.counts.bindingsMissing,4);
 const old=draft('old',['p','q','r','s']);const report=auditDraftDependencies({publishedWords,draftEntries:[old]});
 assert.equal(report.graphClosed,true);assert.equal(report.newDraftContract.exactThreeContextsAndDistractors,false);assert.equal(report.newDraftContract.affectsGraphClosure,false);assert.equal(report.counts.pendingSenses,0);
 old.senses[0].contexts=contexts(4);assert.equal(auditDraftDependencies({publishedWords,draftEntries:[old]}).graphClosed,true);
});

test('a source-backed reference bank cannot inject missing actual content or masquerade as a published entry',()=>{
 const entry=draft('target',['ghost','p','q']),references=['ghost','p','q'].map(id=>reference(id));
 const report=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[binding(entry,references)]});
 assert.equal(report.graphClosed,false);assert.equal(report.nodes.some(node=>node.id==='ghost'),false);assert.deepEqual(report.missingDependencies,['ghost']);assert.equal(report.labelBindingsChecked,false);assert(report.bindings[0].issues.includes('ghost:actual-candidate-missing'));
 const injected=auditDraftDependencies({publishedWords:{...publishedWords,ghost:reference('ghost')},draftEntries:[entry]});
 assert.equal(injected.graphClosed,false);assert.equal(injected.nodes.some(node=>node.id==='ghost'),false);assert.equal(injected.ignoredReferenceOnly[0].id,'ghost');
 const fakeDraft=auditDraftDependencies({publishedWords,draftEntries:[entry,reference('ghost')]});assert.equal(fakeDraft.graphClosed,false);assert.equal(fakeDraft.nodes.some(node=>node.id==='ghost'),false);
});

test('structural closure and current reference label equality are independent outcomes',()=>{
 const entry=draft('target'),refs=['p','q','r'].map(id=>reference(id)),input={publishedWords,draftEntries:[entry],referenceBindings:[binding(entry,refs)]},report=auditDraftDependencies(input);
 assert.equal(report.graphClosed,true);assert.equal(report.labelBindingsChecked,true);assert.equal(report.bindings[0].status,'checked');assert.equal(report.sourceClaimsIndependentlyVerified,false);assert.equal(report.humanReviewed,false);assert.equal(report.publicationApproved,false);assert.equal(report.languageQaChecked,false);
 refs[0].meaning='另一个真实义项';const mismatch=auditDraftDependencies(input);assert.equal(mismatch.graphClosed,true);assert.equal(mismatch.labelBindingsChecked,false);assert(mismatch.bindings[0].issues.includes('p:candidate-meaning-mismatch'));
 refs[0].meaning=publishedWords.p.meaning;refs[0].word='P';const caseMismatch=auditDraftDependencies(input);assert(caseMismatch.bindings[0].issues.includes('p:candidate-word-mismatch'));
 refs[0].word='p';refs[0].pos='v.';const posMismatch=auditDraftDependencies(input);assert(posMismatch.bindings[0].issues.includes('p:candidate-POS-mismatch'));
});

test('legacy published POS omission remains structurally playable but cannot certify reference POS equality',()=>{
 const entry=draft('target'),actual=structuredClone(publishedWords);delete actual.p.pos;
 const report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry],referenceBindings:[binding(entry,['p','q','r'].map(id=>reference(id)))]});
 assert.equal(report.graphClosed,true);assert.equal(report.nodes.find(node=>node.id==='p').locallyComplete,true);assert.equal(report.labelBindingsChecked,false);assert.equal(report.bindings[0].status,'label-binding-unverified');assert(report.bindings[0].issues.includes('p:candidate-POS-unverified'));
});

test('full graph exposes legacy-only missing content while draft closure uses only complete real published terminals',()=>{
 const actual=structuredClone(publishedWords),entry=draft('target');actual.p.distractors=['legacy phrase','q','r'];
 const report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry]});
 assert.equal(report.graphClosed,false);assert.equal(report.fullGraphClosed,false);assert.equal(report.draftGraphClosed,true);assert.equal(report.draftClosure.graphClosed,true);assert.equal(report.counts.terminalPublishedSenses,4);assert.equal(report.counts.draftPendingSenses,0);assert.deepEqual(report.legacyOnlyMissing,['legacy phrase']);assert.deepEqual(report.draftMissingDependencies,[]);
 assert.equal(report.nodes.find(node=>node.id==='target').fullGraphClosed,false);assert.equal(report.nodes.find(node=>node.id==='target').draftGraphClosed,true);
 actual.p.contexts=[];const incomplete=auditDraftDependencies({publishedWords:actual,draftEntries:[entry]});assert.equal(incomplete.draftGraphClosed,false);assert.equal(incomplete.draftClosure.terminalPublishedIds.includes('p'),false);
 const injected=auditDraftDependencies({publishedWords:{...publishedWords,ghost:reference('ghost')},draftEntries:[draft('target',['ghost','p','q'])]});assert.equal(injected.draftGraphClosed,false);assert.equal(injected.draftClosure.terminalPublishedIds.includes('ghost'),false);
});

test('legacy a. remains a genuine adjective label and phrase candidate IDs are looked up without invented syntax rules',()=>{
 const actual=structuredClone(publishedWords),entry=draft('target');entry.senses[0].pos='a.';for(const id of ['p','q','r'])actual[id].pos='a.';
 const report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry],referenceBindings:[binding(entry,['p','q','r'].map(id=>reference(id,{pos:'adj.'})))]});
 assert.equal(report.graphClosed,true);assert.equal(report.labelBindingsChecked,true);assert.equal(report.nodes.find(node=>node.id==='p').pos,'a.');
});

test('missing, stale, duplicate and invalid source bindings are reported distinctly and never certify labels',()=>{
 const entry=draft('target'),refs=['p','q','r'].map(id=>reference(id)),valid=binding(entry,refs);
 const missing=auditDraftDependencies({publishedWords,draftEntries:[entry]});assert.equal(missing.bindings[0].status,'missing-binding');assert.equal(missing.graphClosed,true);assert.equal(missing.labelBindingsChecked,false);
 const stale=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[{...valid,entryHash:'0'.repeat(64)}]});assert.equal(stale.bindings[0].status,'stale-entry-hash');assert.equal(stale.counts.bindingsStale,1);assert.equal(stale.labelBindingsChecked,false);
 const duplicate=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[valid,valid]});assert.equal(duplicate.bindings[0].status,'duplicate-bindings');
 const invalid=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[{...valid,references:[reference('p',{sourceRefs:[]}),...refs.slice(1)]}]});assert.equal(invalid.bindings[0].status,'invalid-reference-bank');assert.equal(invalid.labelBindingsChecked,false);
 const falseFull=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[{...valid,references:[reference('p',{contexts:contexts(3)}),...refs.slice(1)]}]});assert.equal(falseFull.bindings[0].status,'invalid-reference-bank');
 const malformedPool=auditDraftDependencies({publishedWords,draftEntries:[entry],referenceBindings:[{...valid,item:{id:entry.id,word:entry.word,pos:'n.',meaning:'目标义项',candidateIds:42}}]});assert.equal(malformedPool.labelBindingsChecked,false);assert(malformedPool.bindings[0].issues.includes('invalid-target-candidate-pool'));
});

test('entry and sense collisions are held ambiguous, including collisions with the immutable published baseline',()=>{
 const entry=draft('target'),duplicate=auditDraftDependencies({publishedWords,draftEntries:[entry,structuredClone(entry)]});assert.equal(duplicate.graphClosed,false);assert(duplicate.issues.some(issue=>issue.type==='duplicate-entry-ID'));assert(duplicate.issues.some(issue=>issue.type==='duplicate-sense-ID'));
 const collision=auditDraftDependencies({publishedWords,draftEntries:[draft('p')]});assert.equal(collision.graphClosed,false);assert(collision.nodes.find(node=>node.id==='p').localErrors.includes('ambiguous-sense-ID'));
 const multi=draft('multi');multi.senses.push({...structuredClone(multi.senses[0]),id:'multi~2'});const valid=auditDraftDependencies({publishedWords,draftEntries:[multi]});assert.equal(valid.graphClosed,true);assert(valid.nodes.some(node=>node.id==='multi~2'));
 multi.senses[1].id='multi';assert.equal(auditDraftDependencies({publishedWords,draftEntries:[multi]}).graphClosed,false);
});

test('distinct actual IDs cannot display duplicate choices or an accepted target spelling',()=>{
 const entry=draft('target'),actual=structuredClone(publishedWords);actual.q.word=actual.p.word;
 let report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry]});assert.equal(report.fullGraphClosed,false);assert.equal(report.draftGraphClosed,false);assert(report.nodes.find(node=>node.id==='target').localErrors.includes('actual-option-spelling-collision'));
 actual.q.word='TARGET';report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry]});assert.equal(report.draftGraphClosed,false);assert(report.nodes.find(node=>node.id==='target').localErrors.includes('actual-option-target-spelling-collision'));
 actual.q.word='accepted alias';entry.variants=['Accepted Alias'];report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry]});assert.equal(report.draftGraphClosed,false);assert(report.nodes.find(node=>node.id==='target').localErrors.includes('actual-option-target-spelling-collision'));
});

test('explicit published-bank provenance is checked against genuine baseline content without relabelling it reference-only',()=>{
 const entry=draft('target'),refs=['p','q','r'].map(id=>({id,word:publishedWords[id].word,pos:publishedWords[id].pos,meaning:publishedWords[id].meaning,status:'published',source:{path:'.local/published-bank.json',sha256:'a'.repeat(64)}})),input={publishedWords,draftEntries:[entry],referenceBindings:[binding(entry,refs)]};
 let report=auditDraftDependencies(input);assert.equal(report.draftGraphClosed,true);assert.equal(report.labelBindingsChecked,true);assert.equal(report.sourceClaimsIndependentlyVerified,false);
 refs[0].meaning='来源标签被改了';report=auditDraftDependencies(input);assert.equal(report.labelBindingsChecked,false);assert.equal(report.bindings[0].status,'invalid-reference-bank');
 refs[0]={...refs[0],id:'ghost',word:'ghost',meaning:'不存在的词'};report=auditDraftDependencies(input);assert.equal(report.bindings[0].status,'invalid-reference-bank');assert.equal(report.nodes.some(node=>node.id==='ghost'),false);
});

test('only explicitly bound determiner-slot candidates may keep their distinct real POS',()=>{
 const entry=draft('target');entry.senses[0].pos='art.';entry.senses[0].meaning='某个';
 const actual=structuredClone(publishedWords),refs=['p','q','r'].map(id=>reference(id,{pos:'det.'}));for(const id of ['p','q','r'])actual[id].pos='det.';
 const raw={...binding(entry,refs),item:{id:'target',word:'target',pos:'art.',meaning:'某个',candidateFamily:'determiner-slot'}};
 assert.equal(auditDraftDependencies({publishedWords:actual,draftEntries:[entry],referenceBindings:[raw]}).labelBindingsChecked,true);
 delete raw.item;const report=auditDraftDependencies({publishedWords:actual,draftEntries:[entry],referenceBindings:[raw]});assert.equal(report.labelBindingsChecked,false);assert(report.bindings[0].issues.some(issue=>issue.includes('candidate-POS-incompatible')));
});

test('CLI data loading snapshots exact canonical bytes without writing drafts, provenance or reports',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-dependency-audit-'));t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-dependency-audit-'));fs.rmSync(root,{recursive:true,force:true});});
 const dir=path.join(root,'content/drafts');fs.mkdirSync(path.join(dir,'nested'),{recursive:true});const file=path.join(dir,'nested/batch.json'),entry=draft('target'),bytes=JSON.stringify([entry]);fs.writeFileSync(file,bytes);
 let report=main({root,publishedWords});assert.equal(report.graphClosed,true);assert.equal(report.labelBindingsChecked,false);assert.equal(report.snapshot.atomic,false);assert.equal(report.snapshot.files.length,1);assert.equal(fs.readFileSync(file,'utf8'),bytes);
 const bindingFile=path.join(root,'bindings.json');fs.writeFileSync(bindingFile,JSON.stringify([binding(entry,['p','q','r'].map(id=>reference(id)))]));report=main({root,publishedWords,bindingsFile:bindingFile});assert.equal(report.labelBindingsChecked,true);assert.equal(fs.readFileSync(file,'utf8'),bytes);assert.deepEqual(fs.readdirSync(root).sort(),['bindings.json','content']);
 fs.writeFileSync(bindingFile,'{}');assert.throws(()=>main({root,publishedWords,bindingsFile:bindingFile}),/Binding file/);
});
