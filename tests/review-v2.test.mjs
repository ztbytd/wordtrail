import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,deriveIncremental,packSnapshot,sanitizeEvent,question,dueJitter,DERIVE_VERSION,ALGORITHMS,REVIEW_LIMITS,DEFAULT_REVIEW_LIMIT} from '../shared/core.mjs';

const c=catalog(),HOUR=3600000,DAY=86400000;
// Noon in Shanghai, so whole-day steps never cross a date boundary by accident.
const T=Date.UTC(2026,0,5,4),NOW=T+40*DAY;
let n=0;
const answer=(qid,at,{wrong=false,hinted=false}={})=>{const id='r_v2_'+(n++);const word=qid.split('|')[0];return sanitizeEvent({id:id+':a0',type:'attempt',runId:id,index:0,qid,at,answer:wrong?'wrong':word,hinted,played:true,durationMs:2000},c,Infinity);};
const settings=(over,at)=>sanitizeEvent({id:'s_v2_'+(n++),type:'settings',at,...over},c,Infinity);
const Q='maintain|context|1',KEY='maintain|context';
const days=(count,from=0)=>Array.from({length:count},(_,i)=>answer(Q,T+(from+i)*DAY));
const skill=(events,algorithm,now=NOW)=>derive(c,events,now,{algorithm}).skills[KEY];
function plain(v){if(v instanceof Set)return [...v].map(plain);if(Array.isArray(v))return v.map(plain);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,x])=>[k,plain(x)]));return v;}

test('version 2 is the default and both versions stay available',()=>{
 assert.equal(DERIVE_VERSION,2);assert.deepEqual(ALGORITHMS,[1,2]);
 assert.equal(derive(c,[],NOW).algorithm,2);assert.equal(derive(c,[],NOW,{algorithm:1}).algorithm,1);
 assert.throws(()=>derive(c,[],NOW,{algorithm:3}),/未知复习算法/);
});

test('the jitter is ±10%, the same on every device and differs between records',()=>{
 const values=Array.from({length:2000},(_,i)=>dueJitter('r_'+i+':a0'));
 assert.ok(values.every(v=>v>=0.9&&v<=1.1));
 assert.ok(Math.min(...values)<0.92&&Math.max(...values)>1.08);
 assert.equal(dueJitter('r_x:a3'),dueJitter('r_x:a3'));
 // 2001 possible values: 2000 IDs spread over about 1260 of them when uniform.
 assert.ok(new Set(values.map(v=>v.toFixed(4))).size>1100);
});

test('intervals grow to 120 days in version 2 and stop at 30 days in version 1',()=>{
 const steps=[.25,1,3,7,14,30,60,120];
 for(let k=1;k<=9;k++){
  const events=days(k),last=events.at(-1),v2=skill(events,2),v1=skill(events,1);
  const level=Math.min(k,8);
  assert.equal(v2.level,level);
  assert.equal(v2.dueAt-last.at,Math.round(steps[level-1]*DAY*dueJitter(last.id)),'v2 after '+k+' days');
  assert.equal(v1.dueAt-last.at,[.25,1,3,7,14,30][Math.min(k,6)-1]*DAY,'v1 after '+k+' days');
 }
 const v2=skill(days(8),2);assert.ok(v2.dueAt-T-7*DAY>=108*DAY&&v2.dueAt-T-7*DAY<=132*DAY);
 assert.equal(skill(days(3),2).status,'fluent');assert.equal(skill(days(2),2).status,'learning');
});

test('a fluent miss drops two levels in version 2 and starts over in version 1',()=>{
 const miss=answer(Q,T+6*DAY,{wrong:true}),events=[...days(6),miss];
 const v2=skill(events,2),v1=skill(events,1);
 assert.equal(v2.level,4);assert.equal(v2.status,'weak');assert.equal(v2.streak,0);
 assert.equal(v2.dueAt-miss.at,Math.round(7*DAY*dueJitter(miss.id)));
 assert.equal(v1.status,'weak');assert.equal(v1.streak,0);assert.equal(v1.dueAt-miss.at,600000);
 // A hint on a fluent skill counts as a miss too, but leaves it learning.
 const hint=answer(Q,T+6*DAY,{hinted:true}),h=skill([...days(6),hint],2);
 assert.equal(h.level,4);assert.equal(h.status,'learning');
});

test('a fluent skill drops once a day and a same-day correction does not climb back',()=>{
 const base=[...days(6),answer(Q,T+6*DAY,{wrong:true})];
 const fix=answer(Q,T+6*DAY+HOUR),again=answer(Q,T+6*DAY+2*HOUR,{wrong:true});
 let r=skill([...base,fix],2);
 assert.equal(r.level,4);assert.equal(r.status,'learning');assert.equal(r.dueAt-fix.at,Math.round(7*DAY*dueJitter(fix.id)));
 r=skill([...base,fix,again],2);assert.equal(r.level,4);assert.equal(r.status,'weak');
 // The next day climbs one level and is fluent again.
 const next=answer(Q,T+7*DAY);r=skill([...base,fix,again,next],2);
 assert.equal(r.level,5);assert.equal(r.status,'fluent');assert.equal(r.dueAt-next.at,Math.round(14*DAY*dueJitter(next.id)));
});

