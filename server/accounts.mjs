// T20 account flows for the native server: password reset, email verification,
// password change and the list of signed-in devices.
import {randomBytes,createHash} from 'node:crypto';
import {resetMail,verifyMail} from './mail.mjs';

const MINUTE=60000,HOUR=60*MINUTE,RESET_MS=30*MINUTE,VERIFY_MS=7*24*HOUR;
const hashOf=value=>createHash('sha256').update(value).digest('hex');
// Devices are named by a digest of the session digest, never the token or its hash.
export const sessionId=tokenHash=>hashOf('session:'+tokenHash).slice(0,24);
const validToken=token=>typeof token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(token);

export function deviceLabel(ua){
 ua=String(ua||'');if(!ua)return '未知设备';
 const os=/iPhone/.test(ua)?'iPhone':/iPad/.test(ua)?'iPad':/Android/.test(ua)?'Android':/Windows/.test(ua)?'Windows':/Macintosh|Mac OS X/.test(ua)?'Mac':/Linux/.test(ua)?'Linux':'';
 const browser=/MicroMessenger/.test(ua)?'微信':/Edg\//.test(ua)?'Edge':/OPR\/|Opera/.test(ua)?'Opera':/Firefox\/|FxiOS/.test(ua)?'Firefox':/Chrome\/|CriOS/.test(ua)?'Chrome':/Safari\//.test(ua)?'Safari':'';
 return [os,browser].filter(Boolean).join(' · ')||'其他设备';
}

