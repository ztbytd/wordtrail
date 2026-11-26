import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,deriveIncremental,packSnapshot,makeQueue,lessonsFor,sanitizeEvent} from '../shared/core.mjs';

const c=catalog(),HOUR=3600000,DAY=86400000;

function random(seed){let a=seed>>>0;return ()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return ((t^(t>>>14))>>>0)/4294967296;};}
// Sets become arrays so their order is compared too (the learned list is shown in order).
function plain(value){if(value instanceof Set)return [...value].map(plain);if(Array.isArray(value))return value.map(plain);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,plain(v)]));return value;}
const same=(a,b,message)=>assert.deepStrictEqual(plain(a),plain(b),message);

// Lessons, reviews, placements, challenges and settings on several books, with
// wrong, hinted, skipped and unplayed answers, abandoned runs and corrected v2 runs.
function history(count,seed){
 const rnd=random(seed),pick=list=>list[Math.floor(rnd()*list.length)],events=[];
 let clock=Date.UTC(2026,0,1),run=0;
 const push=e=>events.push(sanitizeEvent(e,c,Infinity));
 while(events.length<count){
  clock+=rnd()<.2?Math.floor(rnd()*2*DAY):Math.floor(rnd()*HOUR);
  const b=rnd()<.8?c.books[0]:pick(c.books),roll=rnd();
  if(roll<.08){push({id:'s_'+(run++),type:'settings',at:clock,book:pick(c.books).id,goal:pick([5,10,15]),theme:pick(['system','light','dark']),onboarded:rnd()<.9});continue;}
  const id='r_'+(run++);let queue,complete;
  if(roll<.65){const l=pick(lessonsFor(b).filter(l=>l.unitIndex<4));queue=makeQueue(c,{bookId:b.id,kind:'lesson',lessonId:l.id,seed:id});complete={kind:'lesson',lessonId:l.id,unitIndex:l.unitIndex};}
  else if(roll<.85){const words=b.units.slice(0,3).flatMap(u=>u.words);queue=makeQueue(c,{bookId:b.id,kind:'review',wordIds:Array.from({length:8},()=>pick(words)),seed:id});complete={kind:'review'};}
  else if(roll<.93){queue=makeQueue(c,{bookId:b.id,kind:'placement',seed:id});complete={kind:'placement'};}
  else{const unitIndex=1+Math.floor(rnd()*Math.min(3,b.units.length-1));queue=makeQueue(c,{bookId:b.id,kind:'challenge',unitIndex,seed:id});complete={kind:'challenge',unitIndex};}
  const v2=rnd()<.5;let index=0;
  for(const q of queue){
   const wrong=rnd()<.15,hinted=rnd()<.05,skipped=rnd()<.03;
   push({id:id+':a'+index,type:'attempt',runId:id,index:index++,qid:q.id,at:(clock+=Math.floor(rnd()*20000)),answer:wrong?'wrong':q.answer,hinted,skipped,played:rnd()<.9,durationMs:Math.floor(rnd()*30000)});
   if(v2&&(wrong||hinted))push({id:id+':a'+index,type:'attempt',runId:id,index:index++,qid:q.id,at:(clock+=5000),answer:q.answer,played:true,durationMs:4000});
  }
  if(rnd()<.9)push({id:id+':complete',type:'run_complete',runId:id,at:(clock+=1000),bookId:b.id,...complete,...v2?{practiceVersion:2}:{}});
 }
 return events.slice(0,count);
}

test('incremental derivation matches a full derivation for 10,000 random events',()=>{
 const rnd=random(7),events=history(10000,42);
 // Most records arrive in order; some come late from another device, older
 // than records already applied, and some batches use an earlier clock.
 const delivery=events.map((e,i)=>({e,key:rnd()<.004?e.at+rnd()*5*DAY:e.at,i})).sort((a,b)=>a.key-b.key||a.i-b.i).map(x=>x.e);
 const lastAt=events.at(-1).at;
 let delivered=[],snapshot=null,checks=0;const modes={full:0,incremental:0};
 for(let at=0,batch=0;at<delivery.length;batch++){
  const size=rnd()<.7?1+Math.floor(rnd()*5):1+Math.floor(rnd()*120);
  delivered=delivered.concat(delivery.slice(at,at+size));at+=size;
  const newest=Math.max(...delivered.slice(-size).map(e=>e.at));
  const now=rnd()<.02?newest-Math.floor(rnd()*6*HOUR):newest+Math.floor(rnd()*HOUR);
  // Snapshots are kept in memory, or stored and read back like the client does.
  const stored=snapshot&&rnd()<.15?JSON.parse(JSON.stringify(packSnapshot(snapshot))):snapshot;
  const result=deriveIncremental(c,delivered,now,stored);modes[result.mode]++;snapshot=result.snapshot;
  if(batch%25===0||at>=delivery.length){same(result.state,deriveIncremental(c,delivered,now).state,'batch '+batch);checks++;}
 }
 assert.equal(delivered.length,10000);
 assert(checks>=20,'compared '+checks+' times');
 assert(modes.incremental>modes.full*3,JSON.stringify(modes));
 assert(modes.full>5,'late records and clock changes recompute: '+JSON.stringify(modes));
 const final=derive(c,delivered,lastAt+DAY);
 assert(final.learned.size>100&&Object.keys(final.completed).length>20&&final.xp>0,'the history exercises real progress');
});

