import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from '../scripts/validate-content.mjs';
import {SNAPSHOT_REFRESH} from '../server/snapshots.mjs';

// T13 server snapshots, on the same SQLite schema the local server and D1 use.
// Every check compares /api/state with the stored events in their canonical
// order, so a snapshot can only ever be a faster way to return the same list.
const c=catalog(),NOW=Date.now(),origin='https://wordtrail.test';
function env(){
 const db=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(fs.readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 function stmt(sql,args=[]){return {bind(...a){return stmt(sql,a);},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return db.prepare(sql).run(...args);}};}
 return {db,DB:{prepare:sql=>stmt(sql),async batch(ss){db.exec('BEGIN');try{const result=[];for(const s of ss)result.push(await s.run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}}};
}
function req(path,body,user='alice'){
 const headers={origin,'oai-authenticated-user-id':user,'x-wordtrail-user':user};if(body)headers['content-type']='application/json';
 return new Request(origin+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
}
const sha256=text=>createHash('sha256').update(text).digest('hex');
const settings=(id,at)=>({id,type:'settings',at,book:'cet4',goal:10,onboarded:true});
// Three events share each timestamp, so cursors are exercised on ties.
const events=(start,n,prefix='e_')=>Array.from({length:n},(_,i)=>settings(prefix+String(start+i).padStart(5,'0'),NOW-200000+Math.floor((start+i)/3)));
async function sync(e,list,user='alice'){for(let i=0;i<list.length;i+=200){const response=await api(req('/api/sync',{events:list.slice(i,i+200)},user),e,c);assert.equal(response.status,200);}}
function insert(e,list,user='alice'){
 const statement=e.db.prepare('INSERT INTO learning_events (user_id,event_id,event_json,occurred_at,created_at) VALUES (?,?,?,?,?)');
 e.db.exec('BEGIN');for(const event of list)statement.run(user,event.id,JSON.stringify(event),event.at,NOW);e.db.exec('COMMIT');
}
const stored=(e,user='alice')=>e.db.prepare('SELECT event_id FROM learning_events WHERE user_id = ? ORDER BY occurred_at,event_id').all(user).map(row=>row.event_id);
const snapshot=(e,user='alice')=>e.db.prepare('SELECT * FROM learning_snapshots WHERE user_id = ?').get(user);
// The client's cold start: follow nextCursor from the first page (or from an
// explicit cursor, which bypasses the snapshot) until it is null.
async function coldStart(e,{user='alice',from=null}={}){
 let cursor=from,requests=0;const ids=[];
 do{const page=await(await api(req('/api/state'+(cursor?'?cursor='+encodeURIComponent(cursor):''),null,user),e,c)).json();requests++;assert.equal(page.userId,user);ids.push(...page.events.map(event=>event.id));cursor=page.nextCursor;}while(cursor);
 return {ids,requests};
}
const epoch=btoa(JSON.stringify({v:1,at:946684800000,id:'a'})).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
function assertValid(e,user='alice'){
 const row=snapshot(e,user),ids=stored(e,user);
 assert(row,'snapshot exists');assert.equal(row.checksum,sha256(row.events_json));assert.equal(row.event_count,ids.length);assert.equal(row.cursor_id,ids.at(-1));
 assert.deepEqual(JSON.parse(row.events_json).map(event=>event.id),ids);
}

test('accounts below the refresh size keep no snapshot and read as before',async()=>{
 assert.equal(SNAPSHOT_REFRESH,500);
 const e=env();await sync(e,events(0,SNAPSHOT_REFRESH-1));
 assert.equal(snapshot(e),undefined);
 const cold=await coldStart(e);assert.equal(cold.requests,1);assert.deepEqual(cold.ids,stored(e));
 assert.equal(snapshot(e),undefined);e.db.close();
});

test('a sync creates the snapshot at 500 events and extends it only after 500 more',async()=>{
 const e=env();
 await sync(e,events(0,500));assertValid(e);assert.equal(snapshot(e).event_count,500);
 await sync(e,events(500,499));assert.equal(snapshot(e).event_count,500);
 // Re-sending events the server already holds adds nothing and refreshes nothing.
 await sync(e,events(0,200));assert.equal(snapshot(e).event_count,500);
 await sync(e,events(999,1));assertValid(e);assert.equal(snapshot(e).event_count,1000);
 await sync(e,events(1000,7));
 const cold=await coldStart(e);assert.equal(cold.requests,1);assert.deepEqual(cold.ids,stored(e));assert.equal(cold.ids.length,1007);
 e.db.close();
});

test('damaged or outdated snapshots are rebuilt from the events',async()=>{
 const damage={
  'checksum mismatch':"UPDATE learning_snapshots SET events_json = '[]'",
  'unparsable data with a matching checksum':"UPDATE learning_snapshots SET events_json = 'not json', checksum = '"+sha256('not json')+"'",
  'unknown format':'UPDATE learning_snapshots SET snapshot_format = 99',
  'wrong count':'UPDATE learning_snapshots SET event_count = 3',
  'wrong cursor':"UPDATE learning_snapshots SET cursor_id = 'zzz'",
  'invalid count':'UPDATE learning_snapshots SET event_count = 0'
 };
 for(const [name,sql] of Object.entries(damage)){
  const e=env();await sync(e,events(0,600));assertValid(e);e.db.exec(sql);
  const cold=await coldStart(e);assert.deepEqual(cold.ids,stored(e),name);assert.equal(cold.requests,1,name);assertValid(e);
  // Damage after the cold start: a sync checks only the metadata (reading the
  // whole snapshot on every sync would cost what it saves), so data damage is
  // caught by the checksum on the next cold start. Either way the result is the
  // stored events and the snapshot is valid again afterwards.
  e.db.exec(sql);await sync(e,events(600,1));
  const again=await coldStart(e);assert.deepEqual(again.ids,stored(e),name+' after sync');assert.equal(again.requests,1,name);assertValid(e);e.db.close();
 }
});

test('older records and events written outside the snapshot trigger a rebuild',async()=>{
 const e=env();await sync(e,events(0,600));
 // Synced late from an offline device, with a timestamp before the cursor.
 await sync(e,[settings('late_offline',NOW-900000)]);assertValid(e);assert.equal(stored(e)[0],'late_offline');
 // Inserted while a snapshot was being written: the count up to the cursor changes.
 insert(e,[settings('concurrent_write',NOW-800000)]);
 const cold=await coldStart(e);assert.deepEqual(cold.ids,stored(e));assert.equal(cold.ids[1],'concurrent_write');assertValid(e);
 e.db.close();
});

test('snapshots are kept per account',async()=>{
 const e=env();await sync(e,events(0,600));await sync(e,events(0,20,'b_'),'bob');
 assert.equal(snapshot(e,'bob'),undefined);
 const bob=await coldStart(e,{user:'bob'});assert.deepEqual(bob.ids,stored(e,'bob'));assert(bob.ids.every(id=>id.startsWith('b_')));
 const alice=await coldStart(e);assert.deepEqual(alice.ids,stored(e));assert(alice.ids.every(id=>id.startsWith('e_')));
 e.db.close();
});

test('a 10,000-event account cold starts in one request instead of ten',async()=>{
 const e=env();insert(e,events(0,10000));
 const paged=await coldStart(e,{from:epoch});assert.equal(paged.requests,10);assert.deepEqual(paged.ids,stored(e));
 const cold=await coldStart(e);assert.equal(cold.requests,1);assert.deepEqual(cold.ids,stored(e));assertValid(e);
 // The verified snapshot is reused, not rebuilt, on the next cold start.
 const updated=snapshot(e).updated_at;e.db.exec('UPDATE learning_snapshots SET updated_at = 1');
 assert.deepEqual((await coldStart(e)).ids,stored(e));assert.equal(snapshot(e).updated_at,1);assert(updated>1);
 // Up to 499 later events arrive in the same response as the snapshot.
 await sync(e,events(10000,450));assert.equal(snapshot(e).event_count,10000);
 const later=await coldStart(e);assert.equal(later.requests,1);assert.deepEqual(later.ids,stored(e));
 e.db.close();
});
