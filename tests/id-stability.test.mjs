import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {catalog,checkPublishedIds,recordPublishedIds,contentVersion} from '../scripts/validate-content.mjs';
import {validateEntries,entriesToWords,validateAliases,validateCatalog,questionById,sanitizeEvent,derive,makeQueue,runSummary} from '../shared/core.mjs';

const base=catalog();
const clone=()=>structuredClone(base);
const now=Date.UTC(2026,10,20,4);
const attempt=(qid,answer,index=0,at=now-3600000,runId='r1')=>({id:runId+':a'+index,type:'attempt',at,runId,index,qid,answer,durationMs:1000});
const ctx=n=>({cloze:'Sentence '+n+' has one ____ here.',translation:'译文'+n});
const entry=over=>({id:'adapt',word:'adapt',status:'published',senses:[{id:'adapt',meaning:'适应',contexts:[ctx(1),ctx(2)],distractors:['a','b','c']}],...over});

test('retired is an optional boolean and is carried into the catalog word',()=>{
 assert.deepEqual(validateEntries([entry({retired:true})]),[]);
 assert.match(validateEntries([entry({retired:'yes'})]).join('\n'),/退役标记/);
 assert.equal(entriesToWords([entry({retired:true})]).adapt.retired,true);
 assert.equal('retired' in entriesToWords([entry()]).adapt,false);
 assert.equal('retired' in entriesToWords([entry({retired:false})]).adapt,false);
});

test('books cannot teach a retired sense, but its old records still resolve',()=>{
 const c=clone();c.words.attend.retired=true;
 assert.match(validateCatalog(c).join('\n'),/已退役词条 attend/);
 assert.equal(questionById(c,'attend|meaning|0').id,'attend|meaning|0');
 const e=sanitizeEvent(attempt('attend|context|1','wrong'),c,now);
 assert.equal(e.qid,'attend|context|1');assert.equal(e.correct,false);
 const state=derive(c,[e],now);
 assert.ok(state.learned.has('attend'));assert.ok(state.skills['attend|context']);
 assert.equal(state.dueWords.includes('attend'),false);
 assert.deepEqual(derive(base,[e],now).dueWords,['attend']);
});

test('review queues skip retired senses',()=>{
 const c=clone();c.words.attend.retired=true;
 const q=makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['attend','course'],seed:'s'});
 assert.ok(q.length>0);assert.ok(q.every(x=>x.wordId==='course'));
 assert.throws(()=>makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['__missing_test_word__'],seed:'s'}),/未知复习词条/);
});

test('an alias resolves an old ID to the new sense in questions, events and derived state',()=>{
 const c=clone();c.aliases={coursework:'course'};
 assert.equal(questionById(c,'coursework|meaning|0').id,'course|meaning|0');
 assert.equal(questionById(c,'coursework|context|5').id,'course|context|1');
 assert.equal(questionById(c,'coursework|nope|0'),null);
 assert.equal(questionById(base,'coursework|meaning|0'),null);
 const e=sanitizeEvent(attempt('coursework|spelling|0','course'),c,now);
 assert.equal(e.qid,'course|spelling|0');assert.equal(e.correct,true);
 const raw=attempt('coursework|spelling|0','wrong');
 const state=derive(c,[raw],now);
 assert.ok(state.learned.has('course'));assert.equal(state.learned.has('coursework'),false);
 assert.ok(state.skills['course|spelling']);assert.deepEqual(state.dueWords,['course']);
 assert.deepEqual(runSummary(c,[raw],{id:'r1'}).weak,['course']);
});

test('an existing sense ID is never redirected by an alias',()=>{
 const c=clone();c.aliases={course:'attend'};
 assert.equal(questionById(c,'course|meaning|0').id,'course|meaning|0');
 assert.match(validateAliases(c.aliases,c.words).join('\n'),/别名与现有词条冲突/);
 assert.equal(questionById({...clone(),aliases:{toString:'course'}},'constructor|meaning|0'),null);
});

test('alias data is checked',()=>{
 const words=clone().words;words.attend.retired=true;
 assert.deepEqual(validateAliases({},words),[]);
 assert.deepEqual(validateAliases({coursework:'course'},words),[]);
 assert.match(validateAliases([],words).join('\n'),/必须是对象/);
 assert.match(validateAliases({legacy_fixture_alias:'__missing_test_word__'},words).join('\n'),/指向不存在的词条/);
 assert.match(validateAliases({legacy_fixture_alias:'attend'},words).join('\n'),/指向已退役词条/);
 assert.match(validateAliases({'a|b':'course'},words).join('\n'),/别名ID无效/);
});

test('deleting a published ID fails unless it is retired or aliased',()=>{
 const published=Object.keys(base.words);
 assert.deepEqual(checkPublishedIds(published,base.words,{}),[]);
 const words=clone().words;delete words.attend;
 assert.match(checkPublishedIds(published,words,{}).join('\n'),/已发布词条不能删除 attend/);
 assert.deepEqual(checkPublishedIds(published,words,{attend:'course'}),[]);
 const retired=clone().words;retired.attend.retired=true;
 assert.deepEqual(checkPublishedIds(published,retired,{}),[]);
 assert.match(checkPublishedIds({},base.words,{}).join('\n'),/字符串数组/);
});

test('recording published IDs only ever adds',()=>{
 assert.deepEqual(recordPublishedIds(['zeta','attend'],{attend:{},beta:{}}),['attend','beta','zeta']);
 assert.deepEqual(recordPublishedIds(undefined,{b:{},a:{}}),['a','b']);
});

test('the shipped published list protects every current sense',()=>{
 const published=JSON.parse(fs.readFileSync(new URL('../content/published-ids.json',import.meta.url),'utf8'));
 assert.deepEqual([...published].sort(),Object.keys(base.words).sort());
 assert.deepEqual(base.aliases,{});
});

test('the catalog carries a content version that follows its content',()=>{
 assert.match(base.contentVersion,/^[0-9a-f]{12}$/);
 assert.equal(catalog().contentVersion,base.contentVersion);
 const c=clone();assert.equal(contentVersion(c),base.contentVersion);
 c.words.attend.meaning='出席';assert.notEqual(contentVersion(c),base.contentVersion);
 const d=clone();d.aliases={coursework:'course'};assert.notEqual(contentVersion(d),base.contentVersion);
});
