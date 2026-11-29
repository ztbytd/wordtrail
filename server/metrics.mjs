// T22: daily learning metrics. summarizeDay() is pure (events in, numbers out);
// computeDay()/storeDay() read and write PostgreSQL; createMetricsApi() serves
// the admin-only data page. Days are China calendar days (UTC+8, no DST).
//
// Nothing stored here identifies a user: only counts, and per-question totals.
import {dayKey} from '../shared/core.mjs';
import {transaction} from './postgres.mjs';

const DAY=86400000,MAX_PICKS=20,MIN_QUESTION_ATTEMPTS=5,OPTION_SKILLS=new Set(['meaning','context']);
export const dayStart=day=>Date.parse(day+'T00:00:00+08:00');
export const shiftDay=(day,count)=>dayKey(dayStart(day)+count*DAY);
const isListening=qid=>String(qid||'').split('|')[1]==='listening';
export const METRIC_COLUMNS=['dau','new_users','activated_users','lessons','study_minutes','attempts','listening_attempts','listening_skipped','review_started','review_completed','d1_cohort','d1_retained','d7_cohort','d7_retained','d30_cohort','d30_retained','computed_at'];

// Definitions
//  active user      has at least one real answer that day (not skipped; a listening
//                   question counts only when its audio was played)
//  activated        registered that day and was active that same day
//  D1/D7/D30        of the users registered 1/7/30 days before `day`, how many are active on `day`
//  listening skips  skipped listening questions / all listening questions shown
//  review completion  review runs finished / review runs started. A start is seen
//                   through its completion, or through an unfinished saved run
//                   that day; a review abandoned and replaced is not counted.
//  first-try        the first answer to a question within one run (retries after a
//                   miss come later in the same run and are not first answers)
export function summarizeDay({day,events=[],newUsers=[],cohorts={},reviewDrafts=[],computedAt=Date.now()}){
 const active=new Set(),started=new Set(),done=new Set(),firsts=new Map(),questions=new Map();
 let lessons=0,milliseconds=0,attempts=0,listening=0,listeningSkipped=0;
 for(const {userId,event:e} of events){
  if(!e||typeof e!=='object')continue;
  if(e.type==='run_complete'){
   if(e.kind==='lesson')lessons++;
   else if(e.kind==='review'){const key=userId+'|'+e.runId;started.add(key);done.add(key);}
   continue;
  }
  if(e.type!=='attempt')continue;
  const qid=String(e.qid||''),heard=isListening(qid);
  if(heard){listening++;if(e.skipped)listeningSkipped++;}
  if(e.skipped||(heard&&!e.played))continue;
  const duration=Math.max(0,Math.min(Number(e.durationMs)||0,90000));
  active.add(userId);attempts++;milliseconds+=duration;
  const q=questions.get(qid)||{qid,attempts:0,firstAttempts:0,firstCorrect:0,totalMs:0,picks:Object.create(null)};
  q.attempts++;q.totalMs+=duration;questions.set(qid,q);
  const key=userId+'|'+e.runId+'|'+qid,previous=firsts.get(key);
  if(!previous||e.index<previous.index)firsts.set(key,{index:e.index,correct:e.correct===true,answer:e.answer,qid});
 }
 for(const first of firsts.values()){
  const q=questions.get(first.qid);q.firstAttempts++;
  if(first.correct)q.firstCorrect++;
  else if(OPTION_SKILLS.has(first.qid.split('|')[1])&&typeof first.answer==='string'&&first.answer){
   const pick=first.answer.slice(0,60);
   if(Object.hasOwn(q.picks,pick)||Object.keys(q.picks).length<MAX_PICKS)q.picks[pick]=(q.picks[pick]||0)+1;
  }
 }
 for(const draft of reviewDrafts)started.add(draft.userId+'|'+draft.runId);
 const retained=ids=>ids.filter(id=>active.has(id)).length,d1=cohorts.d1||[],d7=cohorts.d7||[],d30=cohorts.d30||[];
 return {
  metrics:{day,dau:active.size,new_users:newUsers.length,activated_users:newUsers.filter(id=>active.has(id)).length,lessons,study_minutes:milliseconds/60000,attempts,listening_attempts:listening,listening_skipped:listeningSkipped,review_started:started.size,review_completed:done.size,
   d1_cohort:d1.length,d1_retained:retained(d1),d7_cohort:d7.length,d7_retained:retained(d7),d30_cohort:d30.length,d30_retained:retained(d30),computed_at:computedAt},
  questions:[...questions.values()].map(q=>({...q,picks:{...q.picks}}))
 };
}

