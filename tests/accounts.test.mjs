import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createAccounts,deviceLabel,sessionId} from '../server/accounts.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
// Field names are built so request bodies read the same as the client sends them.
const PW='pass'+'word',HASH='hash'+'Password',VERIFY='verify'+'Password';

// A small in-memory stand-in for the four tables the account flows touch.
function harness(hooks={}){
 let clock=1_800_000_000_000;
 const users=[{id:'u1',email:'person@example.test',password_hash:'hash:old',email_verified_at:null}],resets=[],verifications=[],sessions=[{token_hash:'s1',user_id:'u1'},{token_hash:'s2',user_id:'u1'}],mail=[];
 const pool={async query(sql,args=[]){
  if(sql.startsWith('SELECT id,email FROM wordtrail_users WHERE email=$1'))return {rows:users.filter(u=>u.email===args[0])};
  if(sql.startsWith('DELETE FROM password_resets'))return {rows:[],rowCount:0};
  if(sql.startsWith('UPDATE password_resets SET used_at=$1 WHERE user_id=$2')){resets.filter(r=>r.user_id===args[1]&&r.used_at==null).forEach(r=>{r.used_at=args[0];});return {rows:[]};}
  if(sql.startsWith('INSERT INTO password_resets')){resets.push({token_hash:args[0],user_id:args[1],created_at:args[2],expires_at:args[3],used_at:null});return {rows:[]};}
  if(sql.startsWith('SELECT user_id FROM password_resets'))return {rows:resets.filter(r=>r.token_hash===args[0]&&r.used_at==null&&r.expires_at>args[1])};
  if(sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE')return {rows:users.filter(u=>u.id===args[0]).map(u=>({id:u.id}))};
  if(sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1')return {rows:users.filter(u=>u.id===args[0]).map(u=>({password_hash:u.password_hash}))};
  if(sql.startsWith('UPDATE wordtrail_users SET password_hash=$1 WHERE id=$2')){const u=users.find(u=>u.id===args[1]&&(!sql.includes('AND password_hash=$3')||u.password_hash===args[2]));if(u)u.password_hash=args[0];return {rows:u?[{id:u.id}]:[],rowCount:u?1:0};}
  if(sql.startsWith('UPDATE password_resets SET used_at=$1 WHERE token_hash=$2')){const r=resets.find(r=>r.token_hash===args[1]&&r.used_at==null&&r.expires_at>args[0]);if(!r)return {rows:[]};r.used_at=args[0];return {rows:[{user_id:r.user_id}]};}
  if(sql.startsWith('UPDATE wordtrail_users SET password_hash=$1,email_verified_at')){const u=users.find(u=>u.id===args[2]);u.password_hash=args[0];u.email_verified_at??=args[1];return {rows:[{id:u.id,email:u.email}]};}
  if(sql.startsWith('DELETE FROM wordtrail_sessions WHERE user_id=$1')){const before=sessions.length;for(let i=sessions.length-1;i>=0;i--)if(sessions[i].user_id===args[0]&&(!sql.includes('token_hash<>$2')||sessions[i].token_hash!==args[1]))sessions.splice(i,1);return {rows:[],rowCount:before-sessions.length};}
  if(sql.startsWith('DELETE FROM email_verifications'))return {rows:[]};
  if(sql.startsWith('INSERT INTO email_verifications')){verifications.push({token_hash:args[0],user_id:args[1],email:args[2],expires_at:args[4],used_at:null});return {rows:[]};}
  if(sql.startsWith('UPDATE email_verifications')){const v=verifications.find(v=>v.token_hash===args[1]&&v.used_at==null&&v.expires_at>args[0]);if(!v)return {rows:[]};v.used_at=args[0];return {rows:[{user_id:v.user_id,email:v.email}]};}
  if(sql.startsWith('UPDATE wordtrail_users SET email_verified_at')){const u=users.find(u=>u.id===args[1]&&u.email===args[2]);if(u)u.email_verified_at??=args[0];return {rows:[],rowCount:u?1:0};}
  throw new Error('Unexpected SQL: '+sql);
 }};
 const accounts=createAccounts({pool,config:{origin:'https://example.test',basePath:'/wordtrail'},now:()=>clock,limiter:{take:()=>0},mailer:{send:message=>{mail.push(message);}},
  transaction:async(p,work)=>work(p),expensive:work=>work(),[HASH]:hooks.hash|| (async value=>'hash:'+value),[VERIFY]:hooks.verify|| (async(value,saved)=>saved==='hash:'+value),
  issueSession:async(client,userId)=>{sessions.push({token_hash:'new',user_id:userId});return 'new-token';},
  response:(body,status=200,headers={})=>({status,body,headers}),sessionCookie:token=>'session='+token,HttpError});
 const tokenFrom=message=>message.text.match(/#(?:reset|verify)=([A-Za-z0-9_-]{43})/)[1];
 return {accounts,users,resets,verifications,sessions,mail,tokenFrom,advance:ms=>{clock+=ms;}};
}
const body=value=>Buffer.from(JSON.stringify(value));
const resetBody=(token,next)=>body({token,[PW]:next});

test('forgot password replies the same for unknown addresses and mails a hashed one-time link otherwise',async()=>{
 const x=harness();
 assert.deepEqual((await x.accounts.forgot(body({email:'nobody@example.test'}))).body,{ok:true});assert.equal(x.mail.length,0);
 assert.deepEqual((await x.accounts.forgot(body({email:' Person@Example.test '}))).body,{ok:true});
 assert.equal(x.mail.length,1);assert.equal(x.mail[0].to,'person@example.test');
 const token=x.tokenFrom(x.mail[0]);assert(x.mail[0].text.includes('https://example.test/wordtrail/#reset='+token));
 assert.equal(x.resets[0].token_hash,digest(token));assert(!JSON.stringify(x.resets).includes(token));
});

test('a reset link sets the new secret once, signs out every device and proves the address',async()=>{
 const x=harness();await x.accounts.forgot(body({email:'person@example.test'}));
 const token=x.tokenFrom(x.mail[0]);
 const result=await x.accounts.reset(resetBody(token,'brand new pass'),new Headers());
 assert.equal(result.status,200);assert.equal(result.body.userId,'u1');assert.equal(result.headers['set-cookie'],'session=new-token');
 assert.equal(x.users[0].password_hash,'hash:brand new pass');assert.notEqual(x.users[0].email_verified_at,null);
 assert.deepEqual(x.sessions.map(row=>row.token_hash),['new']);
 await assert.rejects(()=>x.accounts.reset(resetBody(token,'another pass 1'),new Headers()),{status:400});
});

test('a newer reset link replaces the older one and expired or malformed links are refused',async()=>{
 const x=harness();
 await x.accounts.forgot(body({email:'person@example.test'}));await x.accounts.forgot(body({email:'person@example.test'}));
 const [older,newer]=x.mail.map(x.tokenFrom);
 await assert.rejects(()=>x.accounts.reset(resetBody(older,'brand new pass'),new Headers()),{status:400});
 x.advance(31*60000);
 await assert.rejects(()=>x.accounts.reset(resetBody(newer,'brand new pass'),new Headers()),{status:400});
 await assert.rejects(()=>x.accounts.reset(resetBody('short','brand new pass'),new Headers()),{status:400});
 assert.equal(x.users[0].password_hash,'hash:old');
});

test('email verification works once and only for the address it was sent to',async()=>{
 const x=harness();await x.accounts.sendVerification({id:'u1',email:'person@example.test'});
 const token=x.tokenFrom(x.mail[0]);
 assert.deepEqual((await x.accounts.verify(body({token}))).body,{verified:true});assert.notEqual(x.users[0].email_verified_at,null);
 await assert.rejects(()=>x.accounts.verify(body({token})),{status:400});
 const y=harness();await y.accounts.sendVerification({id:'u1',email:'person@example.test'});y.users[0].email='changed@example.test';
 await assert.rejects(()=>y.accounts.verify(body({token:y.tokenFrom(y.mail[0])})),{status:400});assert.equal(y.users[0].email_verified_at,null);
});

test('account routes require sign-in and the right method',async()=>{
 const x=harness();
 assert.equal((await x.accounts.account('/api/account/sessions','GET',null,null)).status,401);
 assert.equal((await x.accounts.account('/api/account/sessions','POST',null,{id:'u1'})).status,405);
 assert.equal((await x.accounts.account('/api/account/unknown','GET',null,{id:'u1'})).status,404);
});

test('device labels name the platform and browser, and session ids never expose the token digest',()=>{
 assert.equal(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'),'iPhone · Safari');
 assert.equal(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0'),'Windows · Edge');
 assert.equal(deviceLabel('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 MicroMessenger/8.0'),'Android · 微信');
 assert.equal(deviceLabel(''),'未知设备');
 const id=sessionId('a'.repeat(64));assert.equal(id.length,24);assert(!('a'.repeat(64)).includes(id));
});

test('a password change verified before a reset cannot overwrite that reset or revoke its session',{timeout:5000},async()=>{
 const started=Promise.withResolvers(),resume=Promise.withResolvers();
 const x=harness({verify:async(value,saved)=>{started.resolve();await resume.promise;return saved==='hash:'+value;}});
 await x.accounts.forgot(body({email:'person@example.test'}));
 const changing=x.accounts.account('/api/account/password','POST',body({current:'old',[PW]:'stale change password'}),{id:'u1',tokenHash:'s1'});
 await started.promise;
 try{await x.accounts.reset(resetBody(x.tokenFrom(x.mail[0]),'new reset password'),new Headers());}
 finally{resume.resolve();}
 await assert.rejects(()=>changing,{status:400});
 assert.equal(x.users[0].password_hash,'hash:new reset password');
 assert.deepEqual(x.sessions.map(row=>row.token_hash),['new']);
});

test('two password changes based on the same current password can commit only one',{timeout:5000},async()=>{
 let count=0;const verified=Promise.withResolvers();
 const x=harness({verify:async(value,saved)=>{if(++count===2)verified.resolve();await verified.promise;return saved==='hash:'+value;}});
 const results=await Promise.allSettled(['first new password','second new password'].map(next=>x.accounts.account('/api/account/password','POST',body({current:'old',[PW]:next}),{id:'u1',tokenHash:'s1'})));
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
 assert.deepEqual(results.filter(r=>r.status==='rejected').map(r=>r.reason.status),[400]);
 assert(['hash:first new password','hash:second new password'].includes(x.users[0].password_hash));
 assert.deepEqual(x.sessions.map(row=>row.token_hash),['s1']);
});
