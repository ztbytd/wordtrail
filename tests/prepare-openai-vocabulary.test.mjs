import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseReferenceSense,prepareInputs,writePreparedInputs} from '../scripts/prepare-openai-vocabulary.mjs';

const row=(id,headword,extra={})=>({id,raw:headword,headword,page:1,pdfPage:3,grade:'entry',variants:[],homograph:null,related:[],...extra});
const scope=(id,entries,extra={})=>({id,sourceId:'official-pdf',bookId:id,status:'extracted',entries,counts:{headwordRows:entries.length},...extra});
const ref=(word,meaning,id=word)=>({id,word,status:'reference',kind:'word',referencePos:'',referenceMeanings:[meaning],source:{id:'dict',sha256:'a'.repeat(64),commit:'fixed'},scopeRefs:[]});
const reference=entries=>({sourceId:'dict',sha256:'a'.repeat(64),commit:'fixed',entries});
function entry(word,status='draft'){
 return {id:word,word,status,version:1,senses:[{id:word,pos:'n.',meaning:'已知释义',contexts:[
  {cloze:'Please put the ____ beside this old window.',translation:'请把东西放在旧窗边。'},
  {cloze:'We found a ____ under the wooden table.',translation:'我们在木桌下面发现了东西。'}
 ],distractors:['chair','table','door']}]};
}

test('ECDICT Chinese prefixes normalize a/vt/vi and retain the selected original line',()=>{
 for(const [prefix,pos] of [['a.','adj.'],['adj.','adj.'],['vt.','v.'],['vi.','v.'],['vt.vi.','v.'],['adv.','adv.'],['prep.','prep.'],['pron.','pron.'],['conj.','conj.'],['n.','n.']]){
  const selected=parseReferenceSense({referencePos:'',referenceMeanings:[prefix+' 常见释义, 第二释义']});
  assert.equal(selected.pos,pos,prefix);assert.equal(selected.meaning,'常见释义');assert.equal(selected.raw,prefix+' 常见释义, 第二释义');
 }
 const selected=parseReferenceSense({referencePos:'vt./vi.',referenceMeanings:['常见释义；其他义项']});assert.equal(selected.pos,'v.');
 assert.equal(parseReferenceSense({referenceMeanings:['pl. 资料, 数据']}).pluralLemma,true);
});

test('domain-only lines and unlabelled POS guesses never become forced teaching meanings',()=>{
 const parsed=parseReferenceSense({referenceMeanings:['[医] 专门的病名','a. 普通的, 通常的'],referenceDefinition:'n. an unrelated English first definition'});
 assert.equal(parsed.pos,'adj.');assert.equal(parsed.meaning,'普通的');assert.equal(parsed.index,1);
 assert.equal(parseReferenceSense({referenceMeanings:['缺少词性'],referenceDefinition:'n. a guessed noun'}).pos,null);
 assert.equal(parseReferenceSense({referenceMeanings:['n. English only']}).meaning,null);
 assert.equal(parseReferenceSense({referenceMeanings:['n. 计划\\r']}).meaning,'计划');
});

test('shared primary lemmas retain every book membership and reference provenance',()=>{
 const scopes=[scope('cet4',[row('s1','adapt')]),scope('cet6',[row('s1','adapt')]),scope('hvet',[row('h1','adapt')],{sourceId:'hvet-pdf'})];
 const dict=reference([ref('adapt','vt. 适应, 改编')]);const result=prepareInputs({scopes,reference:dict});
 assert.equal(result.generatedQueue.items.length,1);const item=result.generatedQueue.items[0];
 assert.equal(item.pos,'v.');assert.equal(item.meaning,'适应');assert.deepEqual(item.bookIds,['cet4','cet6','hvet']);assert.equal(item.sourceRefs.length,3);
 assert.equal(item.sourceRefs[2].sourceRow.pdfPage,3);assert.deepEqual(item.reference,dict.entries[0]);assert.equal(item.referenceProvenance.sha256,dict.sha256);
 assert.equal(result.report.totals.scopeMembershipRows,3);assert.equal(result.report.totals.physicalPrimaryRows,2);assert.equal(result.report.totals.uniquePrimaryLemmas,1);
 assert.equal(item.status,undefined);assert.equal(item.humanReviewed,false);assert.equal(result.report.formalReleaseComplete,false);
});

