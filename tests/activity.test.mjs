import test from 'node:test';
import assert from 'node:assert/strict';
import {learningActivity,formatMinutes} from '../shared/activity.mjs';

const at=value=>Date.parse(value);
function attempt(id,time,extra={}){
 return {id,type:'attempt',at:at(time),qid:'maintain|meaning|0',durationMs:30000,...extra};
}

test('empty activity returns seven real China calendar days and no invented progress',()=>{
 const result=learningActivity([],at('2026-11-24T10:00:00+08:00'));
 assert.deepEqual(result.days.map(day=>day.key),['2026-11-18','2026-11-19','2026-11-20','2026-11-21','2026-11-22','2026-11-23','2026-11-24']);
 assert.deepEqual(result.days.map(day=>day.label),['三','四','五','六','日','一','二']);
 assert.deepEqual(result.days.map(day=>day.today),[false,false,false,false,false,false,true]);
 assert(result.days.every(day=>day.minutes===0&&day.attempts===0&&!day.active));
 assert.equal(result.totalMinutes,0);assert.equal(result.totalAttempts,0);assert.equal(result.activeDays,0);
});

test('events on either side of China midnight belong to different days',()=>{
 const events=[attempt('before','2026-11-23T15:59:59Z'),attempt('after','2026-11-23T16:00:00Z')];
 const result=learningActivity(events,at('2026-11-23T16:01:00Z'));
 assert.equal(result.days[5].key,'2026-11-23');assert.equal(result.days[5].minutes,.5);
 assert.equal(result.days[6].key,'2026-11-24');assert.equal(result.days[6].minutes,.5);
 assert.equal(result.activeDays,2);assert.equal(result.totalAttempts,2);
});

test('the rolling seven-day window includes its first midnight and excludes earlier dates',()=>{
 const events=[
  attempt('outside','2026-11-17T23:59:59+08:00'),
  attempt('start','2026-11-18T00:00:00+08:00'),
  attempt('today','2026-11-24T09:00:00+08:00')
 ];
 const result=learningActivity(events,at('2026-11-24T10:00:00+08:00'));
 assert.equal(result.days[0].attempts,1);assert.equal(result.totalAttempts,2);
 assert.equal(result.totalMinutes,1);assert.equal(result.activeDays,2);
});

test('repeated sync events count once while distinct attempts remain separate',()=>{
 const event=attempt('same','2026-11-24T09:00:00+08:00');
 const result=learningActivity([event,{...event},attempt('different','2026-11-24T09:01:00+08:00')],at('2026-11-24T10:00:00+08:00'));
 assert.equal(result.totalAttempts,2);assert.equal(result.totalMinutes,1);assert.equal(result.activeDays,1);
});

test('skips and unplayed listening do not count, while played listening and other skills do',()=>{
 const time='2026-11-24T09:00:00+08:00';
 const events=[
  attempt('skip',time,{skipped:true}),
  attempt('unplayed',time,{qid:'maintain|listening|1',played:false}),
  attempt('played',time,{qid:'maintain|listening|1',played:true}),
  attempt('spelling',time,{qid:'maintain|spelling|1',played:false}),
  {id:'settings',type:'settings',at:at(time),durationMs:90000}
 ];
 const result=learningActivity(events,at('2026-11-24T10:00:00+08:00'));
 assert.equal(result.totalAttempts,2);assert.equal(result.totalMinutes,1);assert.equal(result.activeDays,1);
});

test('duration is capped per answer, invalid or negative duration is zero, and future events are excluded',()=>{
 const time='2026-11-24T09:00:00+08:00';
 const events=[
  attempt('long',time,{durationMs:1000000}),
  attempt('negative',time,{durationMs:-30000}),
  attempt('missing',time,{durationMs:undefined}),
  attempt('invalid',time,{durationMs:'invalid'}),
  attempt('future','2026-11-24T10:00:00.001+08:00',{durationMs:90000}),
  attempt('bad-date',time,{at:NaN})
 ];
 const result=learningActivity(events,at('2026-11-24T10:00:00+08:00'));
 assert.equal(result.totalAttempts,4);assert.equal(result.totalMinutes,1.5);
 assert.equal(result.days[6].minutes,1.5);assert.equal(result.activeDays,1);
});

test('a zero-duration valid attempt still records an active day without adding time',()=>{
 const result=learningActivity([attempt('instant','2026-11-24T09:00:00+08:00',{durationMs:0})],at('2026-11-24T10:00:00+08:00'));
 assert.equal(result.totalAttempts,1);assert.equal(result.activeDays,1);assert.equal(result.totalMinutes,0);
});

test('minute formatting preserves no-activity and short-session distinctions',()=>{
 assert.equal(formatMinutes(0),'0');assert.equal(formatMinutes(-1),'0');assert.equal(formatMinutes(NaN),'0');
 assert.equal(formatMinutes(.01),'<1');assert.equal(formatMinutes(.999),'<1');
 assert.equal(formatMinutes(1),'1');assert.equal(formatMinutes(1.5),'2');assert.equal(formatMinutes(10.2),'10');
});