test('a snapshot continues with only the new events',()=>{
 const events=history(600,3),now=events.at(-1).at+HOUR;
 const first=deriveIncremental(c,events.slice(0,500),now);
 assert.equal(first.mode,'full');
 const next=deriveIncremental(c,events,now,first.snapshot);
 assert.equal(next.mode,'incremental');assert.equal(next.snapshot.count,600);
 same(next.state,derive(c,events,now));
 // Continuing does not change the earlier result.
 same(first.state,derive(c,events.slice(0,500),now));
 // The same events with a later clock reuse the snapshot; due lists and today's counts follow the clock.
 const later=deriveIncremental(c,events,now+3*DAY,next.snapshot);
 assert.equal(later.mode,'incremental');same(later.state,derive(c,events,now+3*DAY));
});

test('older records, late attempts for counted runs, other content and damaged snapshots recompute',()=>{
 const events=history(400,9),now=events.at(-1).at+HOUR;
 const base=deriveIncremental(c,events.slice(1),now);
 const older=deriveIncremental(c,events,now,base.snapshot);
 assert.equal(older.mode,'full');same(older.state,derive(c,events,now));
 // An attempt sorting after its run's completion changes that completion.
 const done=events.find(e=>e.type==='run_complete'),attempt=events.find(e=>e.type==='attempt'&&e.runId===done.runId);
 const late=sanitizeEvent({...attempt,id:done.runId+':a99',index:99,at:now-1000},c,Infinity);
 const withLate=deriveIncremental(c,[...events,late],now,deriveIncremental(c,events,now).snapshot);
 assert.equal(withLate.mode,'full');same(withLate.state,derive(c,[...events,late],now));
 // A catalog with more words (a shard loaded) or another content version.
 const more={...c,words:{...c.words,zzzextra:{...Object.values(c.words)[0],id:'zzzextra',word:'zzzextra'}}};
 assert.equal(deriveIncremental(more,events,now,base.snapshot).mode,'full');
 assert.equal(deriveIncremental({...c,contentVersion:'other'},events,now,base.snapshot).mode,'full');
 // A stored snapshot that was edited or truncated is ignored.
 const packed=JSON.parse(JSON.stringify(packSnapshot(base.snapshot)));
 packed.fold.xp+=20;assert.equal(deriveIncremental(c,events.slice(1),now,packed).mode,'full');
 for(const bad of [{...packed,fold:null},{...packed,count:-1},{...packed,count:1e9},{...packed,v:99},'x',42])
  same(deriveIncremental(c,events.slice(1),now,bad).state,base.state);
 // A clock moved back excludes records the snapshot already applied.
 const back=deriveIncremental(c,events,events[200].at,deriveIncremental(c,events,now).snapshot);
 assert.equal(back.mode,'full');same(back.state,derive(c,events,events[200].at));
});

test('one answer after 10,000 events updates in under 50ms',()=>{
 const events=history(10000,5),now=events.at(-1).at+HOUR;
 const {snapshot}=deriveIncremental(c,events,now);
 const q=makeQueue(c,{bookId:c.books[0].id,kind:'lesson',lessonId:lessonsFor(c.books[0])[0].id,seed:'bench'})[0];
 const times=[];
 for(let i=0;i<15;i++){
  const answer=sanitizeEvent({id:'bench'+i+':a0',type:'attempt',runId:'bench'+i,index:0,qid:q.id,at:now+i,answer:q.answer,played:true,durationMs:3000},c,Infinity);
  const list=[...events,answer],start=performance.now();
  const result=deriveIncremental(c,list,now+i,snapshot);
  times.push(performance.now()-start);assert.equal(result.mode,'incremental');
 }
 times.sort((a,b)=>a-b);const median=times[7];
 assert(median<50,'median '+median.toFixed(1)+'ms');
});

test('the device keeps the snapshot as a cache next to its records',async()=>{
 const {loadDeviceState,saveDeviceState}=await import('../client/storage.mjs');
 const memory=()=>{const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),m};};
 const events=history(300,11),now=events.at(-1).at+HOUR,store=memory();
 const {snapshot}=deriveIncremental(c,events,now);
 assert(saveDeviceState(store,'alice',{events,ack:[],draftRecords:[],snapshot},c));
 const loaded=loadDeviceState(store,'alice',c);
 assert.equal(loaded.issues.length,0);
 const resumed=deriveIncremental(c,loaded.events,now,loaded.snapshot);
 assert.equal(resumed.mode,'incremental');same(resumed.state,derive(c,events,now));
 // An unreadable snapshot is not a record problem and only means a full derivation.
 store.setItem('wordtrail:snapshot:alice','{broken');
 const again=loadDeviceState(store,'alice',c);
 assert.equal(again.issues.length,0);assert.equal(again.snapshot,null);
 assert.equal(store.getItem('wordtrail:recovery:alice:snapshot'),null);
 // When the records cannot be saved, no snapshot is left that could outrun them.
 const full=memory();full.setItem=(k,v)=>{if(k.startsWith('wordtrail:events:'))throw new Error('quota');full.m.set(k,v);};
 full.m.set('wordtrail:snapshot:alice','old');
 assert.equal(saveDeviceState(full,'alice',{events,ack:[],draftRecords:[],snapshot},c),false);
 assert.equal(full.getItem('wordtrail:snapshot:alice'),null);
 // Callers that do not pass a snapshot leave the stored one alone.
 assert(saveDeviceState(store,'alice',{events,ack:[],draftRecords:[]},c));
 assert.equal(store.getItem('wordtrail:snapshot:alice'),'{broken');
});
