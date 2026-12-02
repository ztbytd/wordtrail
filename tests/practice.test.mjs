import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {makeQueue,lessonsFor,sanitizeEvent,derive,runSummary} from '../shared/core.mjs';
import {preparePractice,nextPracticeStep,practiceProgress} from '../shared/practice.mjs';
import {sanitizeDraftRecord,draftRecordForRun} from '../shared/drafts.mjs';
import {aliasDraftFixture} from './draft-alias-fixture.mjs';

const c=catalog(),now=Date.now(),lessonId=lessonsFor(c.books[0])[0].id;
function run(kind='lesson'){
 const queue=makeQueue(c,{bookId:'cet4',kind,lessonId,seed:'retry-test'});
 return {id:'r_retry',bookId:'cet4',kind,lessonId,queue,index:0,baseCount:queue.length,practiceVersion:2};
}
function answer(r,{wrong=false,hinted=false,skipped=false}={}){
 const q=r.queue[r.index];return sanitizeEvent({id:r.id+':a'+r.index,type:'attempt',at:now,runId:r.id,index:r.index,qid:q.id,answer:wrong?'wrong':q.answer,played:true,hinted,skipped},c);
}
function completion(r){return sanitizeEvent({id:r.id+':complete',type:'run_complete',at:now,runId:r.id,bookId:r.bookId,lessonId:r.lessonId,kind:r.kind,practiceVersion:2},c);}

test('wrong question returns after the original questions, keeping its word and skill',()=>{
 const r=run(),events=[answer(r,{wrong:true})],next=nextPracticeStep(c,r,events);
 assert.equal(next.run.index,1);assert.equal(next.run.queue.length,11);assert.equal(next.run.queue[10].id,r.queue[0].id);
 assert.equal(next.complete,false);assert.equal(r.queue.length,10);assert.equal(practiceProgress(next.run,events).percent,0);
});
test('the last wrong answer cannot finish the lesson and repeated failures return again',()=>{
 const r=run();r.index=9;let events=[answer(r,{wrong:true})];let next=nextPracticeStep(c,r,events);
 assert(!next.complete);assert.equal(next.run.index,10);
 events.push(answer(next.run,{wrong:true}));next=nextPracticeStep(c,next.run,events);
 assert(!next.complete);assert.equal(next.run.queue.length,12);
 events.push(answer(next.run));next=nextPracticeStep(c,next.run,events);assert(next.complete);
});
test('a hint schedules an independent retry, while skipped listening does not loop',()=>{
 let r=run(),next=nextPracticeStep(c,r,[answer(r,{hinted:true})]);assert.equal(next.run.queue.length,11);
 r.queue=[r.queue.find(q=>q.skill==='listening')];r.baseCount=1;
 next=nextPracticeStep(c,r,[answer(r,{skipped:true})]);assert(next.complete);assert.equal(next.run.queue.length,1);
});
test('a saved correction queue resumes exactly without appending duplicates',()=>{
 let r=run();const events=[answer(r,{wrong:true})];r=nextPracticeStep(c,r,events).run;
 const restored=preparePractice(c,JSON.parse(JSON.stringify(r)),events);
 assert.deepEqual(restored,r);assert.equal(restored.queue.length,11);
});
test('an older draft adds prior mistakes once and preserves the current input',()=>{
 const r=run();delete r.practiceVersion;delete r.baseCount;
 const events=[answer(r,{wrong:true})];r.index=3;r.input='par';
 const migrated=preparePractice(c,r,events);assert.equal(migrated.queue.length,11);assert.equal(migrated.index,3);assert.equal(migrated.input,'par');
 assert.equal(preparePractice(c,migrated,events).queue.length,11);
});
test('first-pass scores stay unchanged after correction, with one course reward',()=>{
 let r=run(),events=[];
 for(let i=0;i<10;i++){events.push(answer(r,{wrong:i===0}));r=nextPracticeStep(c,r,events).run;}
 assert.equal(practiceProgress(r,events).percent,90);
 assert.equal(practiceProgress(r,events).retrying,true);
 assert(!derive(c,[...events,completion(r)],now).completed[lessonId]);
 events.push(answer(r));assert(nextPracticeStep(c,r,events).complete);
 const end=completion(r),state=derive(c,[...events,end,end],now),stats=runSummary(c,events,r);
 assert(state.completed[lessonId]);assert.equal(state.xp,20);assert.equal(state.runs[r.id].ratio,.9);
 assert.equal(stats.correct,9);assert.equal(stats.valid,10);assert.equal(stats.corrected,1);assert.deepEqual(stats.weak,[]);
 assert.equal(practiceProgress(r,events).percent,100);
});
test('correcting a placement does not turn a failed first pass into a pass',()=>{
 let r=run('placement'),events=[];
 for(let i=0;i<12;i++){events.push(answer(r,{wrong:i<4}));r=nextPracticeStep(c,r,events).run;}
 for(let i=0;i<4;i++){events.push(answer(r));const next=nextPracticeStep(c,r,events);if(i<3)assert(!next.complete);r=next.run;}
 const state=derive(c,[...events,completion(r)],now);assert.equal(state.runs[r.id].pass,false);assert.equal(state.recommended.cet4,0);
});
test('repeating one question cannot satisfy course completion requirements',()=>{
 const r=run(),events=Array.from({length:10},(_,index)=>answer({...r,index,queue:Array.from({length:10},()=>r.queue[0])}));
 assert.equal(Object.keys(derive(c,[...events,completion(r)],now).completed).length,0);
});
test('long correction sessions remain valid and cannot become fluent in one day',()=>{
 let r=run(),events=[];r.queue=[r.queue[0]];r.baseCount=1;
 for(let i=0;i<65;i++){events.push(answer(r,{wrong:true}));r=nextPracticeStep(c,r,events).run;}
 events.push(answer(r));assert(nextPracticeStep(c,r,events).complete);
 assert.equal(derive(c,events,now).skills[r.queue[0].wordId+'|'+r.queue[0].skill].status,'learning');
});

