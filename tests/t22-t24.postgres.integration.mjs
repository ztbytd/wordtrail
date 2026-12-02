import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {catalog} from '../scripts/validate-content.mjs';
import {dayKey} from '../shared/core.mjs';
import {migrate} from '../server/postgres.mjs';
import {createNativeApp,createNativeServer,nativeConfig} from '../server/native.mjs';
import {generateCodes,hashCode} from '../server/entitlements.mjs';
import {refreshMetrics,dayStart,shiftDay} from '../server/metrics.mjs';

// T22-T24 on a real PostgreSQL: redeem codes (including races), bearer tokens
// and the metrics job with its admin endpoint. Like the other integration suite
// it never touches DATABASE_URL: it owns a random schema inside the explicitly
// supplied test database and drops only that schema.
const databaseURL=process.env.WORDTRAIL_TEST_DATABASE_URL,appOrigin='https://wordtrail.test';
const cookie=response=>response.headers.get('set-cookie')?.split(';')[0];

test('entitlements, bearer tokens and metrics on PostgreSQL',{skip:!databaseURL,timeout:90000},async t=>{
 const {Pool}=await import('pg'),schema='wt_test_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:databaseURL,max:1});
 let pool,server;
 t.after(async()=>{
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await pool?.end();
  if(/^wt_test_[a-f0-9]{32}$/.test(schema))await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE');
  await admin.end();
 });
 await admin.query('CREATE SCHEMA "'+schema+'"');
 pool=new Pool({connectionString:databaseURL,options:'-c search_path='+schema,max:8});
 await migrate(pool);
 const config=nativeConfig({APP_ORIGIN:appOrigin,APP_BASE_PATH:'/wordtrail'});
 server=createNativeServer(createNativeApp({pool,catalog:catalog(),config,log:()=>{},assets:{'/':{type:'text/html',body:'<main>wordtrail</main>'}}}),config);
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const endpoint='http://127.0.0.1:'+server.address().port;
 async function request(path,{body,session,bearer,native=false,method}={}){
  const headers=new Headers();
  if(!native)headers.set('origin',appOrigin);else headers.set('x-wordtrail-client','native');
  if(session)headers.set('cookie',session);
  if(bearer)headers.set('authorization','Bearer '+bearer);
  if(body!==undefined)headers.set('content-type','application/json');
  return fetch(endpoint+'/wordtrail'+path,{method:method||(body!==undefined?'POST':'GET'),headers,...body!==undefined?{body:JSON.stringify(body)}:{}});
 }
 const password='correct horse battery';
 const signUp=async email=>{const r=await request('/api/auth/register',{body:{email,password}});assert.equal(r.status,201);return {id:(await r.json()).userId,cookie:cookie(r)};};
 const alice=await signUp('alice@example.test'),bob=await signUp('bob@example.test'),carol=await signUp('carol@example.test');
 const redeem=(who,code)=>request('/api/redeem',{body:{code},session:who.cookie});

 await t.test('a redeem code grants the book once and is spent for everyone else',async()=>{
  const [code]=await generateCodes(pool,{bookId:'cet6',count:1,days:30});
  const stored=(await pool.query('SELECT code_hash,used_count FROM redeem_codes')).rows;
  assert.equal(stored.length,1);assert(!stored[0].code_hash.includes(code.replaceAll('-','')));
  const first=await redeem(alice,code.toLowerCase()),data=await first.json();
  assert.equal(first.status,200,JSON.stringify(data));assert.equal(data.bookId,'cet6');assert(data.expiresAt>Date.now()+29*86400000);
  assert.equal((await redeem(alice,code)).status,409);
  assert.equal((await redeem(bob,code)).status,400);
  assert.equal((await redeem(bob,'AAAA-AAAA-AAAA')).status,400);
  const list=await(await request('/api/entitlements',{session:alice.cookie})).json();
  assert.deepEqual(list.entitlements.map(e=>e.bookId),['cet6']);
  assert.deepEqual((await(await request('/api/entitlements',{session:bob.cookie})).json()).entitlements,[]);
  const session=await(await request('/api/session',{session:alice.cookie})).json();
  assert.deepEqual(session.entitlements.map(e=>e.bookId),['cet6']);assert.equal(session.role,'user');
 });

 await t.test('a second code adds time on top of the remaining time',async()=>{
  const [code]=await generateCodes(pool,{bookId:'cet6',count:1,days:30});
  const before=(await(await request('/api/entitlements',{session:alice.cookie})).json()).entitlements.map(e=>e.expiresAt);
  const second=await(await redeem(alice,code)).json();
  assert(second.expiresAt>Math.max(...before)+29*86400000,'extends past the current expiry');
 });

 await t.test('two accounts racing for the last use: exactly one wins',async()=>{
  const [code]=await generateCodes(pool,{bookId:'cet6',count:1,days:30,maxUses:1});
  const results=await Promise.all([bob,carol].map(who=>redeem(who,code)));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const row=(await pool.query('SELECT used_count,max_uses FROM redeem_codes WHERE max_uses=1 ORDER BY created_at DESC LIMIT 1')).rows[0];
  assert.equal(row.used_count,1);
 });

 await t.test('one account racing itself with a multi-use code is granted once',async()=>{
  const [code]=await generateCodes(pool,{bookId:'cet6',count:1,days:30,maxUses:5});
  const results=await Promise.all([1,2,3,4].map(()=>redeem(carol,code)));
  const statuses=results.map(r=>r.status).sort();
  assert.deepEqual(statuses,[200,409,409,409],'statuses '+statuses);
  const rows=(await pool.query('SELECT COUNT(*)::int AS n FROM entitlements WHERE user_id=$1 AND code_hash=$2',[carol.id,hashCode(code)])).rows[0];
  assert.equal(rows.n,1);
  const used=(await pool.query('SELECT used_count FROM redeem_codes WHERE max_uses=5')).rows[0].used_count;
  assert.equal(used,1,'a refused repeat must not consume a use');
 });

 await t.test('an expired code is refused',async()=>{
  const [code]=await generateCodes(pool,{bookId:'cet6',count:1,expiresAt:Date.now()-1000});
  assert.equal((await redeem(bob,code)).status,400);
 });

 await t.test('bearer tokens work for a native client without a cookie',async()=>{
  const login=await request('/api/auth/login',{body:{email:'alice@example.test',password},native:true}),data=await login.json();
  assert.equal(login.status,200);assert.equal(login.headers.get('set-cookie'),null);assert(/^[A-Za-z0-9_-]{43}$/.test(data.token));
  const session=await(await request('/api/session',{bearer:data.token,native:true})).json();
  assert.equal(session.signedIn,true);assert.equal(session.userId,alice.id);
  assert.equal((await request('/api/entitlements',{bearer:data.token,native:true})).status,200);
  assert.equal((await(await request('/api/session',{bearer:'B'.repeat(43),native:true})).json()).signedIn,false);
  const out=await request('/api/auth/logout',{body:{},bearer:data.token,native:true});assert.equal(out.status,200);
  assert.equal((await(await request('/api/session',{bearer:data.token,native:true})).json()).signedIn,false);
 });

 await t.test('the metrics job is idempotent and the data endpoint is admin only',async()=>{
  const day=shiftDay(dayKey(Date.now()),-1),start=dayStart(day);
  const attempt=(userId,index,extra)=>({userId,event:{type:'attempt',qid:'cat|meaning|0',runId:'run-'+index,index:0,correct:false,answer:'dog',durationMs:2000,...extra}});
  const rows=[attempt(alice.id,1,{correct:true,answer:'cat'}),...[2,3,4,5,6].map(i=>attempt(i%2?alice.id:bob.id,i))];
  const lesson={userId:alice.id,event:{type:'run_complete',kind:'lesson',runId:'run-1'}};
  let n=0;
  for(const row of [...rows,lesson]){
   const at=start+3600000*(8+n);n++;
   await pool.query('INSERT INTO learning_events (user_id,event_id,event_json,occurred_at,created_at) VALUES ($1,$2,$3,$4,$5)',[row.userId,'m'+n,JSON.stringify({...row.event,id:'m'+n,at}),at,at]);
  }
  await refreshMetrics(pool,[day]);
  const snapshot=async()=>({daily:(await pool.query('SELECT * FROM daily_metrics WHERE day=$1',[day])).rows,questions:(await pool.query('SELECT * FROM question_daily WHERE day=$1 ORDER BY qid',[day])).rows});
  const first=await snapshot();
  assert.equal(first.daily.length,1);assert.equal(first.questions.length,1);
  await refreshMetrics(pool,[day]);await refreshMetrics(pool,[day]);
  const again=await snapshot();
  assert.deepEqual(again.questions,first.questions);
  assert.deepEqual({...again.daily[0],computed_at:0},{...first.daily[0],computed_at:0});

  const user=await request('/api/metrics?days=7',{session:bob.cookie});assert.equal(user.status,403);
  assert.equal((await request('/api/metrics?days=7')).status,401);
  await pool.query("UPDATE wordtrail_users SET role='admin' WHERE id=$1",[alice.id]);
  const result=await request('/api/metrics?days=7',{session:alice.cookie}),data=await result.json();
  assert.equal(result.status,200,JSON.stringify(data));
  const row=data.days.find(item=>item.day===day);
  assert.equal(row.dau,2);assert.equal(row.lessons,1);assert.equal(row.attempts,6);
  assert.equal(data.questions.length,1);
  assert.equal(data.questions[0].qid,'cat|meaning|0');assert.equal(data.questions[0].firstAttempts,6);
  assert.equal(data.questions[0].firstCorrectRate,1/6);
  assert.equal(data.questions[0].wrongOptions[0].option,'dog');assert.equal(data.questions[0].wrongOptions[0].share,5/6);
  assert.equal((await request('/api/metrics?days=7',{session:alice.cookie,body:{}})).status,405);
 });
});