export function createAccounts({pool,config,now,limiter,mailer,transaction,expensive,hashPassword,verifyPassword,issueSession,retirePreviousSession,response,sessionCookie,HttpError}){
 const link=(kind,token)=>config.origin+config.basePath+'/#'+kind+'='+token;
 const fresh=()=>randomBytes(32).toString('base64url');
 function limit(key,count,windowMs){if(limiter.take(key,count,windowMs))throw new HttpError(429,'尝试次数较多，请稍后重试');}
 function json(body){
  let data;try{data=JSON.parse(Buffer.from(body||'').toString('utf8'));}catch{throw new HttpError(400,'请求格式无效');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw new HttpError(400,'请求格式无效');return data;
 }
 function password(value){if(typeof value!=='string'||value.length<8||value.length>128||Buffer.byteLength(value,'utf8')>512)throw new HttpError(400,'密码需为8至128位');return value;}
 function email(value){const v=typeof value==='string'?value.trim().toLowerCase():'';if(!v||v.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)||v.includes('\0'))throw new HttpError(400,'请填写有效邮箱');return v;}
 // Mail is sent in the background: the reply never waits for, or reveals, delivery.
 function deliver(message){try{void Promise.resolve(mailer.send(message)).catch(()=>{});}catch{}}

 async function sendVerification(user){
  const token=fresh(),time=now();
  await pool.query('DELETE FROM email_verifications WHERE user_id=$1 AND (used_at IS NOT NULL OR expires_at<=$2)',[user.id,time]);
  await pool.query('INSERT INTO email_verifications (token_hash,user_id,email,created_at,expires_at) VALUES ($1,$2,$3,$4,$5)',[hashOf(token),user.id,user.email,time,time+VERIFY_MS]);
  deliver({to:user.email,...verifyMail(link('verify',token))});
 }

 // Same reply whether or not the address has an account.
 async function forgot(body){
  const address=email(json(body).email);
  limit('forgot:'+hashOf(address),3,HOUR);
  const user=(await pool.query('SELECT id,email FROM wordtrail_users WHERE email=$1',[address])).rows[0];
  if(user){
   const token=fresh(),time=now();
   const created=await transaction(pool,async client=>{
    // Match reset's account-before-link order, including the INSERT foreign key.
    if(!(await client.query('SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE',[user.id])).rows.length)return false;
    await client.query('DELETE FROM password_resets WHERE user_id=$1 AND expires_at<=$2',[user.id,time]);
    // A new link replaces any older one that has not been used.
    await client.query('UPDATE password_resets SET used_at=$1 WHERE user_id=$2 AND used_at IS NULL',[time,user.id]);
    await client.query('INSERT INTO password_resets (token_hash,user_id,created_at,expires_at) VALUES ($1,$2,$3,$4)',[hashOf(token),user.id,time,time+RESET_MS]);
    return true;
   });
   if(created)deliver({to:user.email,...resetMail(link('reset',token))});
  }
  return response({ok:true});
 }

 async function reset(body,headers){
  const data=json(body),invalid=()=>new HttpError(400,'链接无效或已过期，请重新申请');
  if(!validToken(data.token))throw invalid();
  const next=password(data.password),digest=hashOf(data.token);
  // Check the link before spending a password hash on it.
  const candidate=(await pool.query('SELECT user_id FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at>$2',[digest,now()])).rows[0];
  if(!candidate)throw invalid();
  const passwordHash=await expensive(()=>hashPassword(next)),time=now();
  const result=await transaction(pool,async client=>{
   // Every credential writer locks the account before reset/session rows.
   if(!(await client.query('SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE',[candidate.user_id])).rows.length)return null;
   // Marking the link used and reading its account is one statement, so a link works once.
   const row=(await client.query('UPDATE password_resets SET used_at=$1 WHERE token_hash=$2 AND used_at IS NULL AND expires_at>$1 RETURNING user_id',[time,digest])).rows[0];
   if(!row)return null;
   // The link arrived by mail, which also proves the address.
   const user=(await client.query('UPDATE wordtrail_users SET password_hash=$1,email_verified_at=COALESCE(email_verified_at,$2) WHERE id=$3 RETURNING id,email',[passwordHash,time,row.user_id])).rows[0];
   await client.query('DELETE FROM wordtrail_sessions WHERE user_id=$1',[user.id]);
   return {user,token:await issueSession(client,user.id,headers)};
  });
  if(!result)throw invalid();
  await retirePreviousSession?.(headers,result.user.id);
  return response({signedIn:true,userId:result.user.id,email:result.user.email},200,{'set-cookie':sessionCookie(result.token,config.basePath)});
 }

 async function verify(body){
  const data=json(body),invalid=()=>new HttpError(400,'验证链接无效或已过期');
  if(!validToken(data.token))throw invalid();
  const time=now();
  const row=(await pool.query('UPDATE email_verifications SET used_at=$1 WHERE token_hash=$2 AND used_at IS NULL AND expires_at>$1 RETURNING user_id,email',[time,hashOf(data.token)])).rows[0];
  if(!row)throw invalid();
  // A link sent to an address the account no longer uses verifies nothing.
  const updated=await pool.query('UPDATE wordtrail_users SET email_verified_at=COALESCE(email_verified_at,$1) WHERE id=$2 AND email=$3',[time,row.user_id,row.email]);
  if(!updated.rowCount)throw invalid();
  return response({verified:true});
 }

 const ROUTES={'/api/account/verify-email':'POST','/api/account/password':'POST','/api/account/sessions':'GET','/api/account/sessions/revoke':'POST'};
 async function account(path,method,body,user){
  if(!ROUTES[path])return response({error:'接口不存在'},404);
  if(method!==ROUTES[path])return response({error:'请求方法无效'},405,{allow:ROUTES[path]});
  if(!user)return response({error:'请先登录'},401);
  if(path==='/api/account/verify-email'){
   if(user.emailVerified)return response({sent:false,verified:true});
   limit('verify:'+user.id,3,HOUR);await sendVerification(user);return response({sent:true,verified:false});
  }
  if(path==='/api/account/password'){
   const data=json(body);limit('password:'+user.id,10,15*MINUTE);
   if(typeof data.current!=='string'||!data.current)throw new HttpError(400,'请输入当前密码');
   const next=password(data.password);
   if(next===data.current)throw new HttpError(400,'新密码不能与当前密码相同');
   const saved=(await pool.query('SELECT password_hash FROM wordtrail_users WHERE id=$1',[user.id])).rows[0];
   if(!await expensive(()=>verifyPassword(data.current,saved?.password_hash)))throw new HttpError(400,'当前密码不正确');
   const passwordHash=await expensive(()=>hashPassword(next));
   // This device stays signed in; every other one must sign in again.
   const signedOut=await transaction(pool,async client=>{
    // PostgreSQL locks the account and rechecks this condition after any
    // concurrent writer commits. Stale verification cannot overwrite a reset.
    const updated=await client.query('UPDATE wordtrail_users SET password_hash=$1 WHERE id=$2 AND password_hash=$3 RETURNING id',[passwordHash,user.id,saved.password_hash]);
    if(!updated.rows.length)throw new HttpError(400,'当前密码不正确');
    return (await client.query('DELETE FROM wordtrail_sessions WHERE user_id=$1 AND token_hash<>$2',[user.id,user.tokenHash])).rowCount;
   });
   return response({ok:true,signedOut});
  }
  const rows=(await pool.query('SELECT token_hash,user_agent,created_at,last_seen_at FROM wordtrail_sessions WHERE user_id=$1 AND expires_at>$2',[user.id,now()])).rows;
  if(path==='/api/account/sessions'){
   const sessions=rows.map(row=>({id:sessionId(row.token_hash),device:deviceLabel(row.user_agent),createdAt:Number(row.created_at),lastSeenAt:Number(row.last_seen_at??row.created_at),current:row.token_hash===user.tokenHash}))
    .sort((a,b)=>Number(b.current)-Number(a.current)||b.lastSeenAt-a.lastSeenAt);
   return response({sessions});
  }
  const data=json(body),target=rows.find(row=>typeof data.id==='string'&&sessionId(row.token_hash)===data.id);
  if(!target)return response({error:'该设备已经退出'},404);
  await pool.query('DELETE FROM wordtrail_sessions WHERE token_hash=$1 AND user_id=$2',[target.token_hash,user.id]);
  const current=target.token_hash===user.tokenHash;
  return response({ok:true,current},200,current?{'set-cookie':sessionCookie('',config.basePath,true)}:{});
 }
 return {forgot,reset,verify,sendVerification,account};
}
