import http from 'node:http';
import fs from 'node:fs/promises';
import {isIP} from 'node:net';
import {randomBytes,randomUUID,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';
import {api} from './api.mjs';
import {createPostgresDatabase,createPostgresPool,transaction} from './postgres.mjs';
import {createAccounts} from './accounts.mjs';
import {createMailer} from './mail.mjs';
import {createEntitlements} from './entitlements.mjs';
import {createMetricsApi} from './metrics.mjs';

const deriveKey=promisify(scrypt),BODY_LIMIT=2000000,SESSION_SECONDS=30*24*60*60,COOKIE='wordtrail_session';
const SCRYPT={N:32768,r:8,p:1,maxmem:64*1024*1024};
const tokenHash=token=>createHash('sha256').update(token).digest('hex');
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}

export function nativeConfig(env=process.env){
 if(!env.APP_ORIGIN)throw new Error('APP_ORIGIN is required');
 const url=new URL(env.APP_ORIGIN);
 if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('APP_ORIGIN must be an HTTP origin');
 const basePath=(env.APP_BASE_PATH||'/wordtrail').replace(/\/$/,'');
 if(!/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(basePath))throw new Error('APP_BASE_PATH must be a dedicated path');
 const port=Number(env.PORT||3101);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT is invalid');
 return {origin:url.origin,basePath,host:env.HOST||'127.0.0.1',port};
}

export async function hashPassword(password){
 const salt=randomBytes(16),key=await deriveKey(password,salt,64,SCRYPT);
 return 'scrypt-v1$32768$8$1$'+salt.toString('hex')+'$'+key.toString('hex');
}

export async function verifyPassword(password,encoded){
 const match=/^scrypt-v1\$32768\$8\$1\$([a-f0-9]{32})\$([a-f0-9]{128})$/.exec(String(encoded||''));
 // Missing users take the same expensive path as a known account.
 const salt=match?Buffer.from(match[1],'hex'):Buffer.alloc(16),expected=match?Buffer.from(match[2],'hex'):Buffer.alloc(64);
 const actual=await deriveKey(password,salt,64,SCRYPT);
 return timingSafeEqual(actual,expected)&&!!match;
}

export function createRateLimiter({now=Date.now,maxEntries=10000}={}){
 const buckets=new Map();
 return {take(key,limit,windowMs){
  const time=now();let bucket=buckets.get(key);
  if(!bucket||bucket.until<=time){
   if(buckets.size>=maxEntries){for(const [entry,value] of buckets)if(value.until<=time)buckets.delete(entry);if(buckets.size>=maxEntries&&!bucket)return 60;}
   bucket={count:0,until:time+windowMs};buckets.set(key,bucket);
  }
  if(bucket.count>=limit)return Math.max(1,Math.ceil((bucket.until-time)/1000));bucket.count++;return 0;
 }};
}

function response(data,status=200,headers={}){return Response.json(data,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin',...headers}});}
function sessionCookie(token,basePath,clear=false){return COOKIE+'='+token+'; Path='+basePath+'; HttpOnly; Secure; SameSite=Lax; Max-Age='+(clear?0:SESSION_SECONDS);}
// T24: native clients send the same session token as `Authorization: Bearer`.
// When an Authorization header uses the Bearer scheme it is the only credential considered, so a malformed one never falls back to a cookie.
function readToken(headers){
 const auth=headers.get('authorization');
 if(auth!==null&&/^bearer\s/i.test(auth)){const found=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth);return found?found[1]:null;}
 const values=(headers.get('cookie')||'').split(';').map(value=>value.trim()).filter(value=>value.startsWith(COOKIE+'='));
 if(values.length!==1)return null;const token=values[0].slice(COOKIE.length+1);return /^[A-Za-z0-9_-]{43}$/.test(token)?token:null;
}
function remoteIP(request,address){
 // Only the loopback reverse proxy may supply the address used for throttling.
 const forwarded=request.headers.get('x-real-ip');
 if(['127.0.0.1','::1','::ffff:127.0.0.1'].includes(address)&&isIP(forwarded||''))return forwarded;
 return isIP(address||'')?address:'unknown';
}
async function limitedBody(request){
 const length=Number(request.headers.get('content-length'));if(length>BODY_LIMIT)throw new HttpError(413,'请求过大');
 if(!request.body)return Buffer.alloc(0);
 const chunks=[];let size=0;const reader=request.body.getReader();
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>BODY_LIMIT){await reader.cancel().catch(()=>{});throw new HttpError(413,'请求过大');}chunks.push(Buffer.from(value));}}
 finally{reader.releaseLock();}
 return Buffer.concat(chunks,size);
}
function credentials(body){
 let data;try{data=JSON.parse(body.toString('utf8'));}catch{throw new HttpError(400,'请填写邮箱和密码');}
 if(!data||typeof data!=='object'||Array.isArray(data)||typeof data.email!=='string'||typeof data.password!=='string')throw new HttpError(400,'请填写邮箱和密码');
 const email=data.email.trim().toLowerCase(),password=data.password;
 if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.includes('\0'))throw new HttpError(400,'请填写有效邮箱');
 if(password.length<8||password.length>128||Buffer.byteLength(password,'utf8')>512)throw new HttpError(400,'密码需为8至128位');
 return {email,password};
}
function identityHeaders(headers){
 const clean=new Headers(headers);
 for(const key of [...clean.keys()])if(/^(?:oai-authenticated-|x-authenticated-|x-forwarded-user$|x-user-id$|remote-user$)/i.test(key))clean.delete(key);
 return clean;
}

