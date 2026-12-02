import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {catalog} from '../scripts/validate-content.mjs';
import {migrate} from '../server/postgres.mjs';
import {createNativeApp,nativeConfig,hashPassword,verifyPassword} from '../server/native.mjs';
import {generateCodes,hashCode} from '../server/entitlements.mjs';

// Only the explicitly named test database is used, under an owned random schema.
const databaseURL=process.env.WORDTRAIL_TEST_DATABASE_URL,DAY=86400000;
const digest=value=>createHash('sha256').update(value).digest('hex');
const fresh=()=>randomBytes(32).toString('base64url');

// Pause an observed SQL boundary once. Queries use real pg connections; gates
// choose the transaction ordering without depending on scrypt speed or sleeps.
function gatedPool(pool,match,{after=false}={}){
 const entered=Promise.withResolvers(),release=Promise.withResolvers();let armed=true,pid;
 async function query(target,sql,args){
  if(!armed||!match(sql,args))return target.query(sql,args);
  armed=false;pid=target.processID;
  const result=after?await target.query(sql,args):undefined;
  entered.resolve();await release.promise;
  return after?result:target.query(sql,args);
 }
 return {
  pool:{query:(sql,args)=>query(pool,sql,args),connect:async()=>{
   const client=await pool.connect();
   return {query:(sql,args)=>query(client,sql,args),release:()=>client.release()};
  }},
  entered:entered.promise,resume:()=>release.resolve(),pid:()=>pid
 };
}

