import {questionById,firstAttempts} from './core.mjs';

const needsRetry=row=>!row.skipped&&(!row.correct||row.hinted);
const rowsFor=(events,run)=>events.filter(e=>e.type==='attempt'&&e.runId===run.id).sort((a,b)=>a.index-b.index);

// Older in-progress lessons gain the same correction phase without losing answers.
export function preparePractice(c,run,events){
 if(run.practiceVersion===2)return run;
 const next={...run,practiceVersion:2,baseCount:run.queue.length,queue:[...run.queue]};
 for(const row of firstAttempts(rowsFor(events,run)).filter(e=>e.index<run.index&&needsRetry(e))){
  next.queue.push(questionById(c,row.qid,run.id+':retry:'+next.queue.length));
 }
 return next;
}

export function nextPracticeStep(c,run,events){
 const next=preparePractice(c,run,events);
 const row=rowsFor(events,next).find(e=>e.index===next.index);
 if(!row)return {run:next,complete:false};
 const queue=[...next.queue];
 if(needsRetry(row))queue.push(questionById(c,row.qid,next.id+':retry:'+queue.length));
 const updated={...next,queue,index:next.index+1,preview:false};
 delete updated.input;delete updated.hinted;delete updated.played;
 return {run:updated,complete:updated.index>=queue.length};
}

export function practiceProgress(run,events){
 const rows=rowsFor(events,run),last=new Map();
 for(const row of rows)last.set(row.qid,row);
 const resolved=[...last.values()].filter(row=>!needsRetry(row)).length;
 const total=run.baseCount||new Set(run.queue.map(q=>q.id)).size;
 return {resolved,total,percent:total?Math.min(100,resolved/total*100):0,retrying:run.index>=(run.baseCount||run.queue.length)};
}