export function createNativeApp({pool,catalog,assets={},config=nativeConfig(),now=Date.now,limiter=createRateLimiter({now}),mailer=createMailer({now}),log=line=>console.log(line),random=Math.random,clientErrorSampleRate=Number.isFinite(Number(process.env.CLIENT_ERROR_SAMPLE_RATE))?Math.min(1,Math.max(0,Number(process.env.CLIENT_ERROR_SAMPLE_RATE))):0.2}){
 const DB=createPostgresDatabase(pool);let activeHashes=0;
 async function expensive(work){if(activeHashes>=4)throw new HttpError(429,'请求较多，请稍后重试');activeHashes++;try{return await work();}finally{activeHashes--;}}
 async function account(headers){
  const token=readToken(headers);if(!token)return null;
  const digest=tokenHash(token),time=now();
  const row=(await pool.query('SELECT u.id,u.email,u.email_verified_at,u.role,s.last_seen_at FROM wordtrail_sessions s JOIN wordtrail_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>$2',[digest,time])).rows[0];
  if(!row)return null;
  // The device list's "last active" time is refreshed at most every five minutes.
  if(row.last_seen_at==null||Number(row.last_seen_at)<time-5*60000)await pool.query('UPDATE wordtrail_sessions SET last_seen_at=$1 WHERE token_hash=$2',[time,digest]);
  return {id:row.id,email:row.email,emailVerified:row.email_verified_at!=null,role:row.role||'user',tokenHash:digest};
 }
 async function issueSession(client,userId,headers){
  // Callers hold this account's row lock. Keep all session writes under it
  // scoped to the same account, including rotation and expired-session cleanup.
  const old=readToken(headers);if(old)await client.query('DELETE FROM wordtrail_sessions WHERE token_hash=$1 AND user_id=$2',[tokenHash(old),userId]);
  const token=randomBytes(32).toString('base64url'),time=now(),userAgent=String(headers.get('user-agent')||'').slice(0,300);
  await client.query('DELETE FROM wordtrail_sessions WHERE expires_at<=$1 AND user_id=$2',[time,userId]);
  await client.query('INSERT INTO wordtrail_sessions (token_hash,user_id,created_at,expires_at,user_agent,last_seen_at) VALUES ($1,$2,$3,$4,$5,$3)',[tokenHash(token),userId,time,time+SESSION_SECONDS*1000,userAgent]);
  return token;
 }
 async function retirePreviousSession(headers,userId){
  // Switching accounts still revokes the supplied old token, after releasing
  // the new account lock. Failure cannot undo an already committed sign-in.
  const old=readToken(headers);
  if(old)try{await pool.query('DELETE FROM wordtrail_sessions WHERE token_hash=$1 AND user_id<>$2',[tokenHash(old),userId]);}catch{}
 }
 // T21: logs identify a user only by this truncated digest, never the raw account id.
 const userIdHash=id=>createHash('sha256').update('uid:'+id).digest('hex').slice(0,16);
 async function recordClientError(body,headers){
  let data;try{data=JSON.parse(body.toString('utf8'));}catch{return response({ok:true});}
  if(!data||typeof data!=='object'||Array.isArray(data)||typeof data.message!=='string'||!data.message.trim())return response({ok:true});
  // Sampled: most reports are dropped before storage, but every request is still acknowledged.
  if(random()<clientErrorSampleRate){
   const path=typeof data.path==='string'?data.path.slice(0,300):null,stack=typeof data.stack==='string'?data.stack.slice(0,4000):null;
   try{await pool.query('INSERT INTO client_errors (created_at,message,stack,path,user_agent) VALUES ($1,$2,$3,$4,$5)',[now(),data.message.slice(0,500),stack,path,String(headers.get('user-agent')||'').slice(0,300)]);}catch{}
  }
  return response({ok:true});
 }
 const accounts=createAccounts({pool,config,now,limiter,mailer,transaction,expensive,hashPassword,verifyPassword,issueSession,retirePreviousSession,response,sessionCookie,HttpError});
 const entitlements=createEntitlements({pool,transaction,now,limiter,response,HttpError,catalog}),metricsApi=createMetricsApi({pool,response,now});
 // T24: a native client asks for the session token in the reply body instead of a cookie.
 async function withBearerToken(result){
  const match=new RegExp('^'+COOKIE+'=([A-Za-z0-9_-]{43});').exec(result.headers.get('set-cookie')||'');
  const headers=new Headers(result.headers);headers.delete('set-cookie');
  if(!match||!(result.headers.get('content-type')||'').includes('json'))return new Response(result.body,{status:result.status,headers});
  let data;try{data=await result.json();}catch{return new Response(null,{status:result.status,headers});}
  return new Response(JSON.stringify({...data,token:match[1],expiresIn:SESSION_SECONDS}),{status:result.status,headers});
 }
 return async function handle(request,{remoteAddress='unknown'}={}){
  // A custom header cannot be added by a cross-site page without a CORS grant, which this server never gives.
  const reqId=randomUUID(),start=now(),nativeClient=request.headers.get('x-wordtrail-client')==='native';let userHash=null;
  let result=await (async()=>{
   try{
    const url=new URL(request.url),base=config.basePath;
    if(url.origin!==config.origin)return response({error:'请求地址无效'},400);
    if(url.pathname===base)return new Response(null,{status:308,headers:{location:base+'/'+url.search,'cache-control':'no-store'}});
    if(!url.pathname.startsWith(base+'/'))return response({error:'页面不存在'},404);
    const path=url.pathname.slice(base.length);
    if(!path.startsWith('/api/')){
     if(!['GET','HEAD'].includes(request.method))return response({error:'请求方法无效'},405,{allow:'GET, HEAD'});
     const asset=assets[path];if(!asset)return response({error:'页面不存在'},404);
     // Catalog shard names carry their content hash, so their content never changes.
     const immutable=/^\/catalog\/[A-Za-z0-9_-]+\.[a-f0-9]{16}\.json$/.test(path);
     return new Response(request.method==='HEAD'?null:asset.body,{headers:{'content-type':asset.type,'cache-control':immutable?'public,max-age=31536000,immutable':'no-cache','x-content-type-options':'nosniff','referrer-policy':'same-origin','x-frame-options':'DENY','permissions-policy':'camera=(), microphone=(), geolocation=()',...path==='/sw.js'?{'service-worker-allowed':base+'/'}:{}}});
    }
    const address=remoteIP(request,remoteAddress),retry=limiter.take('api:'+address,300,60000);
    if(retry)return response({error:'请求较多，请稍后重试'},429,{'retry-after':String(retry)});
    const unsafe=!['GET','HEAD','OPTIONS'].includes(request.method);
    if(unsafe&&!nativeClient&&(request.headers.get('origin')!==config.origin||request.headers.get('sec-fetch-site')==='cross-site'))return response({error:'请求来源无效'},403);
    if(path==='/api/health'){
     if(request.method!=='GET')return response({error:'请求方法无效'},405,{allow:'GET'});
     await pool.query('SELECT 1');return response({ok:true});
    }
    const headers=identityHeaders(request.headers),body=unsafe?await limitedBody(request):null;
    if(path==='/api/client-error'){
     if(request.method!=='POST')return response({error:'请求方法无效'},405,{allow:'POST'});
     const errorRetry=limiter.take('clienterror:'+address,20,10*60000);
     if(errorRetry)return response({error:'请求较多，请稍后重试'},429,{'retry-after':String(errorRetry)});
     return await recordClientError(body,headers);
    }
    if(path.startsWith('/api/auth/')){
     if(!['/api/auth/register','/api/auth/login','/api/auth/logout','/api/auth/forgot','/api/auth/reset','/api/auth/verify'].includes(path))return response({error:'接口不存在'},404);
     if(request.method!=='POST')return response({error:'请求方法无效'},405,{allow:'POST'});
     if(path==='/api/auth/logout'){
      const token=readToken(headers);if(token)await pool.query('DELETE FROM wordtrail_sessions WHERE token_hash=$1',[tokenHash(token)]);
      return response({signedIn:false,userId:null},200,{'set-cookie':sessionCookie('',base,true)});
     }
     const authRetry=limiter.take('auth:'+address,40,15*60000);if(authRetry)return response({error:'尝试次数较多，请稍后重试'},429,{'retry-after':String(authRetry)});
     if(path==='/api/auth/forgot')return await accounts.forgot(body);
     if(path==='/api/auth/reset')return await accounts.reset(body,headers);
     if(path==='/api/auth/verify')return await accounts.verify(body);
     const {email,password}=credentials(body),emailRetry=limiter.take('email:'+tokenHash(email),10,15*60000);
     if(emailRetry)return response({error:'尝试次数较多，请稍后重试'},429,{'retry-after':String(emailRetry)});
     if(path==='/api/auth/register'){
      const passwordHash=await expensive(()=>hashPassword(password)),userId=randomUUID();let token;
      try{token=await transaction(pool,async client=>{await client.query('INSERT INTO wordtrail_users (id,email,password_hash,created_at) VALUES ($1,$2,$3,$4)',[userId,email,passwordHash,now()]);return issueSession(client,userId,headers);});}
      catch(error){if(error.code==='23505')return response({error:'此邮箱已注册，请登录'},409);throw error;}
      await retirePreviousSession(headers,userId);
      // Verification never blocks sign-up or learning.
      await accounts.sendVerification({id:userId,email}).catch(()=>{});
      return response({signedIn:true,userId,email},201,{'set-cookie':sessionCookie(token,base)});
     }
     const user=(await pool.query('SELECT id,email,password_hash FROM wordtrail_users WHERE email=$1',[email])).rows[0];
     const valid=await expensive(()=>verifyPassword(password,user?.password_hash));
     if(!user||!valid)return response({error:'邮箱或密码不正确'},401);
     // Scrypt runs without a lock. Recheck the verified hash while holding the
     // account lock shared with password changes/resets, through session issue.
     const token=await transaction(pool,async client=>{
      const current=(await client.query('SELECT password_hash FROM wordtrail_users WHERE id=$1 FOR UPDATE',[user.id])).rows[0];
      if(current?.password_hash!==user.password_hash)return null;
      return issueSession(client,user.id,headers);
     });
     if(!token)return response({error:'邮箱或密码不正确'},401);
     await retirePreviousSession(headers,user.id);
     return response({signedIn:true,userId:user.id,email:user.email},200,{'set-cookie':sessionCookie(token,base)});
    }
    const user=await account(headers);
    userHash=user?userIdHash(user.id):null;
    if(path==='/api/metrics')return await metricsApi.route(request.method,user,url);
    if(path==='/api/entitlements'||path==='/api/redeem')return await entitlements.route(path,request.method,body,user);
    if(path.startsWith('/api/account/'))return await accounts.account(path,request.method,body,user);
    if(user)headers.set('oai-authenticated-user-id',user.id);
    const internal=new URL(request.url);internal.pathname=path;
    const result=await api(new Request(internal,{method:request.method,headers,...body!==null?{body}: {}}),{DB,entitlements:id=>entitlements.list(id)},catalog);
    if(path==='/api/session'&&result.ok){const data=await result.json();return response({...data,email:user?.email||null,emailVerified:!!user?.emailVerified,role:user?.role||'user',entitlements:user?await entitlements.list(user.id):[]});}
    return result;
   }catch(error){
    if(error instanceof HttpError)return response({error:error.message},error.status,error.status===429?{'retry-after':'60'}:{});
    return response({error:'服务暂时不可用，已保存的学习记录会在恢复后继续同步'},503);
   }
  })();
  if(nativeClient&&result.headers.has('set-cookie'))result=await withBearerToken(result);
  result.headers.set('x-request-id',reqId);
  log(JSON.stringify({level:result.status>=500?'error':'info',event:'request',reqId,method:request.method,path:new URL(request.url).pathname,status:result.status,ms:now()-start,userHash}));
  return result;
 };
}

