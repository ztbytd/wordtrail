import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {bookAccess,unitAccessible} from '../shared/entitlements.mjs';
import {createEntitlements,generateCodes,hashCode,isCodeShape,normalizeCode,newCode} from '../server/entitlements.mjs';
import {summarizeDay,withRates,shiftDay} from '../server/metrics.mjs';
import {daysToCompute} from '../scripts/compute-metrics.mjs';
import {parseArgs} from '../scripts/redeem-codes.mjs';
import {checkShared} from '../scripts/check-shared-imports.mjs';
import {createNativeApp,nativeConfig,hashPassword} from '../server/native.mjs';
import {catalog} from '../scripts/validate-content.mjs';

const DAY=86400000;
class HttpError extends Error{constructor(status,message){super(message);this.status=status;}}
const reply=(body,status=200,headers={})=>({status,body,headers});

// ---- T23 access decisions -------------------------------------------------
const premium={id:'p',access:'premium',units:[{},{},{}]};
test('free books are open; premium books open only their first unit until entitled',()=>{
 assert.equal(bookAccess({id:'f',units:[{},{}]}).full,true);
 assert.equal(bookAccess({id:'f',access:'free',units:[{},{}]}).full,true);
 assert.equal(unitAccessible(premium,0,[],1000),true);
 assert.equal(unitAccessible(premium,1,[],1000),false);
 assert.equal(unitAccessible(premium,-1,[],1000),false);
 assert.equal(unitAccessible(premium,1.5,[],1000),false);
 assert.equal(unitAccessible(premium,2,[{bookId:'other',expiresAt:null}],1000),false);
});
test('entitlements end at their expiry and a permanent one wins',()=>{
 const now=10*DAY;
 assert.equal(unitAccessible(premium,2,[{bookId:'p',expiresAt:now+1}],now),true);
 assert.equal(unitAccessible(premium,2,[{bookId:'p',expiresAt:now}],now),false);
 assert.equal(unitAccessible(premium,2,[{bookId:'p',expiresAt:now-1}],now),false);
 assert.equal(bookAccess(premium,[{bookId:'p',expiresAt:now+5},{bookId:'p',expiresAt:null}],now).expiresAt,null);
 assert.equal(bookAccess(premium,[{bookId:'p',expiresAt:now+5},{bookId:'p',expiresAt:now+9}],now).expiresAt,now+9);
});

