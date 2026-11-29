import {sanitizeEvent} from '../shared/core.mjs';
import {eventLocked} from '../shared/entitlements.mjs';
import {sanitizeDraftRecord,mergeDraftRecords,draftRecordKey} from '../shared/drafts.mjs';
import {currentSnapshot,refreshSnapshot} from './snapshots.mjs';
const json=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
const EVENT_PAGE_SIZE=1000;
const ACCOUNT_PATHS=new Set(['/api/state','/api/sync','/api/feedback']);
const EVENT_ID=/^[a-zA-Z0-9:_-]{1,130}$/;

function encodeCursor(row){return btoa(JSON.stringify({v:1,at:row.occurred_at,id:row.event_id})).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
function decodeCursor(value){
 if(!value||value.length>512||!/^[A-Za-z0-9_-]+$/.test(value))throw new Error('分页标识无效');
 const raw=JSON.parse(atob(value.replaceAll('-','+').replaceAll('_','/')));
 if(raw?.v!==1||!Number.isSafeInteger(raw.at)||raw.at<946684800000||typeof raw.id!=='string'||!EVENT_ID.test(raw.id))throw new Error('分页标识无效');
 return raw;
}
async function storedDrafts(env,userId){
 const rows=await env.DB.prepare('SELECT draft_json FROM learning_drafts WHERE user_id = ? ORDER BY book_id').bind(userId).all();
 return rows.results.map(row=>JSON.parse(row.draft_json));
}
export async function api(request,env,c){
 const url=new URL(request.url);const userId=request.headers.get('oai-authenticated-user-id');
 if(url.pathname==='/api/session')return json({signedIn:!!userId,userId:userId||null,name:userId?'学习者':null,version:c.version,storage:env.DB?'cloud':'local'});
 if(!ACCOUNT_PATHS.has(url.pathname))return json({error:'接口不存在'},404);
 if(!userId)return json({error:'登录状态已变化，请重新确认。',code:'SESSION_CHANGED'},401);
 const expectedUser=request.headers.get('x-wordtrail-user');
 if(!expectedUser)return json({error:'页面版本已更新，请重新打开。',code:'RELOAD_REQUIRED'},428);
 if(expectedUser!==userId)return json({error:'登录状态已变化，请重新确认。',code:'SESSION_CHANGED'},409);
 if(!env.DB)return json({error:'云端存储暂时不可用，本机记录已保留。'},503);
 if(request.method==='GET'&&url.pathname==='/api/state'){
  let cursor;try{const value=url.searchParams.get('cursor');if(value!==null)cursor=decodeCursor(value);}catch{return json({error:'分页标识无效',code:'BAD_CURSOR'},400);}
  // T13: a first page starts from the account snapshot (when it has one) and
  // continues with the events after its cursor, so a large account needs one
  // or two requests. The response format is unchanged.
  let base=null;if(!cursor)try{base=await currentSnapshot(env,userId);}catch{base=null;}
  if(base)cursor=base.cursor;
  const statement=cursor?
   env.DB.prepare('SELECT event_json,occurred_at,event_id FROM learning_events WHERE user_id = ? AND (occurred_at > ? OR (occurred_at = ? AND event_id > ?)) ORDER BY occurred_at,event_id LIMIT 1001').bind(userId,cursor.at,cursor.at,cursor.id):
   env.DB.prepare('SELECT event_json,occurred_at,event_id FROM learning_events WHERE user_id = ? ORDER BY occurred_at,event_id LIMIT 1001').bind(userId);
  const rows=(await statement.all()).results,page=rows.slice(0,EVENT_PAGE_SIZE);
  const events=page.map(row=>JSON.parse(row.event_json));
  return json({userId,events:base?base.events.concat(events):events,nextCursor:rows.length>EVENT_PAGE_SIZE?encodeCursor(page.at(-1)):null,drafts:await storedDrafts(env,userId)});
 }
 if(request.method!=='POST')return json({error:'接口不存在'},404);
 const origin=request.headers.get('origin');if(origin&&origin!==url.origin)return json({error:'请求来源无效'},403);
 let raw;try{const body=await request.text();if(new TextEncoder().encode(body).byteLength>2000000)return json({error:'请求过大'},413);raw=JSON.parse(body);if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('invalid body');}catch{return json({error:'数据格式错误'},400);}
 if(url.pathname==='/api/sync'){
  const incomingEvents=raw.events===undefined?[]:raw.events,incomingDrafts=raw.drafts===undefined?[]:raw.drafts;
  if(!Array.isArray(incomingEvents)||incomingEvents.length>200)return json({error:'单次最多同步200条记录'},400);
  if(!Array.isArray(incomingDrafts)||incomingDrafts.length>100)return json({error:'单次最多同步100项练习快照'},400);
  const now=Date.now();let events,drafts;
  try{events=incomingEvents.map(event=>sanitizeEvent(event,c,now));drafts=mergeDraftRecords(incomingDrafts.map(record=>sanitizeDraftRecord(record,c,now)));}catch(error){return json({error:error.message},400);}
  // T23: finished lessons and challenges in a locked unit of a premium book are
  // not stored. They are still acknowledged (`accepted`) so the client does not
  // retry them forever, and listed in `refused` so it can tell the user.
  let refused=new Set();
  if(typeof env.entitlements==='function'&&events.some(event=>event.type==='run_complete'&&(event.kind==='lesson'||event.kind==='challenge'))){
   const owned=await env.entitlements(userId);
   refused=new Set(events.filter(event=>eventLocked(c,event,owned,now)).map(event=>event.id));
  }
  const kept=events.filter(event=>!refused.has(event.id));
  const statements=kept.map(event=>env.DB.prepare('INSERT OR IGNORE INTO learning_events (user_id,event_id,event_json,occurred_at,created_at) VALUES (?,?,?,?,?)').bind(userId,event.id,JSON.stringify(event),event.at,now));
  for(const record of drafts)statements.push(env.DB.prepare('INSERT INTO learning_drafts (user_id,book_id,run_id,started_at,changed_at,status,sort_key,draft_json) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id,book_id) DO UPDATE SET run_id = excluded.run_id, started_at = excluded.started_at, changed_at = excluded.changed_at, status = excluded.status, sort_key = excluded.sort_key, draft_json = excluded.draft_json WHERE excluded.sort_key > learning_drafts.sort_key').bind(userId,record.bookId,record.runId,record.startedAt,record.changedAt,record.status,draftRecordKey(record),JSON.stringify(record)));
  if(statements.length)await env.DB.batch(statements);
  // The snapshot is a cache: a failure to refresh it never fails the sync.
  if(kept.length)try{await refreshSnapshot(env,userId);}catch{}
  return json({userId,accepted:events.map(event=>event.id),...refused.size&&{refused:[...refused]},drafts:await storedDrafts(env,userId),syncedAt:now});
 }
 if(url.pathname==='/api/feedback'){
  if(typeof raw.id!=='string'||!/^[a-zA-Z0-9_-]{6,90}$/.test(raw.id)||typeof raw.qid!=='string'||typeof raw.message!=='string'||!raw.message.trim()||raw.message.length>1000)return json({error:'请填写有效反馈（最多1000字）'},400);
  await env.DB.prepare('INSERT OR IGNORE INTO content_feedback (user_id,feedback_id,question_id,message,created_at) VALUES (?,?,?,?,?)').bind(userId,raw.id,raw.qid,raw.message.trim(),Date.now()).run();return json({userId,ok:true});
 }
 return json({error:'接口不存在'},404);
}
