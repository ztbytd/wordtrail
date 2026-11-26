import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {validateEntries,entriesToWords,question,questionById,validateCatalog,grade} from '../shared/core.mjs';
import {TRIAL_IDS} from './trial-ids.mjs';

const ctx=(n)=>({cloze:'Sentence '+n+' has one ____ here.',translation:'译文'+n});
const entry=(over={})=>({id:'review',word:'review',phonetic:{us:'/rɪˈvjuː/'},status:'published',version:1,forms:['reviews','reviewed'],
 senses:[{id:'review',pos:'v.',meaning:'复习；回顾',contexts:[ctx(1),ctx(2),{...ctx(3),level:2}],distractors:['protect','provide','attend','reduce','borrow'],collocations:['review notes']},
  {id:'review~2',pos:'n.',meaning:'评论',contexts:[ctx(4),ctx(5)],distractors:['factor','method','course']}],...over});

test('a complete multi-sense entry is valid and becomes one catalog word per sense',()=>{
 assert.deepEqual(validateEntries([entry()]),[]);
 const words=entriesToWords([entry()]);
 assert.deepEqual(Object.keys(words),['review','review~2']);
 assert.equal(words.review.senseId,'review:1');assert.equal(words['review~2'].senseId,'review:2');
 assert.equal(words['review~2'].entryId,'review');assert.equal('entryId' in words.review,false);
 assert.equal(words.review.word,'review');assert.equal(words['review~2'].word,'review');
 assert.equal(words.review.contexts[2].level,2);assert.equal('level' in words.review.contexts[0],false);
 assert.deepEqual(words.review.forms,['reviews','reviewed']);assert.equal(words.review.pos,'v.');
});

test('only published entries are included unless other statuses are requested',()=>{
 const draft=entry({id:'adapt',word:'adapt',status:'draft',senses:[{...entry().senses[0],id:'adapt'}]});
 assert.deepEqual(Object.keys(entriesToWords([entry(),draft])),['review','review~2']);
 assert.ok(entriesToWords([entry(),draft],{statuses:['draft','published']}).adapt);
});

test('invalid entries report each problem',()=>{
 const bad=(over,senseOver)=>validateEntries([entry({...over,senses:[{...entry().senses[0],...senseOver}]})]).join('\n');
 assert.match(bad({status:'live'}),/状态无效/);
 assert.match(bad({},{id:'review~1'}),/义项ID应为 review/);
 assert.match(bad({},{contexts:[ctx(1)]}),/至少需要2条语境/);
 assert.match(bad({},{contexts:[ctx(1),{cloze:'no blank',translation:'x'}]}),/例句结构错误/);
 assert.match(bad({},{distractors:['a','b']}),/干扰项/);
 assert.match(bad({},{distractors:['a','b','review']}),/干扰项/);
 assert.match(bad({},{distractors:['a','b','a']}),/干扰项/);
 assert.match(bad({},{distractors:['a','b','Review']}),/干扰项/);
 assert.match(bad({},{distractors:['a','b','A']}),/干扰项/);
 for(const level of [0,-1,1.5])assert.match(bad({},{contexts:[ctx(1),{...ctx(2),level}]}),/例句结构错误/,String(level));
 assert.match(bad({},{meaning:''}),/缺少释义/);
 assert.match(validateEntries([entry(),entry()]).join('\n'),/词条重复/);
 assert.match(validateEntries([entry({senses:[entry().senses[0],{...entry().senses[1],id:'review~3'}]})]).join('\n'),/义项ID应为 review~2/);
 assert.match(validateEntries([entry({id:'bad id'})]).join('\n'),/词条ID无效/);
 assert.match(validateEntries({}).join('\n'),/数组/);
});

test('extra contexts get their own question IDs and old IDs keep their sentence',()=>{
 const c={words:entriesToWords([entry()])};
 for(const v of [0,1,2]){const q=questionById(c,'review|context|'+v);assert.equal(q.id,'review|context|'+v);assert.equal(q.cloze,c.words.review.contexts[v].cloze);}
 assert.equal(question(c,'review','context',3).id,'review|context|0');
 assert.equal(questionById(c,'review|context|3'),null);
 assert.equal(questionById(c,'review~2|context|2'),null);
 for(const bad of ['review|context|01','review|context|-1','review|context|','review|context|1.0','review|context'])assert.equal(questionById(c,bad),null,bad);
 assert.equal(questionById(c,'review~2|meaning|1').meaning,'评论');
 assert.ok(grade(questionById(c,'review~2|spelling|0'),'review'));
});

test('more than three distractors show a stable draw of three',()=>{
 const c={words:entriesToWords([entry()])};
 const a=question(c,'review','meaning',0,'seed-1'),b=question(c,'review','meaning',0,'seed-1');
 assert.equal(a.options.length,4);assert.deepEqual(a.options,b.options);assert.ok(a.options.includes('review'));
 assert.equal(new Set(a.options).size,4);
 const seen=new Set();for(let i=0;i<40;i++)for(const o of question(c,'review','meaning',0,'s'+i).options)seen.add(o);
 assert.deepEqual([...seen].sort(),['attend','borrow','protect','provide','reduce','review']);
});

test('the real catalog keeps every existing question exactly as before',()=>{
 const c=catalog();
 assert.deepEqual(validateCatalog(c),[]);
 assert.equal(TRIAL_IDS.size,75);
 for(const [id,w] of Object.entries(c.words).filter(([id])=>TRIAL_IDS.has(id))){
  assert.equal(w.contexts.length,2);assert.equal(w.distractors.length,3);assert.equal(w.senseId,id+':1');
  for(const skill of ['meaning','context','spelling','listening'])for(const v of [0,1]){
   const q=questionById(c,id+'|'+skill+'|'+v,'seed');
   assert.equal(q.id,id+'|'+skill+'|'+v);assert.equal(q.cloze,w.contexts[v].cloze);
   assert.deepEqual([...q.options].sort(),[w.word,...w.distractors].sort());
  }
  assert.equal(questionById(c,id+'|context|2'),null);
 }
});
