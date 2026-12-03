import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {planVocabularyRelease,buildSourceMemberships,groupCourseWords,compileRelease,prepareCourseMemberships} from '../scripts/compile-vocabulary-release.mjs';
import {scopeHash} from '../scripts/compile-vocabulary.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';
import {entriesToWords,lessonsFor} from '../shared/core.mjs';

const entry=(id,n)=>({id,word:id,status:'published',version:1,senses:[{id,pos:'v.',meaning:'含义'+n,contexts:[{cloze:'We can ____ this particular item before the next meeting.',translation:'我们可以在下次会议前处理这个特定项目。'},{cloze:'They will ____ another item after the final meeting ends.',translation:'最后一次会议结束后，他们将处理另一个项目。'}],distractors:['borrow','invite','discard']}]});
const review=e=>({kind:'human',decision:'approved',entryId:e.id,contentHash:entryHash(e),reviewer:'Fixture reviewer',reviewedAt:'2026-12-03T12:00:00Z',notes:'Fixture only.'});
function fixture(n=25){
 const old=Array.from({length:20},(_,i)=>entry('old'+String.fromCharCode(97+i),i)),fresh=Array.from({length:n},(_,i)=>entry('new'+String.fromCharCode(97+Math.floor(i/26))+String.fromCharCode(97+i%26),i+20));
 const source={id:'fixture',sha256:'a'.repeat(64),status:'extracted',counts:{headwordRows:n},independentAudit:{sha256:'b'.repeat(64)}};
 const scope={id:'cet4-2016',sourceId:source.id,bookId:'cet4',status:'extracted',entries:fresh.map((e,i)=>({id:'row'+i,headword:e.word,variants:[],related:[]}))};
 const audit={document:{sourceId:source.id,sourceSha256:source.sha256,scopeHashes:{[scope.id]:scopeHash(scope)},headwordRows:n,type:'extraction-audit',allPagesAgree:true,pages:[{agree:true}]},sha256:'b'.repeat(64)};
 const entries=[...old,...fresh],mapping=buildSourceMemberships({entries,scopes:[scope]});
 return {entries,booksDocument:{version:'old',notice:'old',books:[{id:'cet4',name:'四级',units:[{id:'original',name:'原单元',words:old.map(e=>e.id)}]}]},memberships:mapping.memberships,scopes:[scope],sources:[source],audits:[audit],reviews:fresh.map(review),baselinePublishedEntries:old};
}

test('multi-book release preserves every old unit/lesson and appends deterministic twenty-word units',()=>{
 const input=fixture(),before=structuredClone(input),plan=planVocabularyRelease(input);
 assert(plan.canApply,JSON.stringify(plan.issues));assert.deepEqual(input,before);assert.deepEqual(plan.proposedBooks.books[0].units[0],input.booksDocument.books[0].units[0]);
 assert.deepEqual(plan.changes[0].appended.map(unit=>unit.words.length),[20,5]);assert.equal(plan.counts.preservedOldLessons,lessonsFor(input.booksDocument.books[0]).length);
 const rerun=planVocabularyRelease({...input,booksDocument:plan.proposedBooks});assert(rerun.canApply);assert.equal(rerun.counts.addedSenses,0);assert.deepEqual(rerun.proposedBooks,plan.proposedBooks);
 const more=entry('later',99);input.entries.push(more);input.reviews.push(review(more));input.memberships.push({...structuredClone(input.memberships[0]),entryId:more.id,entryHash:entryHash(more),senseIds:[more.id]});input.memberships.at(-1).sourceRefs[0].headword=more.word;input.scopes[0].entries[0].variants.push(more.word);input.audits[0].document.scopeHashes[input.scopes[0].id]=scopeHash(input.scopes[0]);
 const expanded=planVocabularyRelease({...input,booksDocument:plan.proposedBooks});assert(expanded.canApply,JSON.stringify(expanded.issues));assert.deepEqual(expanded.proposedBooks.books[0].units.slice(0,3),plan.proposedBooks.books[0].units);assert(expanded.proposedBooks.books[0].sealedPartialUnits.includes(plan.changes[0].appended.at(-1).id));
});

