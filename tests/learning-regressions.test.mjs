import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,makeQueue,lessonsFor,question,sanitizeEvent,mergeEvents,dayKey,SKILLS} from '../shared/core.mjs';

const c=catalog(),NOW=Date.now(),DAY=86400000;
const attempt=(runId,index,q,{at=NOW-1000+index,wrong=false,hinted=false,skipped=false,played=true}={})=>sanitizeEvent({id:runId+':a'+index,type:'attempt',runId,index,qid:q.id,at,answer:wrong?'wrong':q.answer,hinted,skipped,played,durationMs:1500},c,NOW);
const completion=(runId,{kind='review',bookId='cet6',lessonId=null,unitIndex=0,at=NOW}={})=>sanitizeEvent({id:runId+':complete',type:'run_complete',runId,kind,bookId,lessonId,unitIndex,practiceVersion:2,at},c,NOW);

test('a corrected all-books review settles once without completing either book course',()=>{
 const id='r_all_books',queue=makeQueue(c,{kind:'review',bookId:'cet6',wordIds:['attend','sustain'],seed:id});
 const events=queue.map((q,index)=>attempt(id,index,q,{wrong:index===0}));
 events.push(attempt(id,queue.length,queue[0]));events.push(completion(id));
 const state=derive(c,mergeEvents(events,events),NOW);
 assert.equal(state.runs[id].complete,true);assert.equal(state.runs[id].bookId,'cet6');
 assert.equal(state.runs[id].correct,3);assert.equal(state.runs[id].valid,4);
 assert.equal(state.xp,5);assert.equal(state.todayDone,1);assert.equal(Object.keys(state.completed).length,0);
 assert(state.learned.has('attend'));assert(state.learned.has('sustain'));
});

test('cross-book review support does not loosen lesson or challenge word boundaries',()=>{
 const questions=c.books[0].units[0].words.slice(0,10).map(id=>question(c,id,'meaning',1));
 for(const kind of ['lesson','challenge']){
  const id='r_wrong_book_'+kind,events=questions.map((q,index)=>attempt(id,index,q));
  events.push(completion(id,{kind,bookId:'cet6',lessonId:lessonsFor(c.books[1])[0].id,unitIndex:1}));
  const state=derive(c,events,NOW);
  assert.equal(state.runs[id]?.complete,undefined);assert.equal(state.xp,0);assert.equal(state.todayDone,0);
  assert.equal(Object.keys(state.completed).length,0);assert.equal(state.unlocked.cet6,undefined);
 }
});

test('review targets all due abilities, including listening, without duplicate initial questions',()=>{
 const dueSkills=SKILLS.map((skill,index)=>({wordId:'lecture',skill,dueAt:NOW-index*1000}));
 dueSkills.push({...dueSkills[0]});
 const queue=makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['lecture','lecture'],dueSkills,seed:'due-abilities'});
 assert.deepEqual(new Set(queue.map(q=>q.skill)),new Set(SKILLS));
 assert.equal(queue.length,4);assert.equal(new Set(queue.map(q=>q.id)).size,queue.length);
 assert(queue.every(q=>q.variant===1));
});

test('an answered listening review clears that overdue ability, but a skip leaves it due',()=>{
 const old=attempt('r_old_listening',0,question(c,'lecture','listening'),{at:NOW-700000,wrong:true});
 const due=derive(c,[old],NOW).due;
 const queue=makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['lecture'],dueSkills:due,seed:'listening-review'});
 assert.equal(queue.length,2);assert.equal(queue[0].skill,'listening');assert.equal(queue[1].skill,'context');
 for(const skipped of [false,true]){
  const id=skipped?'r_skip_listening':'r_clear_listening';
  const events=queue.map((q,index)=>attempt(id,index,q,{skipped:skipped&&q.skill==='listening',played:!skipped||q.skill!=='listening'}));
  const state=derive(c,[old,...events,completion(id,{bookId:'cet4'})],NOW);
  assert.equal(state.runs[id].complete,true);assert.equal(state.xp,5);
  assert.equal(state.due.some(row=>row.wordId==='lecture'&&row.skill==='listening'),skipped);
  assert.equal(state.skills['lecture|listening'].count,skipped?1:2);
 }
});

