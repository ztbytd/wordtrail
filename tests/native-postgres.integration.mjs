import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {catalog} from '../scripts/validate-content.mjs';
import {makeQueue,lessonsFor} from '../shared/core.mjs';
import {draftRecordForRun} from '../shared/drafts.mjs';
import {migrate} from '../server/postgres.mjs';
import {createNativeApp,createNativeServer,nativeConfig} from '../server/native.mjs';

const databaseURL=process.env.WORDTRAIL_TEST_DATABASE_URL,c=catalog(),appOrigin='https://wordtrail.test';
const settings=id=>({id,type:'settings',at:Date.now()-10000,book:'cet4',goal:10,onboarded:true});
const cookie=response=>response.headers.get('set-cookie')?.split(';')[0];

// This suite never falls back to DATABASE_URL. Every run owns a random schema
// inside the explicitly supplied test database and removes only that schema.
test('native HTTP authentication and shared API on PostgreSQL',{skip:!databaseURL,timeout:60000},async t=>{
 const {Pool}=await import('pg'),schema='wt_test_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:databaseURL,max:1});
 let pool,server;
 t.after(async()=>{
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await pool?.end();
  if(/^wt_test_[a-f0-9]{32}$/.test(schema))await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE');
  await admin.end();
 });
 await admin.query('CREATE SCHEMA "'+schema+'"');
 pool=new Pool({connectionString:databaseURL,options:'-c search_path='+schema,max:5});
 const first=await migrate(pool);assert.deepEqual(first,['0001_initial.sql','0002_learning_snapshots.sql','0003_accounts.sql','0004_client_errors.sql','0005_metrics.sql','0006_entitlements.sql']);assert.deepEqual(await migrate(pool),[]);
 const config=nativeConfig({APP_ORIGIN:appOrigin,APP_BASE_PATH:'/wordtrail'});
 server=createNativeServer(createNativeApp({pool,catalog:c,config,assets:{'/':{type:'text/html',body:'<main>wordtrail</main>'}}}),config);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const endpoint='http://127.0.0.1:'+server.address().port;
 async function request(path,{body,raw,cookie:session,userId,origin=appOrigin,headers:extra={}}={}){
  const headers=new Headers(extra);if(origin!==null)headers.set('origin',origin);if(session)headers.set('cookie',session);if(userId)headers.set('x-wordtrail-user',userId);
  if(body!==undefined||raw!==undefined)headers.set('content-type','application/json');
  return fetch(endpoint+'/wordtrail'+path,{method:body!==undefined||raw!==undefined?'POST':'GET',headers,...body!==undefined?{body:JSON.stringify(body)}:raw!==undefined?{body:raw}:{}});
 }
 let aliceId,aliceCookie,bobId,bobCookie,secondCookie;

 await t.test('health and static routes stay inside the dedicated application path',async()=>{
  const health=await request('/api/health');assert.equal(health.status,200);assert.deepEqual(await health.json(),{ok:true});
  assert.equal((await fetch(endpoint+'/quiz/')).status,404);assert.equal((await fetch(endpoint+'/')).status,404);
  assert.equal((await request('/')).status,200);
  const spoof=await request('/api/session',{headers:{'oai-authenticated-user-id':'forged','x-authenticated-user-id':'forged'}});
  assert.equal((await spoof.json()).signedIn,false);
 });

 await t.test('registration hashes passwords and stores only a session token digest',async()=>{
  const response=await request('/api/auth/register',{body:{email:'  Alice@Example.test ',password:'eight-wordtrail-letters'}});
  assert.equal(response.status,201);const identity=await response.json();aliceId=identity.userId;aliceCookie=cookie(response);
  assert.equal(identity.email,'alice@example.test');assert.equal(identity.signedIn,true);
  const attributes=response.headers.get('set-cookie');for(const expected of ['Path=/wordtrail','HttpOnly','Secure','SameSite=Lax','Max-Age=2592000'])assert(attributes.includes(expected));
  const saved=(await pool.query('SELECT password_hash FROM wordtrail_users WHERE id=$1',[aliceId])).rows[0];assert(saved.password_hash.startsWith('scrypt-v1$'));assert(!saved.password_hash.includes('eight-wordtrail-letters'));
  const digest=createHash('sha256').update(aliceCookie.split('=')[1]).digest('hex');
  assert.equal((await pool.query('SELECT COUNT(*) AS n FROM wordtrail_sessions WHERE token_hash=$1',[digest])).rows[0].n,'1');
  assert.equal((await request('/api/session',{cookie:aliceCookie})).status,200);
  const session=await(await request('/api/session',{cookie:aliceCookie})).json();assert.equal(session.userId,aliceId);assert.equal(session.email,'alice@example.test');
  assert.equal((await request('/api/auth/register',{body:{email:'ALICE@example.test',password:'eight-wordtrail-letters'}})).status,409);
  assert.equal((await request('/api/auth/register',{body:{email:'bad@example.test',password:'short'}})).status,400);
 });

 await t.test('login rejects incorrect credentials and rotates the supplied session',async()=>{
  assert.equal((await request('/api/auth/login',{body:{email:'alice@example.test',password:'wrong-password'}})).status,401);
  assert.equal((await request('/api/auth/login',{body:{email:'unknown@example.test',password:'wrong-password'}})).status,401);
  const previous=aliceCookie,response=await request('/api/auth/login',{cookie:previous,body:{email:'ALICE@example.test',password:'eight-wordtrail-letters'}});
  assert.equal(response.status,200);aliceCookie=cookie(response);assert.notEqual(aliceCookie,previous);
  assert.equal((await(await request('/api/session',{cookie:previous})).json()).signedIn,false);
  assert.equal((await(await request('/api/session',{cookie:aliceCookie})).json()).userId,aliceId);
 });

 await t.test('verified session ownership defeats external identity headers and stale account headers',async()=>{
  const response=await request('/api/auth/register',{body:{email:'bob@example.test',password:'another-eight-letters'}});assert.equal(response.status,201);bobCookie=cookie(response);bobId=(await response.json()).userId;
  assert.equal((await request('/api/state',{cookie:aliceCookie})).status,428);
  const drift=await request('/api/sync',{cookie:bobCookie,userId:aliceId,body:{events:[settings('must_not_cross')]},headers:{'oai-authenticated-user-id':aliceId}});assert.equal(drift.status,409);assert.equal((await drift.json()).code,'SESSION_CHANGED');
  assert.equal((await request('/api/state',{userId:aliceId,headers:{'oai-authenticated-user-id':aliceId}})).status,401);
  assert.deepEqual((await(await request('/api/state',{cookie:bobCookie,userId:bobId})).json()).events,[]);
 });

 await t.test('shared event inserts are idempotent and a database error rolls back the entire batch',async()=>{
  for(let i=0;i<2;i++)assert.equal((await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{events:[settings('one_event')]}})).status,200);
  assert.equal((await pool.query('SELECT COUNT(*) AS n FROM learning_events WHERE user_id=$1 AND event_id=$2',[aliceId,'one_event'])).rows[0].n,'1');
  await pool.query("CREATE FUNCTION reject_test_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_id='forced_failure' THEN RAISE EXCEPTION 'forced test failure'; END IF; RETURN NEW; END $$");
  await pool.query('CREATE TRIGGER reject_test_event BEFORE INSERT ON learning_events FOR EACH ROW EXECUTE FUNCTION reject_test_event()');
  const result=await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{events:[settings('transaction_first'),settings('forced_failure')]}});assert.equal(result.status,503);
  assert.equal((await pool.query('SELECT COUNT(*) AS n FROM learning_events WHERE event_id IN ($1,$2)',['transaction_first','forced_failure'])).rows[0].n,'0');
  const invalid=await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{events:[settings('invalid_batch')],drafts:[{bookId:'unknown'}]}});assert.equal(invalid.status,400);
  assert.equal((await pool.query('SELECT COUNT(*) AS n FROM learning_events WHERE event_id=$1',['invalid_batch'])).rows[0].n,'0');
 });

 await t.test('PostgreSQL bigint timestamps retain lossless event pagination',async()=>{
  const at=Date.now()-20000,rows=Array.from({length:1050},(_,index)=>({...settings('page_'+String(index).padStart(4,'0')),at}));
  for(let index=0;index<rows.length;index+=200)assert.equal((await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{events:rows.slice(index,index+200)}})).status,200);
  // T13: a cold start returns the account snapshot plus later events in one response.
  const cold=await(await request('/api/state',{cookie:aliceCookie,userId:aliceId})).json();assert.equal(cold.nextCursor,null);
  assert.equal(new Set(cold.events.map(event=>event.id)).size,1051);assert.equal(cold.events.length,1051);
  // An explicit cursor bypasses the snapshot and pages through bigint timestamps without loss.
  const start=btoa(JSON.stringify({v:1,at:946684800000,id:'a'})).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const first=await(await request('/api/state?cursor='+encodeURIComponent(start),{cookie:aliceCookie,userId:aliceId})).json();assert.equal(first.events.length,1000);assert.equal(typeof first.nextCursor,'string');
  const last=await(await request('/api/state?cursor='+encodeURIComponent(first.nextCursor),{cookie:aliceCookie,userId:aliceId})).json();assert.equal(last.nextCursor,null);
  assert.equal(new Set([...first.events,...last.events].map(event=>event.id)).size,1051);
  assert.equal((await pool.query('SELECT event_count FROM learning_snapshots')).rows.length,1);
 });

 await t.test('a second login resumes canonical questions, input and correction order without reviving a stopped run',async()=>{
  const response=await request('/api/auth/login',{body:{email:'alice@example.test',password:'eight-wordtrail-letters'}});assert.equal(response.status,200);secondCookie=cookie(response);
  const lesson=lessonsFor(c.books[0])[0],queue=makeQueue(c,{bookId:'cet4',lessonId:lesson.id,seed:'postgres_run'}),count=queue.length;queue.push({...queue[0],answer:'forged'});
  const run={id:'r_postgres_devices',kind:'lesson',bookId:'cet4',lessonId:lesson.id,unitIndex:0,startedAt:Date.now()-5000,queue,index:3,baseCount:count,practiceVersion:2,preview:false,input:'par',hinted:true,played:false};
  const record=draftRecordForRun(run),wire={...record,run:{...record.run,queue:record.run.queue.map(question=>question.id)}};
  assert.equal((await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{drafts:[wire]}})).status,200);
  let state=await(await request('/api/state',{cookie:secondCookie,userId:aliceId})).json(),restored=state.drafts[0].run;
  assert.equal(restored.input,'par');assert.equal(restored.index,3);assert.equal(restored.hinted,true);assert.equal(restored.queue.length,count+1);assert.equal(restored.queue.at(-1).id,queue[0].id);assert.equal(restored.queue.at(-1).answer,queue[0].word);
  const closed=draftRecordForRun(run,'stopped');assert.equal((await request('/api/sync',{cookie:aliceCookie,userId:aliceId,body:{drafts:[closed]}})).status,200);
  assert.equal((await request('/api/sync',{cookie:secondCookie,userId:aliceId,body:{drafts:[{...wire,changedAt:Date.now()+1000}]}})).status,200);
  state=await(await request('/api/state',{cookie:aliceCookie,userId:aliceId})).json();assert.equal(state.drafts[0].status,'stopped');assert.equal(state.drafts[0].run,null);
  assert.deepEqual((await(await request('/api/state',{cookie:bobCookie,userId:bobId})).json()).drafts,[]);
 });

 await t.test('writes enforce same-origin, bounded bodies and authentication throttling',async()=>{
  const login={email:'alice@example.test',password:'eight-wordtrail-letters'};
  for(const origin of ['https://other.test',null])assert.equal((await request('/api/auth/login',{origin,body:login})).status,403);
  assert.equal((await request('/api/auth/login',{raw:'x'.repeat(2000001)})).status,413);
  for(let i=0;i<10;i++)assert.equal((await request('/api/auth/login',{body:{email:'limited@example.test',password:'incorrect-password'}})).status,401);
  const limited=await request('/api/auth/login',{body:{email:'limited@example.test',password:'incorrect-password'}});assert.equal(limited.status,429);assert(Number(limited.headers.get('retry-after'))>0);
 });

 await t.test('logout and expiry invalidate only the relevant session',async()=>{
  const out=await request('/api/auth/logout',{cookie:secondCookie,body:{}});assert.equal(out.status,200);assert(out.headers.get('set-cookie').includes('Max-Age=0'));assert(out.headers.get('set-cookie').includes('Path=/wordtrail'));
  assert.equal((await(await request('/api/session',{cookie:secondCookie})).json()).signedIn,false);
  assert.equal((await(await request('/api/session',{cookie:aliceCookie})).json()).signedIn,true);
  const digest=createHash('sha256').update(aliceCookie.split('=')[1]).digest('hex');await pool.query('UPDATE wordtrail_sessions SET expires_at=$1 WHERE token_hash=$2',[Date.now()-1,digest]);
  assert.equal((await(await request('/api/session',{cookie:aliceCookie})).json()).signedIn,false);
  assert.equal((await(await request('/api/session',{cookie:bobCookie})).json()).signedIn,true);
 });
});
