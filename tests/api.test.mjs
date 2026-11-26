import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from '../scripts/validate-content.mjs';
import {makeQueue,lessonsFor} from '../shared/core.mjs';
import {draftRecordForRun,draftsFromRecords,mergeDraftRecords} from '../shared/drafts.mjs';

const c=catalog(),NOW=Date.now(),START=NOW-120000,lessonId=lessonsFor(c.books[0])[0].id;
function env(){
 const db=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(fs.readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 function stmt(sql,args=[]){return {bind(...a){return stmt(sql,a);},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return db.prepare(sql).run(...args);}};}
 return {db,DB:{prepare:sql=>stmt(sql),async batch(ss){db.exec('BEGIN');try{const result=[];for(const s of ss)result.push(await s.run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}}};
}
function req(path,body,user='alice',origin='https://wordtrail.test',expected=user){
 const headers={origin};if(user)headers['oai-authenticated-user-id']=user;if(expected!==null)headers['x-wordtrail-user']=expected;
 if(body)headers['content-type']='application/json';return new Request('https://wordtrail.test'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
}
const settings=(id,book='cet4',goal=10)=>({id,type:'settings',at:NOW-1000,book,goal,onboarded:true});
function run(overrides={}){const queue=makeQueue(c,{kind:'lesson',bookId:'cet4',lessonId,seed:'r_cross_device'});return {id:'r_cross_device',kind:'lesson',bookId:'cet4',lessonId,unitIndex:0,startedAt:START,queue,index:0,baseCount:queue.length,practiceVersion:2,preview:false,input:'',hinted:false,played:false,...overrides};}
const draft=(overrides={},at=START+1000)=>draftRecordForRun(run(overrides),'active',at);
async function state(e,user='alice'){return (await api(req('/api/state',null,user),e,c)).json();}

test('session can be read before an account scope is known',async()=>{
 const e=env(),signed=await(await api(req('/api/session',null,'alice','https://wordtrail.test',null),e,c)).json(),guest=await(await api(req('/api/session',null,null,'https://wordtrail.test',null),e,c)).json();
 assert.equal(signed.userId,'alice');assert.equal(signed.signedIn,true);assert.equal(guest.userId,null);assert.equal(guest.signedIn,false);e.db.close();
});
test('anonymous users cannot read or write cloud learning records',async()=>{
 const e=env();for(const [path,body] of [['/api/state',null],['/api/sync',{events:[]}]]){const response=await api(req(path,body,null,'https://wordtrail.test','alice'),e,c);assert.equal(response.status,401);assert.equal((await response.json()).code,'SESSION_CHANGED');}e.db.close();
});
test('verified sessions require the expected account header',async()=>{
 const e=env();for(const [path,body] of [['/api/state',null],['/api/sync',{events:[]}],['/api/feedback',{id:'feedback_scope',qid:'',message:'check'}]]){const response=await api(req(path,body,'alice','https://wordtrail.test',null),e,c);assert.equal(response.status,428);assert.equal((await response.json()).code,'RELOAD_REQUIRED');}e.db.close();
});
test('account changes reject reads and writes before records are mixed',async()=>{
 const e=env();await api(req('/api/sync',{events:[settings('alice_only')]}),e,c);
 for(const [path,body] of [['/api/state',null],['/api/sync',{events:[settings('old_tab_event')],drafts:[draft()]}],['/api/feedback',{id:'feedback_scope',qid:'',message:'check'}]]){const response=await api(req(path,body,'bob','https://wordtrail.test','alice'),e,c);assert.equal(response.status,409);assert.equal((await response.json()).code,'SESSION_CHANGED');}
 const bob=await state(e,'bob');assert.equal(bob.userId,'bob');assert.deepEqual(bob.events,[]);assert.deepEqual(bob.drafts,[]);assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM content_feedback').get().n,0);assert.equal((await state(e)).events.length,1);e.db.close();
});
test('events are persisted, deduplicated, and isolated by signed-in user',async()=>{
 const e=env(),event=settings('settings_test');for(let i=0;i<2;i++){const response=await api(req('/api/sync',{events:[event]}),e,c);assert.equal(response.status,200);assert.equal((await response.json()).userId,'alice');}
 const alice=await state(e),bob=await state(e,'bob');assert.equal(alice.events.length,1);assert.equal(bob.events.length,0);assert.equal(alice.nextCursor,null);e.db.close();
});
test('client user IDs never choose another account for storage',async()=>{
 const e=env();await api(req('/api/sync',{user_id:'bob',events:[settings('settings_scope','cet6',15)]},'alice'),e,c);assert.equal((await state(e,'bob')).events.length,0);assert.equal((await state(e)).events.length,1);e.db.close();
});
test('cross-origin mutation is rejected',async()=>{const e=env();assert.equal((await api(req('/api/sync',{events:[]},'alice','https://other.test'),e,c)).status,403);e.db.close();});
test('an invalid event prevents a partially applied batch',async()=>{
 const e=env(),event=settings('settings_valid'),response=await api(req('/api/sync',{events:[event,{...event,id:'bad',type:'unknown'}],drafts:[draft()]}),e,c);assert.equal(response.status,400);assert.deepEqual((await state(e)).events,[]);assert.deepEqual((await state(e)).drafts,[]);e.db.close();
});
test('content feedback is scoped and saved once with the same ID',async()=>{
 const e=env();for(let i=0;i<2;i++){const response=await api(req('/api/feedback',{id:'feedback_test',qid:'maintain|context|1',message:'检查这条例句'}),e,c);assert.equal(response.status,200);assert.equal((await response.json()).userId,'alice');}assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM content_feedback').get().n,1);e.db.close();
});
test('another device resumes spelling input and the exact correction question order',async()=>{
 const e=env(),queue=run().queue;queue.push({...queue[0],answer:'forged',options:['forged']});const record=draft({queue,index:3,input:'par',hinted:true}),wire={...record,run:{...record.run,queue:record.run.queue.map(q=>q.id)}};
 assert.equal((await api(req('/api/sync',{events:[settings('settings_cross')],drafts:[wire]}),e,c)).status,200);
 const remote=await state(e),restored=draftsFromRecords(remote.drafts,remote.events).cet4;assert.equal(remote.userId,'alice');assert.equal(restored.input,'par');assert.equal(restored.index,3);assert.equal(restored.hinted,true);assert.equal(restored.queue.length,11);assert.equal(restored.queue[10].id,queue[0].id);assert.equal(restored.queue[10].answer,queue[0].word);assert(!restored.queue[10].options.includes('forged'));assert.deepEqual((await state(e,'bob')).drafts,[]);e.db.close();
});
test('conditional draft writes do not roll progress back or revive closed runs',async()=>{
 const e=env();await api(req('/api/sync',{drafts:[draft({index:6},START+2000)]}),e,c);let response=await(await api(req('/api/sync',{drafts:[draft({index:2},START+9000)]}),e,c)).json();assert.equal(response.drafts[0].run.index,6);
 const closed=draftRecordForRun(run(),'completed',START+1000);await api(req('/api/sync',{drafts:[closed]}),e,c);response=await(await api(req('/api/sync',{drafts:[draft({index:8},START+20000)]}),e,c)).json();assert.equal(response.drafts[0].status,'completed');assert.equal(response.drafts[0].run,null);
 await api(req('/api/sync',{drafts:[draft({id:'r_later',startedAt:START+30000},START+31000)]}),e,c);response=await(await api(req('/api/sync',{drafts:[closed]}),e,c)).json();assert.equal(response.drafts[0].runId,'r_later');assert.equal(response.drafts[0].status,'active');e.db.close();
});
test('equal-time draft conflicts converge in the same order as the shared merger',async()=>{
 const e=env(),a=draft({input:'alpha'}),b=draft({input:'beta'});await api(req('/api/sync',{drafts:[b]}),e,c);await api(req('/api/sync',{drafts:[a]}),e,c);assert.equal((await state(e)).drafts[0].run.input,mergeDraftRecords([a,b])[0].run.input);e.db.close();
});
test('a malformed snapshot rejects the event batch and all snapshot updates',async()=>{
 const e=env(),bad=draft();bad.run.input='a'.repeat(151);assert.equal((await api(req('/api/sync',{events:[settings('must_not_write')],drafts:[draft(),bad]}),e,c)).status,400);assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM learning_events').get().n,0);assert.equal(e.db.prepare('SELECT COUNT(*) AS n FROM learning_drafts').get().n,0);e.db.close();
});
test('provided sync collections must be arrays, while omitted events allow snapshot-only saves',async()=>{
 const e=env();for(const body of [{events:null},{drafts:null},{events:{}},{drafts:{}}])assert.equal((await api(req('/api/sync',body),e,c)).status,400);
 assert.equal((await api(req('/api/sync',{drafts:[draft()]}),e,c)).status,200);assert.equal((await state(e)).drafts.length,1);e.db.close();
});
test('state pagination returns every event beyond one thousand, including timestamp ties',async()=>{
 const e=env(),insert=e.db.prepare('INSERT INTO learning_events (user_id,event_id,event_json,occurred_at,created_at) VALUES (?,?,?,?,?)');e.db.exec('BEGIN');for(let index=0;index<2205;index++){const event=settings('page_'+String(index).padStart(4,'0'));event.at=NOW-10000+Math.floor(index/1100);insert.run('alice',event.id,JSON.stringify(event),event.at,NOW);}e.db.exec('COMMIT');await api(req('/api/sync',{drafts:[draft()]}),e,c);
 // T13: a cold start returns the account snapshot (plus later events) in one response.
 const expected=Array.from({length:2205},(_,index)=>'page_'+String(index).padStart(4,'0'));
 const cold=await(await api(req('/api/state'),e,c)).json();assert.equal(cold.nextCursor,null);assert.equal(cold.drafts.length,1);assert.deepEqual(cold.events.map(event=>event.id),expected);
 // An explicit cursor bypasses the snapshot and still pages through every event, including timestamp ties.
 let cursor=btoa(JSON.stringify({v:1,at:946684800000,id:'a'})).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');const ids=[],sizes=[];do{const page=await(await api(req('/api/state'+(cursor?'?cursor='+encodeURIComponent(cursor):'')),e,c)).json();assert.equal(page.userId,'alice');assert.equal(page.drafts.length,1);sizes.push(page.events.length);ids.push(...page.events.map(event=>event.id));cursor=page.nextCursor;}while(cursor);
 assert.deepEqual(sizes,[1000,1000,205]);assert.equal(ids.length,2205);assert.equal(new Set(ids).size,2205);assert.equal(ids[0],'page_0000');assert.equal(ids.at(-1),'page_2204');e.db.close();
});
test('malformed pagination cursors return a clear client error',async()=>{
 const e=env();for(const cursor of ['not_a_valid_cursor','../../',btoa(JSON.stringify({v:1,at:NOW,id:'invalid/id'}))]){const response=await api(req('/api/state?cursor='+encodeURIComponent(cursor)),e,c);assert.equal(response.status,400);assert.equal((await response.json()).code,'BAD_CURSOR');}e.db.close();
});
