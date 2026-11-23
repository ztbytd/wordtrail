import {dayKey,mergeEvents} from './core.mjs';

const DAY=86400000;
const WEEK_LABELS=['日','一','二','三','四','五','六'];

export function learningActivity(events=[],now=Date.now()){
 const current=Number(now);
 if(!Number.isFinite(current))throw new RangeError('Invalid activity timestamp');
 const todayKey=dayKey(current);
 const midnight=Date.parse(todayKey+'T00:00:00+08:00');
 const days=Array.from({length:7},(_,index)=>{
  const at=midnight-(6-index)*DAY;
  return {key:dayKey(at),label:WEEK_LABELS[new Date(at+8*3600000).getUTCDay()],minutes:0,attempts:0,active:false,today:index===6};
 });
 const byKey=new Map(days.map(day=>[day.key,day]));
 const milliseconds=new Map(days.map(day=>[day.key,0]));
 for(const event of mergeEvents(events)){
  const at=Number(event.at);
  if(event.type!=='attempt'||event.skipped||!Number.isFinite(at)||at>current)continue;
  if(String(event.qid||'').includes('|listening|')&&!event.played)continue;
  const day=byKey.get(dayKey(at));
  if(!day)continue;
  const duration=Math.max(0,Math.min(Number(event.durationMs)||0,90000));
  milliseconds.set(day.key,milliseconds.get(day.key)+duration);
  day.attempts++;day.active=true;
 }
 for(const day of days)day.minutes=milliseconds.get(day.key)/60000;
 return {
  days,
  totalMinutes:[...milliseconds.values()].reduce((sum,value)=>sum+value,0)/60000,
  totalAttempts:days.reduce((sum,day)=>sum+day.attempts,0),
  activeDays:days.filter(day=>day.active).length
 };
}

export function formatMinutes(value){
 const minutes=Number(value);
 if(!Number.isFinite(minutes)||minutes<=0)return '0';
 return minutes<1?'<1':String(Math.round(minutes));
}
