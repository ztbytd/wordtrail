import {lessonsFor,questionById,choiceAnswer} from './core.mjs';

const MIN_TIME=946684800000;
const RUN_ID=/^[a-zA-Z0-9:_-]{1,90}$/;
const QUESTION_ID=/^[^\s|]+\|(meaning|context|spelling|listening)\|(0|[1-9]\d{0,2})$/;
const KINDS=new Set(['lesson','review','placement','challenge']);
const STATUS_RANK={active:0,stopped:1,completed:2};
export const MAX_DRAFT_QUESTIONS=1000;

const isObject=value=>value&&typeof value==='object'&&!Array.isArray(value);
const questionId=value=>typeof value==='string'?value:value?.id;
const cloneRun=run=>({...run,...Array.isArray(run.sourceQueue)&&{sourceQueue:[...run.sourceQueue]},queue:run.queue.map(q=>typeof q==='string'?q:{...q,options:Array.isArray(q.options)?[...q.options]:q.options})});

function timestamp(value,now){
 const at=Number(value);
 if(!Number.isSafeInteger(at)||at<MIN_TIME||at>now+300000)throw new Error('练习快照时间无效');
 return at;
}

export function sanitizeDraftRecord(record,catalog,now=Date.now()){
 if(!isObject(record))throw new Error('练习快照格式无效');
 const book=catalog.books.find(item=>item.id===record.bookId);
 if(!book)throw new Error('练习快照词书不存在');
 if(typeof record.runId!=='string'||!RUN_ID.test(record.runId))throw new Error('练习快照标识无效');
 if(!Object.hasOwn(STATUS_RANK,record.status))throw new Error('练习快照状态无效');
 const startedAt=timestamp(record.startedAt,now),changedAt=timestamp(record.changedAt,now);
 if(changedAt<startedAt)throw new Error('练习快照更新时间无效');
 const result={bookId:book.id,runId:record.runId,startedAt,changedAt,status:record.status,run:null};
 if(record.status!=='active'){
  if(record.run!==null&&record.run!==undefined)throw new Error('已结束快照不能保留练习内容');
  return result;
 }
 const raw=record.run;
 if(!isObject(raw)||raw.id!==record.runId||raw.bookId!==book.id||!KINDS.has(raw.kind))throw new Error('练习快照课程信息无效');
 if(raw.startedAt!==undefined&&Number(raw.startedAt)!==startedAt)throw new Error('练习快照起始时间不一致');
 if(raw.practiceVersion!==2)throw new Error('练习快照版本无效');
 let unitIndex=raw.unitIndex??0,lessonId=null,allowed;
 if(!Number.isInteger(unitIndex)||unitIndex<0||unitIndex>=book.units.length)throw new Error('练习快照单元无效');
 if(raw.kind==='lesson'){
  const lesson=lessonsFor(book).find(item=>item.id===raw.lessonId);
  if(!lesson||lesson.unitIndex!==unitIndex)throw new Error('练习快照课程不存在');
  lessonId=lesson.id;allowed=new Set(lesson.words);
 }else if(raw.kind==='challenge'){
  if(unitIndex<1)throw new Error('练习快照挑战单元无效');
  allowed=new Set(book.units[unitIndex-1].words);
 }else if(raw.kind==='placement')allowed=new Set(book.units.flatMap(unit=>unit.words));
 else allowed=new Set(Object.keys(catalog.words));
 if(!Array.isArray(raw.queue)||!raw.queue.length||raw.queue.length>MAX_DRAFT_QUESTIONS)throw new Error('练习快照题目数量无效');
 if(raw.sourceQueue!==undefined&&(!Array.isArray(raw.sourceQueue)||raw.sourceQueue.length!==raw.queue.length))throw new Error('练习快照原始题目无效');
 const sourceQueue=raw.sourceQueue??raw.queue.map(questionId);
 const queue=raw.queue.map((item,index)=>{
  const id=questionId(item),sourceId=sourceQueue[index];
  if(typeof id!=='string'||!QUESTION_ID.test(id)||typeof sourceId!=='string'||!QUESTION_ID.test(sourceId))throw new Error('练习快照题目无效');
  const question=questionById(catalog,id,record.runId+':draft:'+index),source=questionById(catalog,sourceId);
  if(!question||!source||question.id!==source.id||!allowed.has(question.wordId))throw new Error('练习快照题目无效');
  return question;
 });
 if(!Number.isInteger(raw.index)||raw.index<0||raw.index>=queue.length)throw new Error('练习快照进度无效');
 if(!Number.isInteger(raw.baseCount)||raw.baseCount<1||raw.baseCount>Math.min(queue.length,64))throw new Error('练习快照初始题数无效');
 // Aliases can merge old senses or context variants. Keep their original
 // positions for attempt indexes, and retain validated source IDs so a second
 // sanitize still distinguishes those originals from a forged duplicate.
 const originalSources=new Set(sourceQueue.slice(0,raw.baseCount)),originalIds=new Set(queue.slice(0,raw.baseCount).map(q=>q.id));
 if(originalSources.size!==raw.baseCount||queue.slice(raw.baseCount).some(q=>!originalIds.has(q.id)))throw new Error('练习快照纠错队列无效');
 if(raw.input!==undefined&&(typeof raw.input!=='string'||raw.input.length>150))throw new Error('练习快照输入过长');
 const selected=choiceAnswer(catalog,queue[raw.index],raw.input??'',raw.inputSenseId);
 if(raw.nearMiss!==undefined&&(typeof raw.nearMiss!=='string'||raw.nearMiss.length>150||raw.nearMiss&&queue[raw.index].skill!=='spelling'))throw new Error('练习快照近似拼写无效');
 for(const key of ['preview','hinted','played'])if(raw[key]!==undefined&&typeof raw[key]!=='boolean')throw new Error('练习快照作答状态无效');
 if(raw.preview&&(raw.kind!=='lesson'||raw.index!==0))throw new Error('练习快照预习状态无效');
 result.run={id:record.runId,kind:raw.kind,lessonId,unitIndex,bookId:book.id,queue,index:raw.index,baseCount:raw.baseCount,practiceVersion:2,startedAt,preview:!!raw.preview,input:selected.answer,...selected.answerSenseId&&{inputSenseId:selected.answerSenseId},hinted:!!raw.hinted,played:!!raw.played,...raw.nearMiss&&{nearMiss:raw.nearMiss},...sourceQueue.some((id,index)=>id!==queue[index].id)&&{sourceQueue:[...sourceQueue]}};
 return result;
}