test('draft and reviewed content are never counted as published or silently regenerated',()=>{
 const scopes=[scope('book',[row('p','publishedword'),row('d','draftword'),row('r','reviewedword')])];
 const published=entry('publishedword','published'),draft=entry('draftword'),reviewed=entry('reviewedword','reviewed');
 const input={scopes,reference:reference([ref('publishedword','n. 已发布'),ref('draftword','n. 初稿'),ref('reviewedword','n. 待发布')]),publishedEntries:[published,draft],draftEntries:[reviewed]};
 const before=JSON.stringify(input),result=prepareInputs(input);
 assert.equal(result.generatedQueue.items.length,0);assert.equal(result.existingQueue.items.length,1);assert.equal(result.repairQueue.items.length,1);
 assert.equal(result.repairQueue.items[0].existingEntry.status,'draft');assert.equal(result.repairQueue.items[0].originalEntryHash.length,64);
 assert(result.editorialQueue.items[0].reasons.includes('reviewed-or-unpublished-not-complete'));
 assert.equal(result.report.totals.lemmas.published,1);assert.equal(result.report.totals.lemmas.repair,1);assert.equal(JSON.stringify(input),before);
});

test('function words, variants, homographs, anomalies and missing adjective bank peers stay explicit',()=>{
 const entries=[row('p','they'),row('v','actor',{variants:['actress']}),row('h','bank',{homograph:1}),row('a','broken',{editorialCorrection:{status:'needs-review'}}),row('d','quickly'),row('m','unknown')];
 const result=prepareInputs({scopes:[scope('book',entries)],reference:reference([ref('they','pron. 他们'),ref('actor','n. 演员'),ref('bank','n. 银行'),ref('broken','a. 破损的'),ref('quickly','adv. 快速地')])});
 assert.equal(result.generatedQueue.items.length,0);assert.equal(result.editorialQueue.items.length,6);
 const find=word=>result.editorialQueue.items.find(item=>item.word===word);
 assert(find('they').reasons.includes('functional-word-needs-editor'));assert(find('actor').reasons.includes('variant-relation-unreviewed'));
 assert(find('bank').reasons.includes('homograph-unreviewed'));assert(find('broken').reasons.includes('source-spelling-or-editorial-anomaly'));
 assert(find('quickly').reasons.includes('candidate-pos-bank-unavailable'));assert(find('unknown').reasons.includes('reference-missing'));
});

test('related and inflection candidates remain in a separate file outside the primary denominator',()=>{
 const parent=row('s1','able',{related:[{raw:'ability',headword:'ability'},{raw:'abler',headword:'abler',relationship:'inflection',includeAsStandalone:false}]});
 const result=prepareInputs({scopes:[scope('cet4',[parent]),scope('cet6',[parent])],reference:reference([ref('able','a. 能干的'),ref('ability','n. 能力')])});
 assert.deepEqual(result.generatedQueue.items.map(item=>item.word),['able']);assert.equal(result.relatedQueue.items.length,2);
 assert(result.relatedQueue.items.every(item=>item.includedInFormalDenominator===false));
 assert.equal(result.report.totals.uniquePrimaryLemmas,1);assert.equal(result.report.totals.physicalPrimaryRows,1);assert.equal(result.report.totals.relatedScopeMembershipRows,4);
});

test('stable-ID and existing draft conflicts are reported without dropping source rows',()=>{
 const scopes=[scope('book',[row('one','first'),row('two','second')])];
 const result=prepareInputs({scopes,reference:reference([ref('first','n. 第一','sameid'),ref('second','n. 第二','sameid')])});
 assert.equal(result.generatedQueue.items.length,0);assert.equal(result.editorialQueue.items.length,2);assert(result.editorialQueue.items.every(item=>item.reasons.includes('candidate-id-collision')));
 assert.equal(result.report.totals.rows.editorial,2);
 const a=entry('first'),b=structuredClone(a);b.senses[0].meaning='另一个初稿';
 const drafts=prepareInputs({scopes:[scope('book',[row('one','first')])],reference:reference([ref('first','n. 第一')]),draftEntries:[a,b]});
 assert(drafts.editorialQueue.items[0].reasons.includes('existing-entry-or-draft-collision'));
});

test('pending 2027 remains visible and an empty scope is never called confirmed',()=>{
 const result=prepareInputs({scopes:[scope('gd2027',[],{status:'pending',provisional:true})],reference:reference([])});
 assert.equal(result.generatedQueue.items.length,0);assert.equal(result.report.pendingScopes[0].scopeId,'gd2027');assert.equal(result.report.formalReleaseComplete,false);
});

test('writer emits inert queue documents and a separate full coverage report',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wt-prepare-openai-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const result=prepareInputs({scopes:[scope('book',[row('one','adapt')])],reference:reference([ref('adapt','vt. 适应')])});
 assert.deepEqual(writePreparedInputs(result,dir).sort(),['complete.json','coverage.json','editorial.json','existing.json','related.json','repair.json']);
 const data=JSON.parse(fs.readFileSync(path.join(dir,'complete.json'),'utf8'));assert.equal(data.kind,'queued-primary-generation-input');assert.equal(data.items[0].word,'adapt');assert.equal(data.publicationApproved,false);
});