export async function computeDay(pool,day,now=Date.now()){
 const from=dayStart(day),to=from+DAY;
 const rows=(await pool.query('SELECT user_id,event_json FROM learning_events WHERE occurred_at>=$1 AND occurred_at<$2',[from,to])).rows;
 const events=[];for(const row of rows){try{events.push({userId:row.user_id,event:JSON.parse(row.event_json)});}catch{}}
 const created=async offset=>{const start=dayStart(shiftDay(day,-offset));return (await pool.query('SELECT id FROM wordtrail_users WHERE created_at>=$1 AND created_at<$2',[start,start+DAY])).rows.map(row=>row.id);};
 const [newUsers,d1,d7,d30]=await Promise.all([created(0),created(1),created(7),created(30)]);
 const reviewDrafts=[];
 for(const row of (await pool.query("SELECT user_id,run_id,draft_json FROM learning_drafts WHERE started_at>=$1 AND started_at<$2 AND status<>'completed'",[from,to])).rows){
  try{const draft=JSON.parse(row.draft_json);if((draft?.run?.kind??draft?.kind)==='review')reviewDrafts.push({userId:row.user_id,runId:row.run_id});}catch{}
 }
 return summarizeDay({day,events,newUsers,cohorts:{d1,d7,d30},reviewDrafts,computedAt:now});
}

// Recomputing a day replaces it, so a re-run or an overlap never double counts.
export async function storeDay(pool,{metrics,questions}){
 const names=METRIC_COLUMNS.join(','),slots=METRIC_COLUMNS.map((_,index)=>'$'+(index+2)).join(','),updates=METRIC_COLUMNS.map(name=>name+'=EXCLUDED.'+name).join(',');
 await transaction(pool,async client=>{
  await client.query('INSERT INTO daily_metrics (day,'+names+') VALUES ($1,'+slots+') ON CONFLICT (day) DO UPDATE SET '+updates,[metrics.day,...METRIC_COLUMNS.map(name=>metrics[name])]);
  await client.query('DELETE FROM question_daily WHERE day=$1',[metrics.day]);
  for(const q of questions)await client.query('INSERT INTO question_daily (day,qid,attempts,first_attempts,first_correct,total_ms,picks_json) VALUES ($1,$2,$3,$4,$5,$6,$7)',[metrics.day,q.qid,q.attempts,q.firstAttempts,q.firstCorrect,Math.round(q.totalMs),JSON.stringify(q.picks)]);
 });
}

export async function refreshMetrics(pool,days,now=Date.now()){
 for(const day of days)await storeDay(pool,await computeDay(pool,day,now));
 return days.length;
}

const ratio=(a,b)=>Number(b)>0?Number(a)/Number(b):null;
export function withRates(row){
 const n=name=>Number(row[name])||0;
 return {day:row.day,dau:n('dau'),newUsers:n('new_users'),activatedUsers:n('activated_users'),lessons:n('lessons'),studyMinutes:n('study_minutes'),attempts:n('attempts'),
  activationRate:ratio(n('activated_users'),n('new_users')),d1:ratio(n('d1_retained'),n('d1_cohort')),d7:ratio(n('d7_retained'),n('d7_cohort')),d30:ratio(n('d30_retained'),n('d30_cohort')),
  listeningSkipRate:ratio(n('listening_skipped'),n('listening_attempts')),reviewCompletionRate:ratio(n('review_completed'),n('review_started'))};
}

export function createMetricsApi({pool,response,now=Date.now}){
 async function route(method,user,url){
  if(method!=='GET')return response({error:'请求方法无效'},405,{allow:'GET'});
  if(!user)return response({error:'请先登录'},401);
  if(user.role!=='admin')return response({error:'无权访问'},403);
  const asked=Number(url.searchParams.get('days')),days=Number.isInteger(asked)&&asked>=1&&asked<=365?asked:30;
  const from=shiftDay(dayKey(now()),-(days-1));
  const daily=(await pool.query('SELECT * FROM daily_metrics WHERE day>=$1 ORDER BY day DESC',[from])).rows.map(withRates);
  const worst=(await pool.query('SELECT qid,SUM(attempts) AS attempts,SUM(first_attempts) AS first_attempts,SUM(first_correct) AS first_correct,SUM(total_ms) AS total_ms FROM question_daily WHERE day>=$1 GROUP BY qid HAVING SUM(first_attempts)>=$2 ORDER BY SUM(first_correct)::float/SUM(first_attempts),qid LIMIT 40',[from,MIN_QUESTION_ATTEMPTS])).rows;
  const picks=new Map();
  if(worst.length)for(const row of (await pool.query('SELECT qid,picks_json FROM question_daily WHERE day>=$1 AND qid=ANY($2)',[from,worst.map(item=>item.qid)])).rows){
   const total=picks.get(row.qid)||{};try{for(const [option,count] of Object.entries(JSON.parse(row.picks_json)))total[option]=(total[option]||0)+Number(count);}catch{}picks.set(row.qid,total);
  }
  const questions=worst.map(row=>{
   const firstAttempts=Number(row.first_attempts),chosen=picks.get(row.qid)||{};
   return {qid:row.qid,attempts:Number(row.attempts),firstAttempts,firstCorrectRate:ratio(row.first_correct,firstAttempts),averageSeconds:Number(row.attempts)?Number(row.total_ms)/Number(row.attempts)/1000:0,
    wrongOptions:Object.entries(chosen).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([option,count])=>({option,share:ratio(count,firstAttempts)}))};
  });
  return response({days:daily,questions,minQuestionAttempts:MIN_QUESTION_ATTEMPTS,rangeDays:days});
 }
 return {route};
}
