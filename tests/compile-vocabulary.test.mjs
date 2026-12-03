import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {compileVocabulary,scopeHash,loadCompilation,applyCompilation} from '../scripts/compile-vocabulary.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const letters=n=>String.fromCharCode(97+Math.floor(n/26),97+n%26);
function entry(id,n){return {id,word:id,status:'published',version:1,senses:[{id,meaning:'含义'+n,contexts:[{cloze:'Please ____ the item'+letters(n)+' before leaving this room.',translation:'请在离开房间前处理这个项目。'},{cloze:'At noon they will ____ the box'+letters(n)+' beside us.',translation:'中午时，他们将在我们身旁处理那个箱子。'}],distractors:['discard','invite','borrow']}]};}
const review=entry=>({kind:'human',decision:'approved',entryId:entry.id,contentHash:entryHash(entry),reviewer:'审校编辑',reviewedAt:'2026-12-03T10:00:00Z',notes:'已核对。'});
function fixture(count=25){
 const old=Array.from({length:20},(_,n)=>entry('old'+letters(n),n)),fresh=Array.from({length:count},(_,n)=>entry('new'+letters(n),n+20));
 const booksDocument={version:'keep',notice:'keep',books:[{id:'cet4',name:'保留课程',units:[{id:'original',name:'保留单元',words:old.map(entry=>entry.id)}]}]};
 const source={id:'fixture-source',sha256:'a'.repeat(64),status:'extracted',counts:{headwordRows:count}},scope={id:'fixture-scope',sourceId:source.id,bookId:'cet4',status:'extracted',entries:fresh.map((entry,n)=>({id:'row'+n,headword:entry.word,variants:[],homograph:null})),counts:{headwordRows:count}};
 const mapping={schema:1,scopeId:scope.id,bookId:'cet4',scopeHash:scopeHash(scope),sourceSha256:source.sha256,rows:[],confirmation:{status:'confirmed',confirmedBy:'范围核验员',confirmedAt:'2026-12-03T10:00:00Z',sourceSha256:source.sha256,scopeHash:scopeHash(scope),evidenceUrl:'https://official.test/appendix.pdf'}};
 return {booksDocument,entries:[...old,...fresh],scope,source,mapping,reviews:fresh.map(review)};
}
function rebound(value){value.mapping.scopeHash=scopeHash(value.scope);if(value.mapping.confirmation)value.mapping.confirmation.scopeHash=scopeHash(value.scope);return value;}

test('preview preserves all existing IDs and word positions, appends twenty-word units and a short last unit',()=>{
 const input=fixture(),original=structuredClone(input.booksDocument),plan=compileVocabulary(input);
 assert.equal(plan.canApply,true,JSON.stringify(plan.issues));assert.deepEqual(input.booksDocument,original);assert.deepEqual(plan.proposedBooks.books[0].units[0],original.books[0].units[0]);
 assert.deepEqual(plan.appendedUnits.map(unit=>unit.words.length),[20,5]);assert.equal(plan.counts.addedSenses,25);assert.equal(plan.suggestedMapping.rows.length,25);assert.equal(plan.rows[0].mapping,'unique-match');
 const rerun=compileVocabulary({...input,booksDocument:plan.proposedBooks});assert.equal(rerun.canApply,true);assert.equal(rerun.counts.addedSenses,0);assert.deepEqual(rerun.proposedBooks,plan.proposedBooks);
});

test('missing content, unpublished status, stale human evidence, unconfirmed scope and candidate collisions block apply',()=>{
 const cases=[
  ['missing-entry',value=>{value.entries=value.entries.filter(entry=>entry.id!=='newaa');}],
  ['not-published',value=>{value.entries.find(entry=>entry.id==='newaa').status='reviewed';}],
  ['human-review-missing',value=>{value.entries.find(entry=>entry.id==='newaa').senses[0].meaning='修改释义';}],
  ['scope-unconfirmed',value=>{delete value.mapping.confirmation;}],
  ['mapping-binding',value=>{value.mapping.scopeHash='b'.repeat(64);}],
  ['candidate-id-collision',value=>{value.entries.push(structuredClone(value.entries.at(-1)));}]
 ];
 for(const [code,mutate] of cases){const value=fixture();mutate(value);const result=compileVocabulary(value);assert.equal(result.canApply,false,code);assert(result.issues.some(issue=>issue.code===code),JSON.stringify(result.issues));}
});

