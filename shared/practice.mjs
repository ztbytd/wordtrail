import {questionById,firstAttempts} from './core.mjs';

const needsRetry=row=>!row.skipped&&(!row.correct||row.hinted);
const rowsFor=(events,run)=>events.filter(e=>e.type==='attempt'&&e.runId===run.id).sort((a,b)=>a.index-b.index);

// Older in-progress lessons gain the same correction phase without losing answers.
export function preparePractice(c,run,events){
 if(run.practiceVersion===2)return run;
 const next={...run,practiceVersion:2,baseCount:run.queue.length,queue:[...run.queue],...run.sourceQueue&&{sourceQueue:[...run.sourceQueue]}};
 for(const row of firstAttempts(rowsFor(events,run)).filter(e=>e.index<run.index&&needsRetry(e))){
  const retry=questionById(c,row.qid,run.id+':retry:'+next.queue.length);next.queue.push(retry);next.sourceQueue?.push(retry.id);
 }
 return next;
}

export function nextPracticeStep(c,run,events){
 const next=preparePractice(c,run,events);
 const row=rowsFor(events,next).find(e=>e.index===next.index);
 if(!row)return {run:next,complete:false};
 const queue=[...next.queue];
 const sourceQueue=next.sourceQueue?[...next.sourceQueue]:null;
 if(needsRetry(row)){const retry=questionById(c,row.qid,next.id+':retry:'+queue.length);queue.push(retry);sourceQueue?.push(retry.id);}
 const updated={...next,queue,...sourceQueue&&{sourceQueue},index:next.index+1,preview:false};
 delete updated.input;delete updated.inputSenseId;delete updated.hinted;delete updated.played;delete updated.nearMiss;
 return {run:updated,complete:updated.index>=queue.length};
}

export function practiceProgress(run,events){
 const rows=rowsFor(events,run),last=new Map();
 for(const row of rows)last.set(row.qid,row);
 const resolved=[...last.values()].filter(row=>!needsRetry(row)).length;
 const total=new Set(run.queue.slice(0,run.baseCount||run.queue.length).map(q=>q.id)).size;
 return {resolved,total,percent:total?Math.min(100,resolved/total*100):0,retrying:run.index>=(run.baseCount||run.queue.length)};
}
