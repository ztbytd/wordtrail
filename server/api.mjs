import {sanitizeEvent} from '../shared/core.mjs';
const json=(data,status=200)=>Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
export async function api(request,env,c){
 const url=new URL(request.url);const userId=request.headers.get('oai-authenticated-user-id');
 if(url.pathname==='/api/session')return json({signedIn:!!userId,userId:userId||null,name:userId?'学习者':null,version:c.version,storage:env.DB?'cloud':'local'});
 if(!userId)return json({error:'请登录后同步学习记录。'},401);
 if(!env.DB)return json({error:'云端存储暂时不可用，本机记录已保留。'},503);
 if(request.method==='GET'&&url.pathname==='/api/state'){const rows=await env.DB.prepare('SELECT event_json FROM learning_events WHERE user_id = ? ORDER BY occurred_at,event_id LIMIT 20000').bind(userId).all();return json({events:rows.results.map(r=>JSON.parse(r.event_json))});}
 if(request.method!=='POST')return json({error:'接口不存在'},404);
 const origin=request.headers.get('origin');if(origin&&origin!==url.origin)return json({error:'请求来源无效'},403);
 let raw;try{const body=await request.text();if(body.length>300000)return json({error:'请求过大'},413);raw=JSON.parse(body);}catch{return json({error:'数据格式错误'},400);}
 if(url.pathname==='/api/sync'){
  if(!Array.isArray(raw.events)||raw.events.length>200)return json({error:'单次最多同步200条记录'},400);
  let events;try{events=raw.events.map(e=>sanitizeEvent(e,c));}catch(e){return json({error:e.message},400);}
  if(events.length)await env.DB.batch(events.map(e=>env.DB.prepare('INSERT OR IGNORE INTO learning_events (user_id,event_id,event_json,occurred_at,created_at) VALUES (?,?,?,?,?)').bind(userId,e.id,JSON.stringify(e),e.at,Date.now())));
  return json({accepted:events.map(e=>e.id),syncedAt:Date.now()});
 }
 if(url.pathname==='/api/feedback'){
  if(typeof raw.id!=='string'||!/^[a-zA-Z0-9_-]{6,90}$/.test(raw.id)||typeof raw.qid!=='string'||typeof raw.message!=='string'||!raw.message.trim()||raw.message.length>1000)return json({error:'请填写有效反馈（最多1000字）'},400);
  await env.DB.prepare('INSERT OR IGNORE INTO content_feedback (user_id,feedback_id,question_id,message,created_at) VALUES (?,?,?,?,?)').bind(userId,raw.id,raw.qid,raw.message.trim(),Date.now()).run();return json({ok:true});
 }
 return json({error:'接口不存在'},404);
}
