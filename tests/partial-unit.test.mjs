import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {validateCatalog,lessonsFor,makeQueue,placementWords,derive,deriveIncremental,packSnapshot,sanitizeEvent,questionById} from '../shared/core.mjs';
import {draftRecordForRun,sanitizeDraftRecord,draftsFromRecords} from '../shared/drafts.mjs';
import {preparePractice,nextPracticeStep,practiceProgress} from '../shared/practice.mjs';

const base=catalog(),ids=Object.keys(base.words),NOW=Date.now();
const bookFor=size=>({id:'tail',name:'末单元测试',units:[{id:'last',name:'最后一单元',words:ids.slice(0,size)}]});
function content(book){return {...base,books:[book]};}
function completed(c,lesson,{partial=false,wrong=false,kind='lesson',unitIndex=lesson.unitIndex}={}){
 const id='r_tail_'+lesson.id.replaceAll('.','_')+'_'+kind,queue=makeQueue(c,{bookId:'tail',lessonId:lesson.id,kind,unitIndex,seed:id});
 const events=queue.slice(0,partial?queue.length-1:queue.length).map((q,index)=>sanitizeEvent({id:id+':a'+index,type:'attempt',runId:id,index,qid:q.id,answer:wrong?'incorrect_answer':q.answer,played:true,at:NOW-100000+index*1000},c));
 events.push(sanitizeEvent({id:id+':complete',type:'run_complete',runId:id,kind,bookId:'tail',lessonId:lesson.id,unitIndex,at:NOW-50000},c));
 return {queue,events,id};
}

for(const size of [1,4,5,6,19,20])test(size+'-word final units have no empty lesson and complete at their real queue size',()=>{
 const book=bookFor(size),c=content(book),lessons=lessonsFor(book),newCount=Math.ceil(size/5);
 assert.deepEqual(validateCatalog(c),[]);assert.equal(lessons.length,newCount+2);
 assert.deepEqual(lessons.map(l=>l.index),[...Array.from({length:newCount},(_,i)=>i),4,5]);
 assert.deepEqual(lessons.filter(l=>l.kind==='new').flatMap(l=>l.words),book.units[0].words);
 const all=[];
 for(const lesson of lessons){
  assert(lesson.words.length>0);const {queue,events,id}=completed(c,lesson);
  assert.equal(queue.length,lesson.questionCount);assert.equal(new Set(queue.map(q=>q.id)).size,queue.length);
  assert.equal(queue.length,lesson.kind==='new'?lesson.words.length*2:Math.min(10,size));
  const state=derive(c,events,NOW);assert.equal(state.runs[id].pass,true);assert(state.completed[lesson.id]);
  assert.equal(derive(c,completed(c,lesson,{partial:true}).events,NOW).completed[lesson.id],undefined);
  assert.equal(derive(c,completed(c,lesson,{wrong:true}).events,NOW).runs[id].pass,false);
  if(lesson.kind==='checkpoint')assert.equal(derive(c,completed(c,lesson,{wrong:true}).events,NOW).completed[lesson.id],undefined);
  all.push(...events);
 }
 assert.equal(Object.keys(derive(c,all,NOW).completed).length,lessons.length);
 // Saved queues and retry indexes survive sanitization and a restart.
 const lesson=lessons[0],queue=makeQueue(c,{bookId:'tail',lessonId:lesson.id}),run={id:'r_restart',kind:'lesson',bookId:'tail',lessonId:lesson.id,unitIndex:0,startedAt:NOW-10000,queue,index:0,baseCount:queue.length,practiceVersion:2};
 const first=sanitizeEvent({id:run.id+':a0',type:'attempt',runId:run.id,index:0,qid:queue[0].id,answer:'wrong',at:NOW-9000},c);
 const next=nextPracticeStep(c,run,[first]).run,record=sanitizeDraftRecord(draftRecordForRun(next,'active',NOW-8000),c,NOW),restored=draftsFromRecords([record],[first]).tail;
 assert.equal(restored.index,1);assert.equal(restored.baseCount,queue.length);assert.equal(restored.queue.length,queue.length+1);
 assert.equal(restored.queue.at(-1).id,queue[0].id);assert.deepEqual(preparePractice(c,restored,[first]),restored);assert.equal(practiceProgress(restored,[first]).total,queue.length);
});

test('only the final unit may be partial and unit lengths stay bounded',()=>{
 for(const size of [0,21])assert(validateCatalog(content(bookFor(size))).some(error=>error.includes('末单元')));
 const book=bookFor(4);book.units.push({id:'next',name:'后续单元',words:ids.slice(20,40)});
 assert(validateCatalog(content(book)).some(error=>error.includes('末单元')));
});

