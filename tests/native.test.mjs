import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {postgresSQL,createPostgresDatabase,transaction} from '../server/postgres.mjs';
import {nativeConfig,hashPassword,verifyPassword,createRateLimiter,createNativeApp,loadNativeAssets} from '../server/native.mjs';
import {catalog} from '../scripts/validate-content.mjs';

test('PostgreSQL SQL conversion preserves quoted literals, comments and explicit upserts',()=>{
 assert.equal(postgresSQL('INSERT OR IGNORE INTO learning_events (user_id,event_json) VALUES (?,?);'),'INSERT INTO learning_events (user_id,event_json) VALUES ($1,$2) ON CONFLICT DO NOTHING');
 assert.equal(postgresSQL("SELECT '?' AS literal, \"?\" AS name, $$?$$, $tag$?$tag$ FROM t WHERE a=? -- ?\n AND b=? /* outer ? /* inner ? */ */"),"SELECT '?' AS literal, \"?\" AS name, $$?$$, $tag$?$tag$ FROM t WHERE a=$1 -- ?\n AND b=$2 /* outer ? /* inner ? */ */");
 const upsert='INSERT INTO t (a,b) VALUES (?,?) ON CONFLICT(a) DO UPDATE SET b=excluded.b WHERE excluded.b>t.b';
 assert.equal(postgresSQL(upsert),'INSERT INTO t (a,b) VALUES ($1,$2) ON CONFLICT(a) DO UPDATE SET b=excluded.b WHERE excluded.b>t.b');
});

test('the PostgreSQL adapter binds values and converts safe bigint cursor timestamps',async()=>{
 const calls=[],pool={async query(sql,args){calls.push({sql,args});return {rows:[{occurred_at:'1795480000000',event_json:'{}',created_at:'9007199254740993'}],rowCount:1};}};
 const db=createPostgresDatabase(pool),result=await db.prepare('SELECT event_json,occurred_at FROM learning_events WHERE user_id=?').bind('user').all();
 assert.equal(calls[0].sql,'SELECT event_json,occurred_at FROM learning_events WHERE user_id=$1');assert.deepEqual(calls[0].args,['user']);
 assert.equal(result.results[0].occurred_at,1795480000000);assert.equal(result.results[0].created_at,'9007199254740993');
});

test('a batch uses one checked-out PostgreSQL connection and rolls back failures',async()=>{
 const calls=[];let fail=false;
 const client={async query(sql,args){calls.push({sql,args});if(fail&&sql==='INSERT INTO t VALUES ($1)')throw new Error('forced');return {rows:[],rowCount:1};},release(){calls.push({sql:'RELEASE'});}};
 const pool={async connect(){calls.push({sql:'CONNECT'});return client;},query(){throw new Error('Transaction escaped its connection');}},db=createPostgresDatabase(pool);
 await db.batch([db.prepare('INSERT INTO t VALUES (?)').bind(1),db.prepare('INSERT INTO t VALUES (?)').bind(2)]);
 assert.deepEqual(calls.map(value=>value.sql),['CONNECT','BEGIN','INSERT INTO t VALUES ($1)','INSERT INTO t VALUES ($1)','COMMIT','RELEASE']);
 calls.length=0;fail=true;await assert.rejects(()=>db.batch([db.prepare('INSERT INTO t VALUES (?)').bind(3)]));
 assert.deepEqual(calls.map(value=>value.sql),['CONNECT','BEGIN','INSERT INTO t VALUES ($1)','ROLLBACK','RELEASE']);
 calls.length=0;fail=false;await transaction(pool,async connection=>{assert.equal(connection,client);});assert.equal(calls.at(-1).sql,'RELEASE');
});

test('password hashes have independent salts and accept only the matching password',async()=>{
 const first=await hashPassword('test-password-eight'),second=await hashPassword('test-password-eight');assert.notEqual(first,second);
 assert.equal(await verifyPassword('test-password-eight',first),true);assert.equal(await verifyPassword('wrong-password',first),false);assert.equal(await verifyPassword('test-password-eight',null),false);
});

test('throttling expires and retains bounded state',()=>{
 let time=1000;const limiter=createRateLimiter({now:()=>time,maxEntries:2});
 assert.equal(limiter.take('a',2,10000),0);assert.equal(limiter.take('a',2,10000),0);assert.equal(limiter.take('a',2,10000),10);
 assert.equal(limiter.take('b',1,10000),0);assert(limiter.take('c',1,10000)>0);
 time+=10001;assert.equal(limiter.take('c',1,10000),0);
});