// ---- T23 redeem codes -----------------------------------------------------
function store(){
 let clock=1_800_000_000_000;const codes=new Map(),ents=[],locks=new Map();
 const pool={async query(sql,args=[]){
  if(sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE')return {rows:[{id:args[0]}]};
  if(sql.startsWith('INSERT INTO redeem_codes')){if(codes.has(args[0]))throw Object.assign(new Error('dup'),{code:'23505'});codes.set(args[0],{book:args[1],days:args[2],max:args[3],used:0,exp:args[5]});return {rows:[]};}
  if(sql.startsWith('SELECT id FROM entitlements WHERE user_id=$1 AND code_hash=$2'))return {rows:ents.filter(e=>e.user_id===args[0]&&e.code_hash===args[1])};
  if(sql.startsWith('UPDATE redeem_codes SET used_count')){const c=codes.get(args[0]);if(c&&c.used<c.max&&(c.exp==null||c.exp>args[1])){c.used++;return {rows:[{book_id:c.book,days:c.days}]};}return {rows:[]};}
  if(sql.startsWith('SELECT expires_at FROM entitlements WHERE user_id=$1 AND book_id=$2'))return {rows:ents.filter(e=>e.user_id===args[0]&&e.book_id===args[1]&&(e.expires_at==null||e.expires_at>args[2]))};
  if(sql.startsWith('INSERT INTO entitlements')){if(ents.some(e=>e.user_id===args[1]&&e.code_hash===args[4]))throw Object.assign(new Error('dup'),{code:'23505'});ents.push({id:args[0],user_id:args[1],book_id:args[2],source:args[3],code_hash:args[4],granted_at:args[5],expires_at:args[6]});return {rows:[]};}
  if(sql.startsWith('SELECT book_id,source,granted_at,expires_at FROM entitlements'))return {rows:ents.filter(e=>e.user_id===args[0]&&(e.expires_at==null||e.expires_at>args[1]))};
  throw new Error('Unexpected SQL: '+sql);
 }};
 const transaction=async(p,work)=>{
  let unlock;
  const client={async query(sql,args=[]){
   if(sql==='SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE'){
    const previous=locks.get(args[0])||Promise.resolve(),next=Promise.withResolvers();locks.set(args[0],next.promise);await previous;unlock=next.resolve;
   }
   return p.query(sql,args);
  }};
  try{return await work(client);}finally{unlock?.();}
 };
 const service=createEntitlements({pool,transaction,now:()=>clock,limiter:{take:()=>0},response:reply,HttpError,catalog:{books:[{id:'cet6'}]}});
 return {pool,codes,ents,service,advance:ms=>{clock+=ms;},now:()=>clock};
}
const body=value=>Buffer.from(JSON.stringify(value));

test('codes use an unambiguous alphabet, are stored only as digests and normalise on input',async()=>{
 const x=store(),[code]=await generateCodes(x.pool,{bookId:'cet6',count:1,days:30,now:x.now()});
 assert(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(code));assert(!/[01OI]/.test(code));assert(isCodeShape(code));
 assert.deepEqual([...x.codes.keys()],[hashCode(code)]);assert(!JSON.stringify([...x.codes.keys()]).includes(code.replaceAll('-','')));
 assert.equal(hashCode(code),hashCode(code.toLowerCase().replaceAll('-',' ')));
 assert.equal(isCodeShape('short'),false);assert.notEqual(newCode(),newCode());
 await assert.rejects(()=>generateCodes(x.pool,{bookId:'cet6',count:0}));await assert.rejects(()=>generateCodes(x.pool,{bookId:'cet6',days:-1}));
});

test('redeeming grants time, extends an active entitlement and refuses repeats',async()=>{
 const x=store(),[a,b]=await generateCodes(x.pool,{bookId:'cet6',count:2,days:30,now:x.now()});
 const first=await x.service.redeem({id:'u1'},body({code:a.toLowerCase()}));
 assert.equal(first.status,200);assert.equal(first.body.bookId,'cet6');assert.equal(first.body.expiresAt,x.now()+30*DAY);
 await assert.rejects(()=>x.service.redeem({id:'u1'},body({code:a})),{status:409});
 // The second code adds on top of the time that is left.
 const second=await x.service.redeem({id:'u1'},body({code:b}));assert.equal(second.body.expiresAt,x.now()+60*DAY);
 // Used up for everyone else.
 await assert.rejects(()=>x.service.redeem({id:'u2'},body({code:a})),{status:400});
 await assert.rejects(()=>x.service.redeem({id:'u2'},body({code:'AAAA-AAAA-AAAA'})),{status:400});
 await assert.rejects(()=>x.service.redeem({id:'u2'},body({code:'bad'})),{status:400});
 await assert.rejects(()=>x.service.redeem({id:'u2'},Buffer.from('nope')),{status:400});
});

test('an expired code, a permanent grant and a removed book behave',async()=>{
 const x=store(),[old]=await generateCodes(x.pool,{bookId:'cet6',expiresAt:x.now()+1000,now:x.now()});
 x.advance(2000);await assert.rejects(()=>x.service.redeem({id:'u1'},body({code:old})),{status:400});
 const [forever]=await generateCodes(x.pool,{bookId:'cet6',now:x.now()});
 assert.equal((await x.service.redeem({id:'u1'},body({code:forever}))).body.expiresAt,null);
 const [gone]=await generateCodes(x.pool,{bookId:'removed',now:x.now()});
 await assert.rejects(()=>x.service.redeem({id:'u1'},body({code:gone})),{status:400});
 assert.equal((await x.service.list('u1')).length,1);
});

test('two accounts racing for the last use of a code: exactly one wins; one account racing itself gets one grant',async()=>{
 const x=store(),[single]=await generateCodes(x.pool,{bookId:'cet6',maxUses:1,now:x.now()});
 const race=await Promise.allSettled([x.service.redeem({id:'u1'},body({code:single})),x.service.redeem({id:'u2'},body({code:single}))]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);assert.equal(x.ents.length,1);
 const [multi]=await generateCodes(x.pool,{bookId:'cet6',maxUses:5,now:x.now()});
 const same=await Promise.allSettled([x.service.redeem({id:'u3'},body({code:multi})),x.service.redeem({id:'u3'},body({code:multi}))]);
 assert.equal(same.filter(r=>r.status==='fulfilled').length,1);assert.equal(x.ents.filter(e=>e.user_id==='u3').length,1);
 assert.equal(x.codes.get(hashCode(multi)).used,1,'repeated requests consume only one use');
});

test('different time codes racing for one account add both durations, including the first grant',async()=>{
 for(const existingDays of [0,10]){
  const x=store();
  if(existingDays)x.ents.push({id:'existing',user_id:'u1',book_id:'cet6',source:'admin',expires_at:x.now()+existingDays*DAY});
  const codes=await generateCodes(x.pool,{bookId:'cet6',count:2,days:30,now:x.now()});
  const results=await Promise.all(codes.map(code=>x.service.redeem({id:'u1'},body({code}))));
  assert.deepEqual(results.map(r=>r.body.expiresAt).sort((a,b)=>a-b),[x.now()+(existingDays+30)*DAY,x.now()+(existingDays+60)*DAY]);
  assert.deepEqual([...x.codes.values()].map(code=>code.used),[1,1]);
 }
});

test('entitlement routes need sign-in and the right method',async()=>{
 const x=store();
 assert.equal((await x.service.route('/api/redeem','POST',body({}),null)).status,401);
 assert.equal((await x.service.route('/api/redeem','GET',null,{id:'u1'})).status,405);
 assert.deepEqual((await x.service.route('/api/entitlements','GET',null,{id:'u1'})).body,{entitlements:[]});
});

test('the redeem script reads its options strictly',()=>{
 assert.deepEqual(parseArgs(['--book','cet6','--count','5','--days','30','--expires','2026-12-31']),{bookId:'cet6',count:5,days:30,maxUses:1,expiresAt:Date.parse('2026-12-31T23:59:59+08:00'),note:''});
 assert.throws(()=>parseArgs([]));assert.throws(()=>parseArgs(['--book']));assert.throws(()=>parseArgs(['--book','x','--expires','31/12/2026']));assert.throws(()=>parseArgs(['--nope','1']));
});

// ---- T22 metrics ----------------------------------------------------------
test('a day of events becomes the documented counts',()=>{
 const attempt=(userId,qid,index,extra={})=>({userId,event:{type:'attempt',qid,runId:'r-'+userId,index,correct:false,answer:'',durationMs:1000,...extra}});
 const {metrics,questions}=summarizeDay({day:'2026-11-28',computedAt:5,
  events:[
   attempt('u1','cat|meaning|0',0,{answer:'dog',durationMs:3000}),attempt('u1','cat|meaning|0',1,{correct:true,answer:'cat',durationMs:2000}),
   attempt('u2','cat|meaning|0',0,{correct:true,answer:'cat',durationMs:6000}),
   attempt('u3','cat|listening|0',0,{skipped:true}),attempt('u2','cat|listening|0',1,{played:false}),
   {userId:'u1',event:{type:'run_complete',kind:'lesson',runId:'l1'}},{userId:'u2',event:{type:'run_complete',kind:'review',runId:'r9'}},
   {userId:'u2',event:{type:'settings'}},{userId:'u2',event:null}
  ],
  newUsers:['u2','u9'],cohorts:{d1:['u1','u5'],d7:['u2'],d30:[]},reviewDrafts:[{userId:'u4',runId:'r4'}]});
 assert.equal(metrics.dau,2);assert.equal(metrics.new_users,2);assert.equal(metrics.activated_users,1);assert.equal(metrics.lessons,1);
 assert.equal(metrics.attempts,3);assert.equal(metrics.study_minutes,11000/60000);
 assert.equal(metrics.listening_attempts,2);assert.equal(metrics.listening_skipped,1);
 assert.equal(metrics.review_started,2);assert.equal(metrics.review_completed,1);
 assert.deepEqual([metrics.d1_cohort,metrics.d1_retained,metrics.d7_cohort,metrics.d7_retained,metrics.d30_cohort,metrics.d30_retained],[2,1,1,1,0,0]);
 assert.equal(questions.length,1);
 assert.deepEqual(questions[0],{qid:'cat|meaning|0',attempts:3,firstAttempts:2,firstCorrect:1,totalMs:11000,picks:{dog:1}});
 const rates=withRates({...metrics,study_minutes:metrics.study_minutes});
 assert.equal(rates.activationRate,0.5);assert.equal(rates.d1,0.5);assert.equal(rates.d30,null);assert.equal(rates.listeningSkipRate,0.5);assert.equal(rates.reviewCompletionRate,0.5);
});

test('wrong options are only tracked for choice questions and kept bounded',()=>{
 const rows=[];for(let i=0;i<40;i++)rows.push({userId:'u'+i,event:{type:'attempt',qid:'a|meaning|0',runId:'r',index:0,correct:false,answer:'x'+i,durationMs:1}});
 rows.push({userId:'s',event:{type:'attempt',qid:'a|spelling|0',runId:'r',index:0,correct:false,answer:'typo',durationMs:1}});
 const {questions}=summarizeDay({day:'2026-11-28',events:rows});
 assert(Object.keys(questions.find(q=>q.qid==='a|meaning|0').picks).length<=20);assert.deepEqual(questions.find(q=>q.qid==='a|spelling|0').picks,{});
});

test('the metrics job picks the finished China-time days',()=>{
 const now=Date.parse('2026-11-29T12:00:00+08:00');
 assert.deepEqual(daysToCompute([],now),['2026-11-26','2026-11-27','2026-11-28']);
 assert.deepEqual(daysToCompute(['--days','2'],now),['2026-11-27','2026-11-28']);
 assert.deepEqual(daysToCompute(['--day','2026-11-01'],now),['2026-11-01']);
 assert.throws(()=>daysToCompute(['--day','2026-13-40'],now));assert.throws(()=>daysToCompute(['--days','0'],now));assert.throws(()=>daysToCompute(['x'],now));
 assert.equal(shiftDay('2026-03-01',-1),'2026-02-28');
});

// ---- T24 bearer tokens and portable shared modules -------------------------
const TOKEN='A'.repeat(43),digest=createHash('sha256').update(TOKEN).digest('hex');
async function nativeHarness(role='admin'){
 const config=nativeConfig({APP_ORIGIN:'https://example.test'}),password=await hashPassword('correct horse battery');
 const client={async query(sql){if(sql==='SELECT password_hash FROM wordtrail_users WHERE id=$1 FOR UPDATE')return {rows:[{password_hash:password}]};return {rows:[],rowCount:0};},release(){}};
 const pool={connect:async()=>client,async query(sql,args=[]){
  if(sql.startsWith('SELECT u.id,u.email'))return {rows:args[0]===digest?[{id:'u1',email:'a@example.test',email_verified_at:null,role,last_seen_at:Date.now()}]:[]};
  if(sql.startsWith('SELECT book_id,source'))return {rows:[{book_id:'cet6',source:'code',granted_at:1,expires_at:null}]};
  if(sql.startsWith('SELECT id,email,password_hash FROM wordtrail_users'))return {rows:[{id:'u1',email:'a@example.test',password_hash:password}]};
  if(sql.startsWith('SELECT * FROM daily_metrics'))return {rows:[{day:'2026-11-28',dau:4,new_users:2,activated_users:1,d1_cohort:0,d1_retained:0}]};
  if(sql.startsWith('SELECT qid'))return {rows:[]};
  throw new Error('Unexpected SQL: '+sql);
 }};
 const handle=createNativeApp({pool,catalog:catalog(),config,log:()=>{}});
 return {config,handle,get:(path,headers={})=>handle(new Request(config.origin+'/wordtrail'+path,{headers}))};
}

test('a Bearer token signs a request in, a malformed one never falls back to the cookie',async()=>{
 const x=await nativeHarness();
 const ok=await(await x.get('/api/session',{authorization:'Bearer '+TOKEN})).json();
 assert.equal(ok.signedIn,true);assert.equal(ok.userId,'u1');assert.equal(ok.role,'admin');assert.deepEqual(ok.entitlements.map(e=>e.bookId),['cet6']);
 assert.equal((await(await x.get('/api/session',{cookie:'wordtrail_session='+TOKEN})).json()).signedIn,true);
 assert.equal((await(await x.get('/api/session',{authorization:'Bearer short',cookie:'wordtrail_session='+TOKEN})).json()).signedIn,false);
 assert.equal((await(await x.get('/api/session',{authorization:'Bearer '+'B'.repeat(43)})).json()).signedIn,false);
 assert.equal((await(await x.get('/api/session')).json()).signedIn,false);
});

test('a native client gets the token in the body and no cookie; a browser still gets the cookie',async()=>{
 const x=await nativeHarness(),login=headers=>x.handle(new Request(x.config.origin+'/wordtrail/api/auth/login',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({email:'a@example.test',password:'correct horse battery'})}));
 assert.equal((await login({})).status,403);
 const native=await login({'x-wordtrail-client':'native'}),data=await native.json();
 assert.equal(native.status,200);assert.equal(native.headers.get('set-cookie'),null);assert(/^[A-Za-z0-9_-]{43}$/.test(data.token));assert.equal(data.expiresIn,2592000);assert.equal(data.signedIn,true);
 const browser=await login({origin:x.config.origin});assert(browser.headers.get('set-cookie').startsWith('wordtrail_session='));assert.equal((await browser.json()).token,undefined);
});

test('the data endpoint is for administrators only',async()=>{
 const admin=await nativeHarness('admin'),user=await nativeHarness('user'),auth={authorization:'Bearer '+TOKEN};
 assert.equal((await admin.get('/api/metrics')).status,401);
 assert.equal((await user.get('/api/metrics',auth)).status,403);
 const result=await admin.get('/api/metrics?days=7',auth),data=await result.json();
 assert.equal(result.status,200);assert.equal(data.days[0].dau,4);assert.equal(data.days[0].activationRate,0.5);assert.equal(data.rangeDays,7);
 assert.equal((await admin.handle(new Request(admin.config.origin+'/wordtrail/api/metrics',{method:'POST',headers:{...auth,'x-wordtrail-client':'native'},body:'{}'}))).status,405);
});

test('every shared module loads in plain Node',async()=>{
 const {files,problems}=await checkShared();assert.deepEqual(problems,[]);assert(files.includes('entitlements.mjs'));
});
