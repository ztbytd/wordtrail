import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,sanitizeEvent,question,grade,isNearMiss,editDistance} from '../shared/core.mjs';

const c=catalog(),HOUR=3600000,NOW=Date.now();
const words=c.books[0].units.flatMap(u=>u.words);
const long=words.find(id=>c.words[id].word.length>=5&&/^[a-z]+$/i.test(c.words[id].word));
const typo=w=>w.slice(0,-1)+(w.at(-1)==='z'?'y':'z');

test('edit distance counts one wrong, missing, extra or swapped letter as 1',()=>{
 assert.equal(editDistance('colour','colour'),0);
 assert.equal(editDistance('colour','colpur'),1);
 assert.equal(editDistance('colour','colur'),1);
 assert.equal(editDistance('colour','coloure'),1);
 assert.equal(editDistance('colour','coluor'),1);
 assert.equal(editDistance('colour','cloure'),2);
 assert.ok(editDistance('a','abcdef')>2);
});

test('variant spellings listed on a question are graded correct',()=>{
 const q={answer:'colour',variants:['color']};
 assert.equal(grade(q,'colour'),true);assert.equal(grade(q,' Color '),true);assert.equal(grade(q,'colr'),false);
 assert.equal(grade({answer:'colour'},'color'),false);
});

test('a near miss is one edit away from the answer or a variant, never for short words',()=>{
 const q={answer:'colour',variants:['color']};
 assert.equal(isNearMiss(q,'colur'),true);
 assert.equal(isNearMiss(q,'colr'),true);
 assert.equal(isNearMiss(q,'colour'),false);
 assert.equal(isNearMiss(q,'color'),false);
 assert.equal(isNearMiss(q,'clr'),false);
 assert.equal(isNearMiss(q,''),false);
 assert.equal(isNearMiss({answer:'go'},'gp'),false);
 assert.equal(isNearMiss({answer:'cat'},'cut'),true);
});

test('spelling questions carry entry variants',()=>{
 const id=words.find(w=>c.words[w].variants?.length);
 if(!id)return;
 const q=question(c,id,'spelling',0);
 assert.deepEqual(q.variants,c.words[id].variants);
 assert.equal(grade(q,c.words[id].variants[0]),true);
});

test('a corrected near miss is kept on the record and still counts as wrong',()=>{
 assert.ok(long,'needs a word of five letters or more');
 const q=question(c,long,'spelling',0),word=c.words[long].word,miss=typo(word);
 assert.equal(isNearMiss(q,miss),true);
 const base={type:'attempt',runId:'r_nm',index:0,qid:q.id,at:NOW-HOUR,played:true,durationMs:3000};
 const fixed=sanitizeEvent({...base,id:'r_nm:a0',answer:word,hinted:true,nearMiss:miss},c,Infinity);
 assert.equal(fixed.nearMiss,miss);assert.equal(fixed.correct,false);
 const clean=sanitizeEvent({...base,id:'r_nm2:a0',runId:'r_nm2',answer:word},c,Infinity);
 assert.equal('nearMiss' in clean,false);assert.equal(clean.correct,true);
 assert.equal(sanitizeEvent({...base,id:'r_nm3:a0',runId:'r_nm3',answer:word,nearMiss:'x'.repeat(400)},c,Infinity).nearMiss.length,150);
 // Derived state treats the corrected attempt as a miss.
 const s=derive(c,[fixed],NOW);
 assert.ok(s.weakWords.includes(long));
});