test('native configuration requires an explicit origin and a dedicated application path',()=>{
 assert.throws(()=>nativeConfig({}));assert.throws(()=>nativeConfig({APP_ORIGIN:'https://example.test/path'}));assert.throws(()=>nativeConfig({APP_ORIGIN:'https://example.test',APP_BASE_PATH:'/'}));
 assert.deepEqual(nativeConfig({APP_ORIGIN:'https://example.test',APP_BASE_PATH:'/wordtrail/'}),{origin:'https://example.test',basePath:'/wordtrail',host:'127.0.0.1',port:3101});
});

test('native handling strips foreign identity headers and rejects cross-origin or oversized writes',async()=>{
 const config=nativeConfig({APP_ORIGIN:'https://example.test'}),pool={async query(){throw new Error('Database should not be consulted');}},handle=createNativeApp({pool,catalog:catalog(),config});
 const forged=new Request(config.origin+'/wordtrail/api/session',{headers:{'oai-authenticated-user-id':'forged','oai-authenticated-email':'forged@example.test','x-authenticated-user-id':'forged'}});
 const session=await(await handle(forged)).json();assert.equal(session.signedIn,false);assert.equal(session.userId,null);assert.equal(session.email,null);
 for(const origin of [undefined,'https://other.test']){const response=await handle(new Request(config.origin+'/wordtrail/api/auth/login',{method:'POST',headers:origin?{origin}:{},body:'{}'}));assert.equal(response.status,403);}
 const large=await handle(new Request(config.origin+'/wordtrail/api/auth/login',{method:'POST',headers:{origin:config.origin},body:'字'.repeat(700000)}));assert.equal(large.status,413);
 for(const password of ['short','x'.repeat(129)]){const response=await handle(new Request(config.origin+'/wordtrail/api/auth/register',{method:'POST',headers:{origin:config.origin},body:JSON.stringify({email:'valid@example.test',password})}));assert.equal(response.status,400);}
 const outside=await handle(new Request(config.origin+'/quiz/api/health'));assert.equal(outside.status,404);
});

test('asynchronous forgot/reset/verify validation errors return HTTP responses',async()=>{
 const config=nativeConfig({APP_ORIGIN:'https://example.test'}),pool={query(){throw new Error('Invalid input must not reach the database');}},handle=createNativeApp({pool,catalog:catalog(),config,log:()=>{}});
 for(const [route,body] of [['forgot',{email:'invalid'}],['reset',{token:'invalid',password:'a valid new password'}],['verify',{token:'invalid'}]]){
  const result=await handle(new Request(config.origin+'/wordtrail/api/auth/'+route,{method:'POST',headers:{origin:config.origin,'content-type':'application/json'},body:JSON.stringify(body)}));
  assert.equal(result.status,400);assert.equal(typeof(await result.json()).error,'string');
 }
});

test('native asset loading exposes only the explicit public files with their MIME types',async()=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'wordtrail-native-assets-')),files=['index.html','app.js','style.css','vendor.js','vendor.css','icon.svg','manifest.webmanifest','sw.js','private.env'];
 try{
  for(const file of files)await fs.writeFile(path.join(directory,file),file);
  const assets=await loadNativeAssets(pathToFileURL(directory+path.sep));assert.equal(Object.keys(assets).length,8);assert.equal(assets['/'].body,'index.html');assert.equal(assets['/app.js'].type,'text/javascript; charset=utf-8');assert.equal(assets['/private.env'],undefined);
 }finally{for(const file of files)await fs.unlink(path.join(directory,file));await fs.rmdir(directory);}
});

test('CLI entry points run when invoked through the deployment directory symlink',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'wordtrail-native-cli-')),link=path.join(directory,'current'),project=fileURLToPath(new URL('../',import.meta.url));
 let linked=false;
 try{
  try{await fs.symlink(project,link,process.platform==='win32'?'junction':'dir');linked=true;}
  catch(error){if(['EPERM','EACCES','ENOTSUP','EINVAL'].includes(error.code)){t.skip('Directory symlinks are unavailable in this environment');return;}throw error;}
  const env={...process.env,APP_ORIGIN:'',DATABASE_URL:''};
  for(const [file,args,message] of [['native.mjs',[],'Wordtrail startup failed'],['postgres.mjs',['migrate'],'Wordtrail migration failed']]){
   const result=spawnSync(process.execPath,[path.join(link,'server',file),...args],{env,encoding:'utf8',timeout:10000});
   assert.equal(result.error,undefined);assert.equal(result.status,1);assert(result.stderr.includes(message));assert.equal(result.stdout,'');
  }
 }finally{if(linked)await fs.unlink(link);await fs.rmdir(directory);}
});