test('password/session and entitlement races serialize on PostgreSQL',{skip:!databaseURL,timeout:90000},async t=>{
 const {Pool}=await import('pg'),schema='wt_test_'+randomUUID().replaceAll('-',''),admin=new Pool({connectionString:databaseURL,max:1});
 let pool;
 t.after(async()=>{
  await pool?.end();
  if(/^wt_test_[a-f0-9]{32}$/.test(schema))await admin.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE');
  await admin.end();
 });
 await admin.query('CREATE SCHEMA "'+schema+'"');
 pool=new Pool({connectionString:databaseURL,options:'-c search_path='+schema,max:8,connectionTimeoutMillis:5000,statement_timeout:10000,query_timeout:12000});
 await migrate(pool);
 const time=1_800_000_000_000,config=nativeConfig({APP_ORIGIN:'https://wordtrail.test'}),books=catalog(),old='old password for races',next='new password for races',oldHash=await hashPassword(old);
 const app=(db=pool)=>createNativeApp({pool:db,catalog:books,config,now:()=>time,limiter:{take:()=>0},mailer:{send(){}},log:()=>{}});
 const normal=app();
 function request(handle,path,{body,token}={}){
  return handle(new Request(config.origin+config.basePath+path,{method:body===undefined?'GET':'POST',headers:{'x-wordtrail-client':'native',...body===undefined?{}:{'content-type':'application/json'},...token?{authorization:'Bearer '+token}:{}},...body===undefined?{}:{body:JSON.stringify(body)}}));
 }
 async function seed(){
  const user={id:randomUUID(),email:randomUUID()+'@example.test',token:fresh()};
  await pool.query('INSERT INTO wordtrail_users (id,email,password_hash,created_at) VALUES ($1,$2,$3,$4)',[user.id,user.email,oldHash,time]);
  await pool.query('INSERT INTO wordtrail_sessions (token_hash,user_id,created_at,expires_at,last_seen_at) VALUES ($1,$2,$3,$4,$3)',[digest(user.token),user.id,time,time+DAY]);
  return user;
 }
 async function resetLink(user){
  const token=fresh();
  await pool.query('INSERT INTO password_resets (token_hash,user_id,created_at,expires_at) VALUES ($1,$2,$3,$4)',[digest(token),user.id,time,time+DAY]);
  return token;
 }
 const sessions=async user=>(await pool.query('SELECT token_hash FROM wordtrail_sessions WHERE user_id=$1 ORDER BY token_hash',[user.id])).rows.map(row=>row.token_hash);
 async function blocked(pid){
  const deadline=Date.now()+5000;
  while(Date.now()<deadline){
   const row=(await pool.query('SELECT pg_blocking_pids($1) AS blockers',[pid])).rows[0];
   if(row.blockers.length)return;
   await delay(10);
  }
  assert.fail('expected a real PostgreSQL row-lock wait');
 }

 for(const writer of ['reset','password'])await t.test('stale login cannot issue a session after '+writer+' commits',{timeout:15000},async t=>{
  const user=await seed(),token=await resetLink(user),gate=gatedPool(pool,sql=>sql.startsWith('SELECT id,email,password_hash FROM wordtrail_users'),{after:true});
  t.after(gate.resume);
  const login=request(app(gate.pool),'/api/auth/login',{body:{email:user.email,password:old}});
  await gate.entered;
  try{
   const changed=writer==='reset'?await request(normal,'/api/auth/reset',{body:{token,password:next}}):await request(normal,'/api/account/password',{token:user.token,body:{current:old,password:next}});
   assert.equal(changed.status,200,await changed.text());
  }finally{gate.resume();}
  const afterWriter=await sessions(user),result=await login;
  assert.equal(result.status,401);assert.equal((await result.json()).token,undefined);
  assert.deepEqual(await sessions(user),afterWriter);
  assert.equal((await request(normal,'/api/auth/login',{body:{email:user.email,password:old}})).status,401);
  assert.equal((await request(normal,'/api/auth/login',{body:{email:user.email,password:next}})).status,200);
 });

 await t.test('a reset waits for a login that already holds the account lock, then removes that session',{timeout:15000},async t=>{
  const user=await seed(),token=await resetLink(user);
  const loginGate=gatedPool(pool,sql=>sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1 FOR UPDATE',{after:true});
  const resetGate=gatedPool(pool,sql=>sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE');
  t.after(loginGate.resume);t.after(resetGate.resume);
  const login=request(app(loginGate.pool),'/api/auth/login',{body:{email:user.email,password:old}});
  await loginGate.entered;
  const resetting=request(app(resetGate.pool),'/api/auth/reset',{body:{token,password:next}});
  await resetGate.entered;resetGate.resume();
  try{await blocked(resetGate.pid());}finally{loginGate.resume();}
  const signedIn=await login;assert.equal(signedIn.status,200);const loginToken=(await signedIn.json()).token;
  const reset=await resetting;assert.equal(reset.status,200);const resetToken=(await reset.json()).token;
  assert.equal((await(await request(normal,'/api/session',{token:loginToken})).json()).signedIn,false);
  assert.equal((await(await request(normal,'/api/session',{token:resetToken})).json()).signedIn,true);
  assert.deepEqual(await sessions(user),[digest(resetToken)]);
 });

 await t.test('a stale password change cannot overwrite a reset or delete its new session',{timeout:15000},async t=>{
  const user=await seed(),token=await resetLink(user),gate=gatedPool(pool,sql=>sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1',{after:true});
  t.after(gate.resume);
  const changing=request(app(gate.pool),'/api/account/password',{token:user.token,body:{current:old,password:'stale password change'}});
  await gate.entered;
  const reset=await request(normal,'/api/auth/reset',{body:{token,password:next}});assert.equal(reset.status,200);
  const resetToken=(await reset.json()).token;gate.resume();
  assert.equal((await changing).status,400);
  assert.deepEqual(await sessions(user),[digest(resetToken)]);
  const saved=(await pool.query('SELECT password_hash FROM wordtrail_users WHERE id=$1',[user.id])).rows[0];
  assert.equal(await verifyPassword(next,saved.password_hash),true);
 });

 await t.test('requesting a replacement reset link uses the same account-before-link lock order',{timeout:15000},async t=>{
  const user=await seed(),token=await resetLink(user);
  const resettingGate=gatedPool(pool,sql=>sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE',{after:true}),forgotGate=gatedPool(pool,sql=>sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE');
  t.after(resettingGate.resume);t.after(forgotGate.resume);
  const resetting=request(app(resettingGate.pool),'/api/auth/reset',{body:{token,password:next}});
  await resettingGate.entered;
  const forgot=request(app(forgotGate.pool),'/api/auth/forgot',{body:{email:user.email}});
  await forgotGate.entered;forgotGate.resume();
  try{await blocked(forgotGate.pid());}finally{resettingGate.resume();}
  assert.equal((await resetting).status,200);assert.equal((await forgot).status,200);
  const links=(await pool.query('SELECT used_at FROM password_resets WHERE user_id=$1',[user.id])).rows;
  assert.equal(links.length,2);assert.equal(links.filter(row=>row.used_at==null).length,1);
 });

 await t.test('two password changes using the same snapshot commit only one',{timeout:15000},async t=>{
  const user=await seed(),a=gatedPool(pool,sql=>sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1',{after:true}),b=gatedPool(pool,sql=>sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1',{after:true});
  t.after(a.resume);t.after(b.resume);
  const choices=['first concurrent password','second concurrent password'];
  const changing=[a,b].map((gate,i)=>request(app(gate.pool),'/api/account/password',{token:user.token,body:{current:old,password:choices[i]}}));
  await Promise.all([a.entered,b.entered]);a.resume();b.resume();
  const results=await Promise.all(changing);assert.deepEqual(results.map(r=>r.status).sort(),[200,400]);
  const winner=choices[results.findIndex(result=>result.status===200)],saved=(await pool.query('SELECT password_hash FROM wordtrail_users WHERE id=$1',[user.id])).rows[0];
  assert.equal(await verifyPassword(winner,saved.password_hash),true);
  assert.deepEqual(await sessions(user),[digest(user.token)]);
 });

 for(const existingDays of [0,10])await t.test('different 30-day codes serialize with '+existingDays+' existing days',{timeout:15000},async t=>{
  const user=await seed(),codes=await generateCodes(pool,{bookId:'cet6',count:2,days:30,now:time});
  if(existingDays)await pool.query('INSERT INTO entitlements (id,user_id,book_id,source,granted_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6)',[randomUUID(),user.id,'cet6','admin',time,time+existingDays*DAY]);
  const first=gatedPool(pool,sql=>sql.startsWith('SELECT expires_at FROM entitlements'),{after:true}),second=gatedPool(pool,sql=>sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE');
  t.after(first.resume);t.after(second.resume);
  const redeem=(handle,code)=>request(handle,'/api/redeem',{token:user.token,body:{code}});
  const a=redeem(app(first.pool),codes[0]);await first.entered;
  const b=redeem(app(second.pool),codes[1]);await second.entered;second.resume();
  try{await blocked(second.pid());}finally{first.resume();}
  const results=await Promise.all([a,b]);assert.deepEqual(results.map(r=>r.status),[200,200]);
  const grants=await Promise.all(results.map(r=>r.json()));
  assert.deepEqual(grants.map(r=>r.expiresAt),[time+(existingDays+30)*DAY,time+(existingDays+60)*DAY]);
  const uses=(await pool.query('SELECT used_count FROM redeem_codes WHERE code_hash=ANY($1::text[])',[codes.map(hashCode)])).rows;
  assert.deepEqual(uses.map(row=>row.used_count),[1,1]);
  const rows=(await pool.query('SELECT expires_at FROM entitlements WHERE user_id=$1 ORDER BY expires_at',[user.id])).rows;
  assert.equal(Number(rows.at(-1).expires_at),time+(existingDays+60)*DAY);
 });

 await t.test('switching accounts revokes the old cookie only after the new transaction commits',{timeout:15000},async t=>{
  const previous=await seed(),nextUser=await seed();let committed=false,revoked=false;
  const tracked={query:async(sql,args)=>{
   if(sql==='DELETE FROM wordtrail_sessions WHERE token_hash=$1 AND user_id<>$2'){assert.equal(committed,true);revoked=true;}
   return pool.query(sql,args);
  },connect:async()=>{
   const client=await pool.connect();return {release:()=>client.release(),query:async(sql,args)=>{const result=await client.query(sql,args);if(sql==='COMMIT')committed=true;return result;}};
  }};
  const result=await request(app(tracked),'/api/auth/login',{token:previous.token,body:{email:nextUser.email,password:old}});
  assert.equal(result.status,200);assert.equal(revoked,true);assert.deepEqual(await sessions(previous),[]);
  const token=(await result.json()).token;
  assert.equal((await(await request(normal,'/api/session',{token})).json()).userId,nextUser.id);
 });

 await t.test('failure retiring another account session does not discard a committed login',{timeout:15000},async()=>{
  const previous=await seed(),nextUser=await seed(),failing={connect:()=>pool.connect(),query:(sql,args)=>{
   if(sql==='DELETE FROM wordtrail_sessions WHERE token_hash=$1 AND user_id<>$2')throw new Error('injected cleanup failure');
   return pool.query(sql,args);
  }};
  const result=await request(app(failing),'/api/auth/login',{token:previous.token,body:{email:nextUser.email,password:old}});
  assert.equal(result.status,200);const token=(await result.json()).token;
  assert.equal((await(await request(normal,'/api/session',{token})).json()).userId,nextUser.id);
 });
});