test('small books can finish placement and short prerequisite units can finish challenge',()=>{
 for(const size of [1,4,5,6,19,20]){
  const c=content(bookFor(size)),lesson=lessonsFor(c.books[0])[0],placement=completed(c,lesson,{kind:'placement'});
  assert.equal(placement.queue.length,Math.min(12,size));assert.equal(derive(c,placement.events,NOW).runs[placement.id].pass,true);
  // Small prerequisite unit is passed directly to exercise the completion rule;
  // normal books permit this partial layout only in their final unit.
  c.books[0].units.push({id:'next',name:'后续',words:ids.slice(20,40)});
  const challenge=completed(c,lesson,{kind:'challenge',unitIndex:1});
  assert.equal(challenge.queue.length,Math.min(10,size));assert.equal(derive(c,challenge.events,NOW).unlocked.tail,1);
 }
});

test('stratified placement fills slots left by a one-word tail without changing full-unit draws',()=>{
 const book=bookFor(20);book.units.push({id:'second',name:'第二',words:ids.slice(20,40)},{id:'end',name:'末尾',words:ids.slice(40,41)});
 for(const seed of ['a','b','c']){const selected=placementWords(book,seed);assert.equal(selected.length,12);assert.equal(new Set(selected).size,12);assert(selected.includes(ids[40]));}
});

test('published 20-word lesson IDs, questions, scores and saved snapshot replay stay compatible',()=>{
 const book=base.books[0],c=base,lessons=lessonsFor(book).filter(l=>l.unitIndex===0);
 assert.deepEqual(lessons.map(l=>l.id),Array.from({length:6},(_,i)=>book.id+'.'+book.units[0].id+'.'+i));
 assert.deepEqual(lessons.map(l=>l.questionCount),[10,10,10,10,10,10]);assert.deepEqual(lessons.map(l=>l.minutes),[4,4,4,4,5,5]);
 const id='r_legacy_tail',queue=makeQueue(c,{bookId:book.id,lessonId:lessons[0].id,seed:id});
 const events=queue.map((q,index)=>sanitizeEvent({id:id+':a'+index,type:'attempt',runId:id,index,qid:q.id,answer:q.answer,played:true,at:NOW-100000+index*1000},c));
 events.push(sanitizeEvent({id:id+':complete',type:'run_complete',runId:id,bookId:book.id,kind:'lesson',lessonId:lessons[0].id,at:NOW-50000},c));
 const old=deriveIncremental(c,events,NOW),replay=deriveIncremental(c,events,NOW,packSnapshot(old.snapshot));
 assert.equal(replay.mode,'incremental');assert.deepEqual(replay.state,old.state);assert(old.state.completed[lessons[0].id]);assert.equal(old.state.runs[id].ratio,1);
 for(const q of queue){const restored=questionById(c,q.id,id);assert.equal(restored.answer,q.answer);assert.equal(restored.cloze,q.cloze);}
});

for(const size of [1,4])test('a frozen '+size+'-word unit keeps old completions and drafts after appending a new unit',()=>{
 const book=bookFor(size),c=content(book),oldLessons=lessonsFor(book),events=oldLessons.flatMap(lesson=>completed(c,lesson).events),oldState=derive(c,events,NOW);
 const lesson=oldLessons[0],queue=makeQueue(c,{bookId:'tail',lessonId:lesson.id}),run={id:'r_frozen',kind:'lesson',bookId:'tail',lessonId:lesson.id,unitIndex:0,startedAt:NOW-10000,queue,index:0,baseCount:queue.length,practiceVersion:2};
 const saved=draftRecordForRun(run,'active',NOW-9000),expanded=structuredClone(book);expanded.sealedPartialUnits=['last'];expanded.units.push({id:'additional',name:'新增单元',words:ids.slice(20,40)});
 const next=content(expanded);assert.deepEqual(validateCatalog(next),[]);assert.deepEqual(lessonsFor(expanded).filter(l=>l.unitIndex===0),oldLessons);
 const newState=derive(next,events,NOW);for(const lesson of oldLessons)assert.equal(newState.completed[lesson.id],oldState.completed[lesson.id]);assert.equal(newState.unlocked.tail,1);
 assert.equal(sanitizeDraftRecord(saved,next,NOW).run.lessonId,lesson.id);
 for(const sealedPartialUnits of [['last','last'],['missing'],['additional'],'last'])assert(validateCatalog(content({...expanded,sealedPartialUnits})).some(error=>error.includes('列表')));
});