export function draftRecordForRun(run,status='active',changedAt=Date.now()){
 if(!isObject(run)||!RUN_ID.test(String(run.id||''))||!Object.hasOwn(STATUS_RANK,status))throw new Error('练习快照标识或状态无效');
 const at=Number(changedAt),startedAt=Number.isSafeInteger(run.startedAt)&&run.startedAt>=MIN_TIME?run.startedAt:at;
 const record={bookId:run.bookId,runId:run.id,startedAt,changedAt:Math.max(at,startedAt),status,run:null};
 if(status==='active'){
  if(!Array.isArray(run.queue))throw new Error('练习快照缺少题目');
  record.run=cloneRun({...run,startedAt,practiceVersion:2,baseCount:run.baseCount||new Set(run.queue.map(questionId)).size});
 }
 return record;
}

// ASCII-only keys have the same order in JavaScript and SQLite BINARY collation.
// A terminator below every legal run-ID character preserves prefix ordering.
export function draftRecordKey(record){
 const run=record.run;
 const payload=run?[run.kind,run.lessonId??'',run.unitIndex??0,run.baseCount??0,!!run.preview,run.input??'',!!run.hinted,!!run.played,run.queue.map(questionId),run.nearMiss??'',run.sourceQueue??[],run.inputSenseId??'']:[];
 const tie=JSON.stringify(payload).replace(/[\u007f-\uffff]/g,char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'));
 return record.bookId+'!'+String(record.startedAt).padStart(16,'0')+'!'+record.runId+'!'+STATUS_RANK[record.status]+'!'+String(run?.index??0).padStart(6,'0')+'!'+String(record.changedAt).padStart(16,'0')+'!'+tie;
}

export function mergeDraftRecords(...arrays){
 const byBook=new Map();
 for(const records of arrays)for(const record of records||[]){
  if(!record?.bookId)continue;
  const current=byBook.get(record.bookId);
  if(!current||draftRecordKey(record)>draftRecordKey(current))byBook.set(record.bookId,record);
 }
 return [...byBook.values()].sort((a,b)=>a.bookId===b.bookId?0:a.bookId>b.bookId?1:-1);
}

export function draftsFromRecords(records,events=[]){
 const completed=new Set(events.filter(event=>event.type==='run_complete').map(event=>event.runId)),drafts={};
 for(const record of mergeDraftRecords(records))if(record.status==='active'&&record.run&&!completed.has(record.runId))drafts[record.bookId]=cloneRun(record.run);
 return drafts;
}