test('the five-word cap selects the longest-overdue words ahead of optional early practice',()=>{
 const wordIds=c.books[0].units[0].words.slice(0,8);
 const dueSkills=wordIds.slice(1,7).map((wordId,index)=>({wordId,skill:'meaning',dueAt:NOW-(index+1)*10000}));
 const before=JSON.stringify({wordIds,dueSkills});
 for(const seed of ['first-session','second-session']){
  const queue=makeQueue(c,{kind:'review',bookId:'cet4',wordIds,dueSkills,seed});
  assert.deepEqual([...new Set(queue.map(q=>q.wordId))],wordIds.slice(2,7).reverse());
  assert.equal(new Set(queue.map(q=>q.wordId)).size,5);
 }
 assert.equal(JSON.stringify({wordIds,dueSkills}),before);
});

test('default early review remains mixed and ignores unselected due skills',()=>{
 const queue=makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['attend'],dueSkills:[{wordId:'lecture',skill:'listening',dueAt:NOW-1000}],seed:'early'});
 assert.deepEqual(queue.map(q=>q.skill),['context','meaning']);
 assert.equal(new Set(queue.map(q=>q.id)).size,2);
 assert.throws(()=>makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['__missing_review_fixture__']}),/未知复习词条/);
 assert.throws(()=>makeQueue(c,{kind:'review',bookId:'cet4',wordIds:['attend'],dueSkills:[{wordId:'attend',skill:'missing'}]}),/未知复习能力/);
});

test('an error followed by a same-day correction starts a new independent-success day',()=>{
 const base=Date.parse(dayKey(NOW)+'T00:00:00+08:00')-5*DAY,q=question(c,'attend','meaning');
 const events=[
  attempt('r_memory_0',0,q,{at:base+1000}),
  attempt('r_memory_1',0,q,{at:base+2000,wrong:true}),
  attempt('r_memory_2',0,q,{at:base+3000})
 ];
 let skill=derive(c,events,NOW).skills['attend|meaning'];
 assert.equal(skill.streak,1);assert.equal(skill.days.size,1);assert.equal(skill.status,'learning');
 events.push(attempt('r_memory_3',0,q,{at:base+DAY+1000}),attempt('r_memory_4',0,q,{at:base+2*DAY+1000}));
 skill=derive(c,events,NOW).skills['attend|meaning'];assert.equal(skill.streak,3);assert.equal(skill.status,'fluent');
});

test('a hint and immediate correction cannot turn two earlier successful days into fluent status',()=>{
 const base=Date.parse(dayKey(NOW)+'T00:00:00+08:00')-5*DAY,q=question(c,'attend','meaning');
 const events=[
  attempt('r_hint_memory_0',0,q,{at:base+1000}),
  attempt('r_hint_memory_1',0,q,{at:base+DAY+1000}),
  attempt('r_hint_memory_2',0,q,{at:base+2*DAY+1000,hinted:true}),
  attempt('r_hint_memory_3',0,q,{at:base+2*DAY+2000})
 ];
 let skill=derive(c,events,NOW).skills['attend|meaning'];assert.equal(skill.streak,1);assert.equal(skill.status,'learning');
 events.push(attempt('r_hint_memory_4',0,q,{at:base+3*DAY+1000}),attempt('r_hint_memory_5',0,q,{at:base+4*DAY+1000}));
 skill=derive(c,events,NOW).skills['attend|meaning'];assert.equal(skill.streak,3);assert.equal(skill.status,'fluent');
});

test('slightly future-dated records do not create activity, settings or rewards before their time',()=>{
 const id='r_future_course',lessonId=lessonsFor(c.books[0])[0].id;
 const queue=makeQueue(c,{kind:'lesson',bookId:'cet4',lessonId,seed:id});
 const events=queue.map((q,index)=>attempt(id,index,q,{at:NOW+1000+index}));
 events.push(completion(id,{kind:'lesson',bookId:'cet4',lessonId,at:NOW+2000}));
 events.push(sanitizeEvent({id:'future_settings',type:'settings',book:'cet6',goal:15,onboarded:true,at:NOW+500},c,NOW));
 const before=derive(c,events,NOW);assert.equal(before.learned.size,0);assert.equal(before.xp,0);assert.equal(before.todayDone,0);assert.equal(before.book,'cet4');assert.equal(before.goal,10);
 const after=derive(c,events,NOW+3000);assert.equal(after.xp,20);assert.equal(after.todayDone,1);assert.equal(after.book,'cet6');assert.equal(after.goal,15);assert(after.completed[lessonId]);
});