for(const writer of ['reset','password'])test('a login holding an old password snapshot is rejected after '+writer+' commits',{timeout:10000},async t=>{
 const config=nativeConfig({APP_ORIGIN:'https://example.test'}),old='old valid password',next='new valid password',resetToken='R'.repeat(43),sessionToken='S'.repeat(43);
 const digest=value=>createHash('sha256').update(value).digest('hex');
 const user={id:'race-user',email:'race@example.test',password_hash:await hashPassword(old)},sessions=new Set([digest(sessionToken)]);
 const read=Promise.withResolvers(),resume=Promise.withResolvers();let pause=true;
 t.after(()=>resume.resolve());
 async function query(sql,args=[]){
  if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return {rows:[]};
  if(sql.startsWith('SELECT id,email,password_hash FROM wordtrail_users')){
   const snapshot={...user};if(pause){pause=false;read.resolve();await resume.promise;}return {rows:[snapshot]};
  }
  if(sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1'||sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1 FOR UPDATE')return {rows:[{password_hash:user.password_hash}]};
  if(sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE')return {rows:[{id:user.id}]};
  if(sql.startsWith('SELECT u.id,u.email'))return {rows:sessions.has(args[0])?[{...user,last_seen_at:Date.now()}]:[]};
  if(sql.startsWith('SELECT user_id FROM password_resets'))return {rows:[{user_id:user.id}]};
  if(sql.startsWith('UPDATE password_resets'))return {rows:[{user_id:user.id}]};
  if(sql.startsWith('UPDATE wordtrail_users SET password_hash=$1,email_verified_at')){user.password_hash=args[0];return {rows:[{id:user.id,email:user.email}]};}
  if(sql.startsWith('UPDATE wordtrail_users SET password_hash=$1 WHERE id=$2')){
   if(args[2]!==undefined&&user.password_hash!==args[2])return {rows:[],rowCount:0};user.password_hash=args[0];return {rows:[{id:user.id}],rowCount:1};
  }
  if(sql.startsWith('DELETE FROM wordtrail_sessions WHERE user_id=$1')){let n=0;for(const hash of sessions)if(!sql.includes('token_hash<>$2')||hash!==args[1]){sessions.delete(hash);n++;}return {rows:[],rowCount:n};}
  if(sql.startsWith('DELETE FROM wordtrail_sessions WHERE token_hash=$1')){if(!sql.includes('user_id<>$2'))sessions.delete(args[0]);return {rows:[]};}
  if(sql.startsWith('DELETE FROM wordtrail_sessions WHERE expires_at'))return {rows:[]};
  if(sql.startsWith('INSERT INTO wordtrail_sessions')){sessions.add(args[0]);return {rows:[]};}
  throw new Error('Unexpected SQL: '+sql);
 }
 const pool={query,connect:async()=>({query,release(){}})},handle=createNativeApp({pool,catalog:catalog(),config,log:()=>{}});
 const request=(route,body,token)=>handle(new Request(config.origin+'/wordtrail'+route,{method:'POST',headers:{'x-wordtrail-client':'native','content-type':'application/json',...token?{authorization:'Bearer '+token}:{}},body:JSON.stringify(body)}));
 const login=request('/api/auth/login',{email:user.email,password:old});
 await read.promise;
 try{
  const update=writer==='reset'?await request('/api/auth/reset',{token:resetToken,password:next}):await request('/api/account/password',{current:old,password:next},sessionToken);
  assert.equal(update.status,200,await update.text());
 }finally{resume.resolve();}
 const afterWriter=[...sessions],result=await login;
 assert.equal(result.status,401);assert.equal(result.headers.get('set-cookie'),null);assert.equal((await result.json()).token,undefined);
 assert.deepEqual([...sessions],afterWriter,'stale password must not create or rotate a session');
 assert.equal(await verifyPassword(next,user.password_hash),true);
});