test('a source title capitalization needs explicit dictionary evidence and keeps spelling distinctions',()=>{
 const input=fixture(1),fresh=input.entries.at(-1);fresh.word='Miss';fresh.caseSensitive=true;
 input.scopes[0].entries[0].headword='miss';input.audits[0].document.scopeHashes['cet4-2016']=scopeHash(input.scopes[0]);input.reviews=[review(fresh)];
 const adjustment={kind:'title-capitalization',from:'miss',to:'Miss',basis:'The dictionary title uses initial capitalization.',dictionaryURL:'https://dictionary.cambridge.org/dictionary/english/miss'};
 const mappings=change=>buildSourceMemberships({entries:input.entries,scopes:input.scopes,rowMappings:[{scopeId:'cet4-2016',sourceRowId:'row0',entryIds:[fresh.id],spellingAdjustments:{[fresh.id]:change}}]}).memberships;
 assert(planVocabularyRelease({...input,memberships:mappings(adjustment)}).canApply);
 for(const change of [undefined,{...adjustment,from:'other'},{...adjustment,to:'MISS'},{...adjustment,basis:''},{...adjustment,dictionaryURL:''}])assert(!planVocabularyRelease({...input,memberships:mappings(change)}).canApply);
});

test('greedy grouping defers both forward and reverse distractors by displayed spelling without dropping words',()=>{
 const es=['alpha','beta','gamma','delta'].map((id,i)=>entry(id,i));es[0].senses[0].distractors=['beta','invite','discard'];es[3].senses[0].distractors=['gamma','invite','discard'];
 const words=entriesToWords(es),result=groupCourseWords(es.map(e=>e.id),words,{size:3});assert.deepEqual(result.groups,[['alpha','gamma'],['beta','delta']]);assert.equal(result.groups.flat().length,4);
 for(const group of result.groups)for(const id of group)for(const other of group)if(id!==other)assert(!words[id].distractors.includes(other));
 assert.deepEqual(groupCourseWords(es.map(e=>e.id),words,{size:3}),result);
});

test('draft status, stale content/reviews, bad source scope, wrong source membership and 2027 claims cannot apply',()=>{
 for(const [code,mutate]of [['not-published',x=>{x.entries.at(-1).status='draft';}],['membership-content-hash',x=>{x.entries.at(-1).senses[0].meaning='变更释义';}],['publication-review-missing',x=>{x.reviews=[];}],['scope-audit-binding',x=>{x.audits[0].document.sourceSha256='f'.repeat(64);}],['scope-not-admitted',x=>{x.scopes[0].status='pending-2027';}],['book-source-binding',x=>{x.memberships[0].sourceRefs[0].entryId='missing';}]]){const input=fixture(1);mutate(input);const plan=planVocabularyRelease(input);assert.equal(plan.canApply,false,code);assert(plan.issues.some(issue=>issue.code===code),JSON.stringify(plan.issues));}
 const input=fixture(1);input.scopes[0].id='hvet-english-2021';input.memberships=buildSourceMemberships({entries:input.entries,scopes:input.scopes}).memberships;input.audits[0].document.scopeHashes={'hvet-english-2021':scopeHash(input.scopes[0])};const gd=planVocabularyRelease(input);assert(gd.canApply,JSON.stringify(gd.issues));assert.equal(gd.proposedBooks.books.at(-1).name,'广东专升本英语');assert.match(gd.proposedBooks.books.at(-1).description,/2021课标/);assert.equal(planVocabularyRelease({...input,bookMetadata:{'gd-upgrade':{name:'广东2027官方词书'}}}).canApply,false);
});

test('source memberships keep book overlap, explicit independent forms, family provenance and unknown rows visible',()=>{
 const a=entry('a',1),an=entry('an',2),ability=entry('ability',3),base={id:'cet4-2016',sourceId:'src',entries:[{id:'row',headword:'a',variants:['an'],related:[{headword:'ability',variants:[]}]}]},six={...structuredClone(base),id:'cet6-full-2016'};
 const plan=buildSourceMemberships({entries:[a,an,ability],scopes:[base,six],provenanceItems:[{id:'ability',word:'ability',sourceRefs:[{role:'family',scopeId:'cet4-2016',sourceId:'src',parentEntryId:'row',entryId:'related',relatedIndex:0}]}]});
 assert.deepEqual(plan.memberships.find(row=>row.entryId==='a').bookIds,['cet4','cet6']);assert(plan.memberships.some(row=>row.entryId==='an'));assert.deepEqual(plan.memberships.find(row=>row.entryId==='ability').sourceRoles,['family']);assert.equal(plan.sourceSenseCoverage,'not-certified');
 const missing=buildSourceMemberships({entries:[a],scopes:[{...base,entries:[{id:'unknown',headword:'absent'}]}]});assert(missing.issues.some(issue=>issue.code==='unmatched-source-row'));
});