test('advancing clears a near miss and schedules a clean independent spelling retry',()=>{
 const r=run();r.index=r.queue.findIndex(q=>q.skill==='spelling');Object.assign(r,{input:'course',nearMiss:'coursz',hinted:true,played:true});
 const row=sanitizeEvent({...answer(r,{hinted:true}),nearMiss:'coursz'},c),next=nextPracticeStep(c,r,[row]);
 assert.equal(row.correct,false);assert.equal(next.run.queue.at(-1).id,r.queue[r.index].id);
 for(const field of ['input','nearMiss','hinted','played'])assert.equal(next.run[field],undefined);
 assert.equal(r.nearMiss,'coursz');
});

test('merged alias originals count unique questions without moving indexes or losing retry provenance',()=>{
 const {content,run:old,at}=aliasDraftFixture();
 let r=sanitizeDraftRecord(draftRecordForRun({...old,index:0,input:'',nearMiss:''},'active',at+1000),content).run,events=[];
 assert.equal(practiceProgress(r,events).total,2);assert.equal(r.baseCount,3);
 const respond=wrong=>{
  const q=r.queue[r.index],row=sanitizeEvent({id:r.id+':a'+r.index,type:'attempt',at:Date.now(),runId:r.id,index:r.index,qid:q.id,answer:wrong?'incorrect_answer':q.answer,played:true},content);
  events.push(row);const next=nextPracticeStep(content,r,events);r=next.run;
  if(!next.complete)r=sanitizeDraftRecord(draftRecordForRun(r),content).run;
  return next.complete;
 };
 assert.equal(respond(true),false);assert.equal(r.index,1);assert.equal(r.queue.length,6);assert.equal(r.sourceQueue.length,6);
 assert.equal(respond(false),false);assert.equal(respond(false),false);
 assert.equal(r.index,3);assert.equal(practiceProgress(r,events).percent,100);
 while(r.index<r.queue.length-1)assert.equal(respond(false),false);
 assert.equal(respond(false),true);assert.equal(practiceProgress(r,events).percent,100);
 assert.deepEqual(events.map(e=>e.index),[0,1,2,3,4,5]);
});