test('ambiguous source rows and multiple senses require explicit ownership and required-sense decisions',()=>{
 const input=fixture(1),word=input.entries.at(-1);word.senses.push({...structuredClone(word.senses[0]),id:word.id+'~2',meaning:'第二义项',contexts:[{cloze:'We can ____ another special item before breakfast.',translation:'我们可以在早餐前处理另一个特别的项目。'},{cloze:'They will ____ the final box after dinner.',translation:'他们将在晚饭后处理最后那个箱子。'}]});input.scope.entries[0].homograph='II';input.reviews=[review(word)];rebound(input);
 let plan=compileVocabulary(input);assert(plan.issues.some(issue=>issue.code==='ambiguous-row'));assert(plan.issues.some(issue=>issue.code==='sense-mapping-required'));
 input.mapping.rows=[{sourceRowId:'row0',entryId:word.id,senseIds:[word.id],requiredSenseIds:[word.id,word.id+'~2'],homographReviewed:true,reviewer:'映射核验员',reviewedAt:'2026-12-03T10:00:00Z'}];
 plan=compileVocabulary(input);assert(plan.issues.some(issue=>issue.code==='required-sense-missing'));
 input.mapping.rows[0].senseIds.push(word.id+'~2');plan=compileVocabulary(input);assert.equal(plan.canApply,true,JSON.stringify(plan.issues));assert.equal(plan.counts.requiredSenses,2);
 input.mapping.rows[0].senseIds=['oldaa'];assert(compileVocabulary(input).issues.some(issue=>issue.code==='sense-owner'));
});

test('independent per-page audit can confirm scope without impersonating human content review',()=>{
 const input=fixture(1);delete input.mapping.confirmation;
 input.audit={sourceId:input.source.id,sourceSha256:input.source.sha256,scopeHashes:{[input.scope.id]:scopeHash(input.scope)},type:'extraction-audit',allPagesAgree:true,headwordRows:1,pages:[{pdfPage:1,agree:true}]};input.auditSha256='c'.repeat(64);input.source.independentAudit={sha256:input.auditSha256};
 let plan=compileVocabulary(input);assert.equal(plan.canApply,true,JSON.stringify(plan.issues));assert.equal(plan.rangeVerification,'independent-audit');
 input.reviews=[];assert(compileVocabulary(input).issues.some(issue=>issue.code==='human-review-missing'));
 input.reviews=[review(input.entries.at(-1))];input.scope.entries[0].headword='changed';rebound(input);assert(compileVocabulary(input).issues.some(issue=>issue.code==='scope-unconfirmed'));
});

test('a baseline scope cannot silently publish a Guangdong 2027 course',()=>{
 const input=fixture(1);input.scope.bookId='gd-upgrade';input.mapping.bookId='gd-upgrade';input.mapping.book={name:'广东2027公共英语'};rebound(input);
 let plan=compileVocabulary(input);assert.equal(plan.canApply,false);assert(plan.issues.some(issue=>issue.code==='gd-2027-unconfirmed'));
 input.mapping.confirmation.examYear=2027;input.mapping.confirmation.evidenceUrl='https://eea.gd.gov.cn/ptgk/content/official-subject-requirements.html';input.scope.status='pending-2027';rebound(input);
 plan=compileVocabulary(input);assert.equal(plan.canApply,false);assert(plan.issues.some(issue=>issue.code==='scope-unconfirmed'));
});