test('a skill still being learned starts over after a miss in both versions',()=>{
 const miss=answer(Q,T+2*DAY,{wrong:true}),events=[...days(2),miss];
 for(const algorithm of [1,2]){const r=skill(events,algorithm);assert.equal(r.status,'weak');assert.equal(r.streak,0);assert.equal(r.dueAt-miss.at,600000);}
 assert.equal(skill(events,2).level,0);
 const next=answer(Q,T+3*DAY),r=skill([...events,next],2);
 assert.equal(r.level,1);assert.equal(r.dueAt-next.at,Math.round(.25*DAY*dueJitter(next.id)));
});

// 25 words, each missed yesterday a minute apart: the first is the most overdue.
const words=c.books[0].units.flatMap(u=>u.words).slice(0,25);
const missed=words.map((id,i)=>answer(question(c,id,'meaning',0).id,NOW-DAY+i*60000,{wrong:true}));

test('the review limit keeps the most overdue words and defers the rest',()=>{
 let s=derive(c,[settings({reviewLimit:20},NOW-2*DAY),...missed],NOW);
 assert.equal(s.reviewLimit,20);assert.deepEqual(s.dueWords,words.slice(0,20));assert.equal(s.deferredWords,5);
 assert.ok(s.due.every(r=>words.slice(0,20).includes(r.wordId)));
 assert.equal(derive(c,missed,NOW).reviewLimit,DEFAULT_REVIEW_LIMIT);assert.equal(derive(c,missed,NOW).dueWords.length,25);
 s=derive(c,[settings({reviewLimit:20},NOW-2*DAY),...missed],NOW,{algorithm:1});
 assert.equal(s.dueWords.length,25);assert.equal(s.deferredWords,0);
});

test('words reviewed today count toward the limit once and the limit resets the next day',()=>{
 const limit=settings({reviewLimit:20},NOW-2*DAY);
 const today=words.slice(0,3).flatMap((id,i)=>{const qid=question(c,id,'meaning',0).id;return [answer(qid,NOW-HOUR+i*1000),answer(qid,NOW-HOUR+i*1000+500)];});
 let s=derive(c,[limit,...missed,...today],NOW);
 assert.equal(s.reviewedToday,3);assert.deepEqual(s.dueWords,words.slice(3,20));assert.equal(s.deferredWords,5);
 // A reviewed word that is due again today (missed in the review) comes back
 // without taking a new place: still 17 others, still 5 deferred.
 const slip=answer(question(c,words[0],'meaning',0).id,NOW-HOUR+5000,{wrong:true});
 s=derive(c,[limit,...missed,...today,slip],NOW-HOUR+6000);
 assert.deepEqual(s.dueWords,words.slice(3,20));
 s=derive(c,[limit,...missed,...today,slip],NOW);
 assert.deepEqual(s.dueWords,[...words.slice(3,20),words[0]]);assert.equal(s.deferredWords,5);assert.equal(s.reviewedToday,3);
 s=derive(c,[limit,...missed,...today],NOW+DAY);
 assert.equal(s.reviewedToday,0);assert.equal(s.dueWords.length,20);assert.equal(s.dueWords[0],words[3]);
});

test('review limit presets remain shortcuts and custom integer limits are kept',()=>{
 assert.deepEqual(REVIEW_LIMITS,[20,50,100,200,500]);
 assert.equal(settings({reviewLimit:50},T).reviewLimit,50);
 assert.equal(settings({reviewLimit:37},T).reviewLimit,37);
 assert.equal(derive(c,[settings({reviewLimit:50},T),settings({reviewLimit:37},T+1000)],NOW).reviewLimit,37);
 for(const reviewLimit of [0,-1,1.5,1001,NaN,Infinity,'37'])assert.equal('reviewLimit' in settings({reviewLimit},T),false);
});

test('snapshots of one version are never continued by the other',()=>{
 const events=[...days(6),answer(Q,T+6*DAY,{wrong:true})];
 const v1=deriveIncremental(c,events,NOW,null,{algorithm:1});
 const v2=deriveIncremental(c,events,NOW,v1.snapshot);
 assert.equal(v2.mode,'full');assert.equal(v2.state.skills[KEY].level,4);
 assert.equal(deriveIncremental(c,events,NOW,packSnapshot(v1.snapshot)).mode,'full');
 assert.equal(deriveIncremental(c,events,NOW,v2.snapshot).mode,'incremental');
});

test('incremental derivation with the limit matches a full one across days and stored snapshots',()=>{
 const limit=settings({reviewLimit:20},NOW-2*DAY),later=words.slice(0,4).map((id,i)=>answer(question(c,id,'meaning',0).id,NOW-HOUR+i*1000));
 const first=[limit,...missed],all=[...first,...later];
 const stored=JSON.parse(JSON.stringify(packSnapshot(deriveIncremental(c,first,NOW-2*HOUR).snapshot)));
 for(const now of [NOW,NOW+DAY]){
  const r=deriveIncremental(c,all,now,stored);
  assert.equal(r.mode,'incremental');assert.deepStrictEqual(plain(r.state),plain(derive(c,all,now)));
 }
 const r=deriveIncremental(c,all,NOW,deriveIncremental(c,first,NOW-2*HOUR).snapshot);
 assert.equal(r.mode,'incremental');assert.deepStrictEqual(plain(r.state),plain(derive(c,all,NOW)));
});