function nodeBody(request){
 return new Promise((resolve,reject)=>{
  const chunks=[];let size=0,over=false,settled=false;
  // An over-limit body is still drained to its end instead of abandoned: Node
  // resets the TCP connection (ECONNRESET for the client) if it is closed
  // while bytes the client is still sending sit unread in the socket buffer.
  const finish=()=>{if(settled)return;settled=true;if(over)reject(new HttpError(413,'请求过大'));else resolve(Buffer.concat(chunks,size));};
  request.on('data',chunk=>{size+=chunk.length;if(size>BODY_LIMIT){over=true;return;}chunks.push(chunk);});
  request.once('end',finish);
  request.once('error',()=>{if(settled)return;settled=true;reject(new HttpError(400,'请求数据不完整'));});
  request.once('aborted',()=>{if(settled)return;settled=true;reject(new HttpError(400,'请求数据不完整'));});
 });
}

export function createNativeServer(handle,config){
 const server=http.createServer({maxHeaderSize:16384},async(req,res)=>{
  let result;
  try{
   if(!req.url?.startsWith('/')||req.url.startsWith('//'))throw new HttpError(400,'请求地址无效');
   const headers=new Headers();for(const [key,value] of Object.entries(req.headers))if(value!==undefined)headers.set(key,Array.isArray(value)?value.join(','):value);
   // The size cap is enforced by nodeBody as bytes actually arrive (it drains
   // the rest before rejecting), not from the declared content-length header,
   // so a request is never abandoned half-read.
   const body=['GET','HEAD'].includes(req.method)?undefined:await nodeBody(req);
   result=await handle(new Request(config.origin+req.url,{method:req.method,headers,...body!==undefined?{body}: {}}),{remoteAddress:req.socket.remoteAddress});
  }catch(error){result=response({error:error instanceof HttpError?error.message:'服务暂时不可用'},error instanceof HttpError?error.status:503);}
  if(res.destroyed)return;
  res.writeHead(result.status,{...Object.fromEntries(result.headers),...result.status===413?{connection:'close'}:{}});
  res.end(Buffer.from(await result.arrayBuffer()));
 });
 server.requestTimeout=30000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.setTimeout(15000,socket=>socket.destroy());
 server.on('clientError',(_,socket)=>{if(socket.writable)socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');});
 return server;
}

export async function loadNativeAssets(directory=new URL('../dist/public/',import.meta.url)){
 const types={'index.html':'text/html; charset=utf-8','app.js':'text/javascript; charset=utf-8','style.css':'text/css; charset=utf-8','vendor.js':'text/javascript; charset=utf-8','vendor.css':'text/css; charset=utf-8','icon.svg':'image/svg+xml','manifest.webmanifest':'application/manifest+json','sw.js':'text/javascript; charset=utf-8'};
 // T11 catalog index and hashed word shards live in catalog/.
 let catalogFiles=[];try{catalogFiles=(await fs.readdir(new URL('catalog/',directory))).filter(name=>/^[A-Za-z0-9_-]+(?:\.[a-f0-9]{16})?\.json$/.test(name)).map(name=>'catalog/'+name);}catch{}
 for(const file of catalogFiles)types[file]='application/json; charset=utf-8';
 return Object.fromEntries(await Promise.all(Object.entries(types).map(async([file,type])=>[file==='index.html'?'/':'/'+file,{body:await fs.readFile(new URL(file,directory),'utf8'),type}])));
}

export async function startNative(env=process.env){
 const config=nativeConfig(env),pool=await createPostgresPool(env.DATABASE_URL);
 try{
  // Migrations are an explicit deployment step, never a request/startup side effect.
  await pool.query('SELECT id FROM wordtrail_users LIMIT 0');await pool.query('SELECT user_id FROM learning_drafts LIMIT 0');
  await pool.query('SELECT token_hash FROM password_resets LIMIT 0');await pool.query('SELECT user_agent,last_seen_at FROM wordtrail_sessions LIMIT 0');
  await pool.query('SELECT role FROM wordtrail_users LIMIT 0');await pool.query('SELECT day FROM daily_metrics LIMIT 0');await pool.query('SELECT code_hash FROM redeem_codes LIMIT 0');await pool.query('SELECT id FROM entitlements LIMIT 0');
  // Invalid SMTP settings stop startup instead of silently dropping mail.
  const mailer=createMailer({env});
  const [assets,catalog]=await Promise.all([loadNativeAssets(),fs.readFile(new URL('../content/catalog.json',import.meta.url),'utf8').then(JSON.parse)]);
  const server=createNativeServer(createNativeApp({pool,catalog,assets,config,mailer}),config);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(config.port,config.host,resolve);});
  let closing=false;
  const close=async()=>{if(closing)return;closing=true;const force=setTimeout(()=>server.closeAllConnections(),5000);force.unref();await new Promise(resolve=>server.close(resolve));clearTimeout(force);await pool.end();};
  return {server,pool,config,close};
 }catch(error){await pool.end();throw error;}
}

const invokedPath=process.argv[1]?await fs.realpath(process.argv[1]).catch(()=>null):null;
if(invokedPath&&import.meta.url===pathToFileURL(invokedPath).href){
 try{const app=await startNative();console.log('Wordtrail server ready');for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>{void app.close().catch(()=>{process.exitCode=1;});});}
 catch{console.error('Wordtrail startup failed; verify configuration, database migrations, and built assets.');process.exitCode=1;}
}