test('one source row maps a/an and actor/actress to distinct lexemes instead of interchangeable answer variants',()=>{
 for(const [headword,alternate,relation] of [['a','an','grammar-forms'],['actor','actress','separate-lexemes']]){
  const input=fixture(0),first=entry(headword,30),second=entry(alternate,31);input.entries.push(first,second);input.reviews=[review(first),review(second)];input.scope.entries=[{id:'pair-row',headword,variants:[alternate]}];input.scope.counts.headwordRows=1;input.source.counts.headwordRows=1;rebound(input);
  assert(compileVocabulary(input).issues.some(issue=>issue.code==='variant-relation-review'));
  input.mapping.rows=[{sourceRowId:'pair-row',entryId:headword,senseIds:[headword],requiredSenseIds:[headword],variantRelation:'orthographic',reviewer:'映射复核员',reviewedAt:'2026-12-03T10:00:00Z'}];
  assert(compileVocabulary(input).issues.some(issue=>issue.code==='variant-relation-review'));
  input.mapping.rows[0]={...input.mapping.rows[0],variantRelation:relation,targets:[{entryId:headword,senseIds:[headword],requiredSenseIds:[headword]},{entryId:alternate,senseIds:[alternate],requiredSenseIds:[alternate]}]};
  let plan=compileVocabulary(input);assert.equal(plan.canApply,true,JSON.stringify(plan.issues));assert.deepEqual(plan.rows[0].targets.map(target=>target.entryId),[headword,alternate]);assert.equal(plan.counts.requiredSenses,2);
  first.variants=[alternate];input.reviews=[review(first),review(second)];plan=compileVocabulary(input);assert(plan.issues.some(issue=>issue.code==='variant-as-answer'));
 }
});

test('orthographic variants require explicit classification and complete variant registration',()=>{
 const input=fixture(0),word=entry('colour',45);word.variants=['color'];input.entries.push(word);input.reviews=[review(word)];input.scope.entries=[{id:'row-color',headword:'colour',variants:['color']}];input.scope.counts.headwordRows=1;input.source.counts.headwordRows=1;rebound(input);
 input.mapping.rows=[{sourceRowId:'row-color',entryId:'colour',senseIds:['colour'],requiredSenseIds:['colour'],variantRelation:'orthographic',reviewer:'映射复核员',reviewedAt:'2026-12-03T10:00:00Z'}];
 assert.equal(compileVocabulary(input).canApply,true);delete word.variants;input.reviews=[review(word)];assert(compileVocabulary(input).issues.some(issue=>issue.code==='variant-target-coverage'));
});

test('later expansion seals an old short tail unit without changing its ID, members or order',()=>{
 const first=fixture(1),original=compileVocabulary(first),next=fixture(2);next.booksDocument=original.proposedBooks;
 const tail=structuredClone(next.booksDocument.books[0].units.at(-1)),plan=compileVocabulary(next);assert.equal(plan.canApply,true,JSON.stringify(plan.issues));
 assert.deepEqual(plan.proposedBooks.books[0].units[1],tail);assert(plan.proposedBooks.books[0].sealedPartialUnits.includes(tail.id));assert.deepEqual(plan.appendedUnits.map(unit=>unit.words.length),[1]);
});

test('filesystem preview does not write books, blocked apply leaves bytes unchanged, and approved apply commits once',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-compile-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['words','scopes','sources','reviews','mappings'])fs.mkdirSync(path.join(root,'content',name),{recursive:true});
 const input=fixture(1),write=(file,value)=>fs.writeFileSync(path.join(root,file),JSON.stringify(value,null,2)+'\n');
 write('content/books.json',input.booksDocument);write('content/words/entries.json',input.entries);write('content/scopes/fixture-scope.json',input.scope);write('content/sources/fixture-source.json',input.source);write('content/mappings/fixture.json',input.mapping);
 const options={root,scopeId:'fixture-scope',mappingPath:'content/mappings/fixture.json'},before=fs.readFileSync(path.join(root,'content/books.json'),'utf8');
 assert.equal(compileVocabulary(loadCompilation(options)).canApply,false);assert.equal(fs.readFileSync(path.join(root,'content/books.json'),'utf8'),before);assert.throws(()=>applyCompilation(options),/门禁阻止/);assert.equal(fs.readFileSync(path.join(root,'content/books.json'),'utf8'),before);
 for(const [i,proof] of input.reviews.entries())write('content/reviews/review'+i+'.json',proof);
 const plan=applyCompilation(options);assert.equal(plan.canApply,true);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'content/books.json'))),plan.proposedBooks);assert.deepEqual(plan.proposedBooks.books[0].units[0],input.booksDocument.books[0].units[0]);
 assert.equal(fs.readdirSync(path.join(root,'content')).some(name=>name.endsWith('.tmp')),false);
});
