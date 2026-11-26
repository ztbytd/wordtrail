// T13 server snapshots: one row per account with its events, in the order
// /api/state returns them, up to a cursor. A cold start reads the snapshot plus
// the events after its cursor instead of paging through every event.
// The snapshot is only a cache of learning_events. It is used only when its
// format, checksum, last event and the number of stored events up to its cursor
// all match; otherwise it is rebuilt from the events. Records synced later with
// an older timestamp, or inserted while a snapshot was written, change that
// count and so trigger a rebuild.
export const SNAPSHOT_FORMAT=1,SNAPSHOT_REFRESH=500;
const THROUGH='(occurred_at < ? OR (occurred_at = ? AND event_id <= ?))',AFTER='(occurred_at > ? OR (occurred_at = ? AND event_id > ?))';

async function sha256(text){
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 return [...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function count(env,where,...args){
 const row=(await env.DB.prepare('SELECT COUNT(*) AS n FROM learning_events WHERE user_id = ?'+(where?' AND '+where:'')).bind(...args).all()).results[0];
 return Number(row?.n??0);
}
async function meta(env,userId){
 const row=(await env.DB.prepare('SELECT snapshot_format,event_count,cursor_at,cursor_id,checksum FROM learning_snapshots WHERE user_id = ?').bind(userId).all()).results[0];
 if(!row)return null;
 const at=Number(row.cursor_at),n=Number(row.event_count);
 if(Number(row.snapshot_format)!==SNAPSHOT_FORMAT||!Number.isSafeInteger(n)||n<1||!Number.isSafeInteger(at)||typeof row.cursor_id!=='string'||typeof row.checksum!=='string')return {stale:true};
 if(await count(env,THROUGH,userId,at,at,row.cursor_id)!==n)return {stale:true};
 return {count:n,cursor:{at,id:row.cursor_id},checksum:row.checksum};
}
async function load(env,userId){
 const m=await meta(env,userId);if(!m||m.stale)return m;
 const row=(await env.DB.prepare('SELECT events_json FROM learning_snapshots WHERE user_id = ?').bind(userId).all()).results[0];
 try{
  if(typeof row?.events_json!=='string'||await sha256(row.events_json)!==m.checksum)return {stale:true};
  const events=JSON.parse(row.events_json),last=Array.isArray(events)?events.at(-1):null;
  if(!Array.isArray(events)||events.length!==m.count||last?.id!==m.cursor.id||last?.at!==m.cursor.at)return {stale:true};
  return {...m,events,json:row.events_json};
 }catch{return {stale:true};}
}
// Extends a verified snapshot with the events after its cursor, or rebuilds it
// from every event of the account.
async function build(env,userId,base=null){
 const statement=base?
  env.DB.prepare('SELECT event_json,occurred_at,event_id FROM learning_events WHERE user_id = ? AND '+AFTER+' ORDER BY occurred_at,event_id').bind(userId,base.cursor.at,base.cursor.at,base.cursor.id):
  env.DB.prepare('SELECT event_json,occurred_at,event_id FROM learning_events WHERE user_id = ? ORDER BY occurred_at,event_id').bind(userId);
 const rows=(await statement.all()).results;
 if(!base&&!rows.length){await env.DB.prepare('DELETE FROM learning_snapshots WHERE user_id = ?').bind(userId).run();return null;}
 const added=rows.map(row=>row.event_json).join(',');
 const json=!rows.length?base.json:base?base.json.slice(0,-1)+','+added+']':'['+added+']';
 const last=rows.at(-1),cursor=last?{at:Number(last.occurred_at),id:last.event_id}:base.cursor,n=(base?base.count:0)+rows.length;
 await env.DB.prepare('INSERT INTO learning_snapshots (user_id,snapshot_format,event_count,cursor_at,cursor_id,checksum,events_json,updated_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET snapshot_format = excluded.snapshot_format, event_count = excluded.event_count, cursor_at = excluded.cursor_at, cursor_id = excluded.cursor_id, checksum = excluded.checksum, events_json = excluded.events_json, updated_at = excluded.updated_at')
  .bind(userId,SNAPSHOT_FORMAT,n,cursor.at,cursor.id,await sha256(json),json,Date.now()).run();
 return {count:n,cursor,json,events:base?base.events.concat(rows.map(row=>JSON.parse(row.event_json))):JSON.parse(json)};
}
// After a sync: extend the snapshot once 500 events follow it, create one when
// an account without a snapshot reaches 500 events, rebuild an unusable one.
export async function refreshSnapshot(env,userId){
 const m=await meta(env,userId);
 if(m&&!m.stale){
  if(await count(env,AFTER,userId,m.cursor.at,m.cursor.at,m.cursor.id)<SNAPSHOT_REFRESH)return null;
  const full=await load(env,userId);return build(env,userId,full&&!full.stale?full:null);
 }
 if(m?.stale||await count(env,'',userId)>=SNAPSHOT_REFRESH)return build(env,userId);
 return null;
}
// For a cold start: the verified snapshot, rebuilt first when it is unusable or
// missing for an account with at least 500 events; null for small accounts.
export async function currentSnapshot(env,userId){
 const snapshot=await load(env,userId);
 if(snapshot&&!snapshot.stale)return snapshot;
 if(snapshot?.stale||await count(env,'',userId)>=SNAPSHOT_REFRESH)return build(env,userId);
 return null;
}
