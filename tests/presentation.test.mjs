import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {grade,lessonsFor,makeQueue,question,sanitizeEvent} from '../shared/core.mjs';
import {meaningChoices} from '../shared/presentation.mjs';

const c=catalog();
function checkChoices(q){
 const choices=meaningChoices(c,q);
 assert.equal(choices.length,4,q.id);
 assert.deepEqual(choices.map(choice=>choice.word),q.options,q.id);
 assert.deepEqual(choices.map(choice=>choice.value),q.optionRefs.map(ref=>'@sense:'+ref.id),q.id);
 assert.equal(new Set(choices.map(choice=>choice.label)).size,4,'重复释义：'+q.id);
 for(const choice of choices){
  assert.match(choice.label,/\p{Script=Han}/u,'缺少中文释义：'+choice.value);
  assert.equal(grade(q,choice.value),choice.value===q.answerValue,q.id);
 }
 assert.equal(choices.find(choice=>choice.value===q.answerValue).label,q.meaning);
}

test('every target word has four distinct Chinese meaning choices with explicit sense values',()=>{
 for(const id of Object.keys(c.words))for(const variant of [0,1])checkChoices(question(c,id,'meaning',variant,'labels-'+variant));
});

test('meaning questions in all lesson, placement and review queues have complete labels',()=>{
 for(const book of c.books){
  for(const lesson of lessonsFor(book))for(const q of makeQueue(c,{bookId:book.id,lessonId:lesson.id,seed:'labels-'+lesson.id}))if(q.skill==='meaning')checkChoices(q);
  for(const seed of ['placement-a','placement-b','placement-c'])for(const q of makeQueue(c,{bookId:book.id,kind:'placement',seed}))if(q.skill==='meaning')checkChoices(q);
  const words=book.units.flatMap(unit=>unit.words);
  for(let offset=0;offset<words.length;offset+=5)for(const q of makeQueue(c,{bookId:book.id,kind:'review',wordIds:words.slice(offset,offset+5),seed:'review-'+offset}))if(q.skill==='meaning')checkChoices(q);
 }
});

test('display labels leave the question and persisted answer grading compatible',()=>{
 const q=question(c,'attend','meaning',0,'stable');
 const before=structuredClone(q),choices=meaningChoices(c,q),now=Date.now();
 for(const [index,choice]of choices.entries()){
  const event=sanitizeEvent({type:'attempt',id:'r_label:a'+index,runId:'r_label',index,qid:q.id,at:now,answer:choice.value},c,now);
  assert.equal(event.answer,choice.word);assert.equal(event.answerSenseId,choice.value.slice(7));
  assert.equal(event.correct,choice.value===q.answerValue);
 }
 assert.deepEqual(q,before);
 assert(choices.some(choice=>choice.value==='@sense:borrow'&&choice.label===c.words.borrow.meaning));
 const overridden={...q,meaning:'参加活动'};
 assert.equal(meaningChoices(c,overridden).find(choice=>choice.value===q.answerValue).label,'参加活动');
});

test('missing translations fail explicitly instead of showing English as a meaning',()=>{
 const q=question(c,'attend','meaning');
 assert.throws(()=>meaningChoices(c,{...q,options:[q.answer,'unknown-distractor']}),/缺少中文释义：unknown-distractor/);
 assert.throws(()=>meaningChoices(c,{...q,meaning:''}),/缺少中文释义：attend/);
 assert.throws(()=>meaningChoices(c,{...q,options:null}),/题目缺少选项/);
});