test('already-published boundary is content-hash exact and cannot exempt an edited entry from review',()=>{
 const input=fixture(1);input.baselinePublishedEntries.push(structuredClone(input.entries.at(-1)));input.reviews=[];assert(planVocabularyRelease(input).canApply);
 input.entries.at(-1).phonetic={us:'/changed/'};input.memberships[0].entryHash=entryHash(input.entries.at(-1));const plan=planVocabularyRelease(input);assert(!plan.canApply);assert(plan.issues.some(issue=>issue.code==='publication-review-missing'));
});

test('an unpublished nonmember cannot supply an otherwise published target dependency',()=>{
 const input=fixture(1),helper=entry('helper',99);helper.status='draft';input.entries.push(helper);const target=input.entries.at(-2);target.senses[0].distractors[0]=helper.id;input.memberships[0].entryHash=entryHash(target);input.reviews=[review(target)];
 const plan=planVocabularyRelease(input);assert.equal(plan.canApply,false);assert(plan.issues.some(issue=>issue.code==='nonpublished-catalog-entries'&&issue.entryIds.includes('helper')));
 helper.status='published';assert.equal(planVocabularyRelease(input).canApply,true);
});

test('filesystem preview is read-only and apply rejects unpublished content before atomically replacing only books',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-course-release-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const input=fixture(2),put=(file,value)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),JSON.stringify(value,null,2)+'\n');};
 put('content/books.json',input.booksDocument);put('content/words/entries.json',input.entries);put('content/reviews/records.json',input.reviews);put('.local/baseline.json',input.baselinePublishedEntries);put('.local/membership.json',{memberships:input.memberships});
 const scopes=['cet4-2016','cet6-full-2016','hvet-english-2021'].map(id=>({...structuredClone(input.scopes[0]),id})),audit=input.audits[0].document;audit.scopeHashes=Object.fromEntries(scopes.map(scope=>[scope.id,scopeHash(scope)]));const source=input.sources[0];source.independentAudit.path='content/sources/audit.json';put(source.independentAudit.path,audit);source.independentAudit.sha256=createHash('sha256').update(fs.readFileSync(path.join(root,source.independentAudit.path))).digest('hex');put('content/sources/'+source.id+'.json',source);for(const scope of scopes)put('content/scopes/'+scope.id+'.json',scope);
 const options={root,membershipFile:'.local/membership.json',baselineFile:'.local/baseline.json'},before=fs.readFileSync(path.join(root,'content/books.json'));assert(compileRelease({...options,previewDir:'.local/preview'}).canApply);assert.deepEqual(fs.readFileSync(path.join(root,'content/books.json')),before);
 input.entries.at(-1).status='draft';put('content/words/entries.json',input.entries);assert.throws(()=>compileRelease({...options,apply:true}),/门禁/);assert.deepEqual(fs.readFileSync(path.join(root,'content/books.json')),before);
 input.entries.at(-1).status='published';put('content/words/entries.json',input.entries);const publishedBefore=fs.readFileSync(path.join(root,'content/words/entries.json'));const result=compileRelease({...options,apply:true});assert(result.canApply);assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'content/books.json'))),result.proposedBooks);assert.deepEqual(fs.readFileSync(path.join(root,'content/words/entries.json')),publishedBefore);assert(!fs.readdirSync(path.join(root,'content')).some(name=>name.endsWith('.tmp')));
 put('content/drafts/archived-copy.json',[{...structuredClone(input.entries.at(-1)),status:'draft'}]);const prepared=prepareCourseMemberships({root,previewDir:'.local/after-publication'});assert.equal(prepared.counts.preservedDraftCopies,1);assert.equal(prepared.counts.entries,input.entries.length);assert.deepEqual(fs.readFileSync(path.join(root,'content/words/entries.json')),publishedBefore);
 const stale={...structuredClone(input.entries.at(-1)),status:'draft'};stale.forms=['changed'];put('content/drafts/archived-copy.json',[stale]);assert.throws(()=>prepareCourseMemberships({root,previewDir:'.local/stale-copy'}),/重复拥有者/);
});
