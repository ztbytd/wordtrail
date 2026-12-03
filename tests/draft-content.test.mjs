import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseWordList,parseModelJSON,normalizeDraft,checkDraft,collectKnown,draftEntries,createRequest,parseArgs,readTemperature,readTimeout,main,SYSTEM_PROMPT,REVIEW_PROMPT,reviewInput,parseReview,applyReview,createReview} from '../scripts/draft-content.mjs';
import {catalog} from '../scripts/validate-content.mjs';

// Keep new targets outside the real published namespace as the shipped bank grows.
const c=catalog();
for(const id of ['fixtureadjust','fixturemodify','fixturemitigate','fixturescrutinize'])assert.equal(Object.hasOwn(c.words,id),false,'fixture target must be unpublished');
const good=(word='fixtureadjust',over={})=>({word,forms:[word+'s',word+'ed',word+'ing'],senses:[{pos:'v.',meaning:'调整；调节',contexts:[
 {cloze:'You can ____ the seat to fit your height.',translation:'你可以调整座椅来适合你的身高。',level:1},
 {cloze:'It took him a week to ____ to the new job.',translation:'他花了一周时间适应新工作。',level:1},
 {cloze:'The company had to ____ its prices after the change.',translation:'变动之后，公司不得不调整价格。',level:2}],
 distractors:['protect','borrow','attend','reduce']}],...over});
const leaky=()=>good('fixtureadjust',{senses:[{...good().senses[0],contexts:[{cloze:'Fixtureadjust it first, then ____ the seat again.',translation:'先调好，再调一次座椅。'},...good().senses[0].contexts.slice(1)]}]});
const scripted=replies=>{const calls=[];const request=async messages=>{calls.push(structuredClone(messages));const r=replies.shift();if(r instanceof Error)throw r;return typeof r==='string'?r:JSON.stringify(r);};return {request,calls};};
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-draft-'));

test('word lists keep order, accept hints and skip comments and repeats',()=>{
 assert.deepEqual(parseWordList('# 四级补充\nFixtureadjust\n\nfixtureadjust\nrequire|要求\n  well-being | 幸福 \n'),[{word:'fixtureadjust'},{word:'require',hint:'要求'},{word:'well-being',hint:'幸福'}]);
 assert.throws(()=>parseWordList('ok\nword123\n'),/第 2 行/);
});

test('model output may be fenced or wrapped in text but must hold one JSON object',()=>{
 assert.deepEqual(parseModelJSON('```json\n{"a":1}\n```'),{a:1});
 assert.deepEqual(parseModelJSON('Here it is: {"a":{"b":2}} done'),{a:{b:2}});
 assert.throws(()=>parseModelJSON('no json'),/不是 JSON/);
 assert.throws(()=>parseModelJSON('{"a":}'),/无法解析/);
});

test('drafts always get the requested ID, draft status and rule-based sense IDs',()=>{
 const e=normalizeDraft({...good(),id:'hack',status:'published',version:9,retired:true,senses:[good().senses[0],{...good().senses[0],id:'x'}]},'fixtureadjust');
 assert.equal(e.id,'fixtureadjust');assert.equal(e.word,'fixtureadjust');assert.equal(e.status,'draft');assert.equal(e.version,1);assert.equal('retired' in e,false);
 assert.deepEqual(e.senses.map(s=>s.id),['fixtureadjust','fixtureadjust~2']);
 assert.throws(()=>normalizeDraft([],'fixtureadjust'),/不是 JSON 对象/);
});

test('a draft is checked against structure, existing words and content rules',()=>{
 assert.deepEqual(checkDraft(normalizeDraft(good(),'fixtureadjust'),c).errors,[]);
 assert.match(checkDraft(normalizeDraft({...good(),senses:[{...good().senses[0],distractors:['a']}]},'fixtureadjust'),c).errors.join('\n'),/干扰项/);
 assert.match(checkDraft(normalizeDraft(good('attend',{senses:[{...good().senses[0],distractors:['protect','borrow','reduce']}]}),'attend'),c).errors.join('\n'),/词条已存在/);
 assert.match(checkDraft(normalizeDraft(leaky(),'fixtureadjust'),c).errors.join('\n'),/答案/);
 const dup=good('fixtureadjust',{senses:[{...good().senses[0],contexts:[{cloze:c.words.attend.contexts[0].cloze,translation:'所有学生都应参加。'},...good().senses[0].contexts.slice(1)]}]});
 assert.match(checkDraft(normalizeDraft(dup,'fixtureadjust'),c).errors.join('\n'),/相同/);
});

test('a good first answer is accepted without a retry',async()=>{
 const {request,calls}=scripted([good()]);
 const r=await draftEntries([{word:'fixtureadjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,1);assert.equal(calls[0][0].content,SYSTEM_PROMPT);assert.match(calls[0][1].content,/fixtureadjust/);
 assert.equal(r.accepted.length,1);assert.equal(r.accepted[0].attempts,1);assert.equal(r.accepted[0].entry.status,'draft');
 assert.deepEqual(r.failed,[]);
});

test('a draft with errors is retried once with the errors and can then pass',async()=>{
 const {request,calls}=scripted([leaky(),good()]);
 const r=await draftEntries([{word:'fixtureadjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,2);assert.equal(calls[1].length,4);
 assert.equal(calls[1][2].role,'assistant');assert.match(calls[1][3].content,/答案/);
 assert.equal(r.accepted[0].attempts,2);assert.deepEqual(r.failed,[]);
});

test('a word that fails twice is reported and never retried a third time',async()=>{
 const {request,calls}=scripted(['not json',new Error('模型接口返回 500')]);
 const r=await draftEntries([{word:'fixtureadjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,2);assert.equal(r.accepted.length,0);
 assert.deepEqual(r.failed,[{word:'fixtureadjust',errors:['模型接口返回 500']}]);
});

test('existing words are skipped and accepted drafts block later duplicates in the same run',async()=>{
 const second=good('fixturemodify',{senses:[{...good().senses[0],meaning:'修改'}]});
 const fixed=good('fixturemodify',{senses:[{...good().senses[0],meaning:'修改',contexts:[
  {cloze:'Please ____ the plan before the meeting.',translation:'请在会议前修改计划。'},
  {cloze:'We may ____ the design after the test.',translation:'测试后我们可能会修改设计。'}]}]});
 const {request,calls}=scripted([good(),second,fixed]);
 const r=await draftEntries([{word:'attend'},{word:'fixtureadjust'},{word:'fixturemodify'}],{request,words:c.words,books:c.books});
 assert.deepEqual(r.skipped,['attend']);assert.equal(calls.length,3);
 assert.deepEqual(r.accepted.map(a=>[a.entry.word,a.attempts]),[['fixtureadjust',1],['fixturemodify',2]]);
 assert.match(calls[2][3].content,/相同/);
});

test('the request uses an OpenAI-compatible chat endpoint',async()=>{
 let seen;const fetch=async(url,init)=>{seen={url,init};return {ok:true,json:async()=>({choices:[{message:{content:'{"x":1}'}}]})};};
 const request=createRequest({url:'https://example.test/v1/chat/completions',key:'k',model:'m',fetch});
 assert.equal(await request([{role:'user',content:'hi'}]),'{"x":1}');
 assert.equal(seen.url,'https://example.test/v1/chat/completions');assert.equal(seen.init.headers.authorization,'Bearer k');
 assert.deepEqual(JSON.parse(seen.init.body).messages,[{role:'user',content:'hi'}]);assert.equal(JSON.parse(seen.init.body).model,'m');
 await assert.rejects(createRequest({key:'k',model:'m',fetch:async()=>({ok:false,status:401,text:async()=>'bad key'})})([]),/401：bad key/);
 await assert.rejects(createRequest({key:'k',model:'m',fetch:async()=>({ok:true,json:async()=>({})})})([]),/格式无法识别/);
});

test('without a key the script explains, writes nothing and exits successfully',async()=>{
 const dir=tmp(),list=path.join(dir,'list.txt'),out=path.join(dir,'out.json');fs.writeFileSync(list,'fixtureadjust\n');
 const lines=[];let called=false;
 const code=await main([list,'--out',out],{},{fetch:async()=>{called=true;},print:l=>lines.push(l)});
 assert.equal(code,0);assert.equal(called,false);assert.equal(fs.existsSync(out),false);
 assert.match(lines.join('\n'),/"draft":"skipped".*WORDTRAIL_AI_KEY/);
 assert.equal(await main([list],{WORDTRAIL_AI_KEY:'k'},{print:()=>{}}),0);
});

test('with a mocked endpoint the script writes checked drafts and refuses to overwrite',async()=>{
 const dir=tmp(),list=path.join(dir,'list.txt'),out=path.join(dir,'drafts','cet4-extra.json');fs.writeFileSync(list,'fixtureadjust\nattend\n');
 const reply=content=>({ok:true,json:async()=>({choices:[{message:{content}}]})});
 const fetch=async(u,init)=>JSON.parse(init.body).messages[0].content===REVIEW_PROMPT?reply('{"issues":[]}'):reply('```json\n'+JSON.stringify(good())+'\n```');
 const env={WORDTRAIL_AI_KEY:'k',WORDTRAIL_AI_MODEL:'m'},lines=[];
 const draftsDir=path.dirname(out);
 assert.equal(await main([list,'--out',out],env,{fetch,print:l=>lines.push(l),draftsDir}),0);
 const written=JSON.parse(fs.readFileSync(out,'utf8'));
 assert.deepEqual(written.map(e=>[e.id,e.status]),[['fixtureadjust','draft']]);
 const summary=JSON.parse(lines.at(-1));assert.equal(summary.draft,'written');assert.equal(summary.review,true);assert.deepEqual(summary.skipped,['attend']);
 assert.equal(await main([list,'--out',out],env,{fetch,print:()=>{},draftsDir}),1);
 assert.equal(await main([list,'--out',out,'--force'],env,{fetch,print:()=>{},draftsDir}),0);
 assert.equal(await main([],env,{print:()=>{}}),1);
});

const fixturemodify=()=>good('fixturemodify',{senses:[{...good().senses[0],meaning:'修改',contexts:[
 {cloze:'Please ____ the plan before the meeting.',translation:'请在会议前修改计划。'},
 {cloze:'We may ____ the design after the test.',translation:'测试后我们可能会修改设计。'}]}]});

test('fields outside the entry format are dropped',()=>{
 const raw=good();raw.notes='x';raw.senses[0].source='dict';raw.senses[0].contexts[0].hint='y';
 const e=normalizeDraft(raw,'fixtureadjust');
 assert.deepEqual(Object.keys(e),['id','word','status','version','forms','senses']);
 assert.equal('source' in e.senses[0],false);
 assert.deepEqual(Object.keys(e.senses[0].contexts[0]),['cloze','translation','level']);
});

test('the out-of-scope check runs when a basic word list is given',()=>{
 const e=normalizeDraft(good(),'fixtureadjust');
 // The shipped full vocabulary now contains every ordinary word in these
 // contexts; use a deliberately small known bank to exercise this boundary.
 const limited={books:[],words:Object.fromEntries(['protect','borrow','attend','reduce'].map(id=>[id,c.words[id]]))};
 assert.deepEqual(checkDraft(e,limited).warnings.filter(w=>/基础词表/.test(w)),[]);
 assert.ok(checkDraft(e,{...limited,basicWords:['you']}).warnings.some(w=>/基础词表/.test(w)));
});

test('unpublished entries, other draft files and aliases all count as taken',()=>{
 const reviewed={...normalizeDraft(fixturemodify(),'fixturemodify'),status:'reviewed'};
 const k=collectKnown({words:c.words,aliases:{'old-id':'attend'}},[[reviewed],[{id:'broken'}]]);
 assert.ok(k.words.fixturemodify);assert.equal(k.words.attend,c.words.attend);
 assert.deepEqual([...k.reserved].sort(),['broken','fixturemodify','old-id']);
 const reuse=good('fixtureadjust',{senses:[{...good().senses[0],contexts:[fixturemodify().senses[0].contexts[0],...good().senses[0].contexts.slice(1)]}]});
 assert.match(checkDraft(normalizeDraft(reuse,'fixtureadjust'),{words:k.words,books:c.books}).errors.join('\n'),/相同/);
});

test('reserved IDs are skipped and every accepted draft is handed over at once',async()=>{
 const {request}=scripted([good(),fixturemodify()]);const saved=[];
 const r=await draftEntries([{word:'old-id'},{word:'fixtureadjust'},{word:'fixturemodify'}],{request,words:c.words,books:c.books,reserved:['old-id'],onAccept:list=>{saved.push(list.map(e=>e.id));}});
 assert.deepEqual(r.skipped,['old-id']);assert.deepEqual(saved,[['fixtureadjust'],['fixtureadjust','fixturemodify']]);
});

test('an endpoint failure does not use the content retry and a fatal one stops the run',async()=>{
 const {request,calls}=scripted([new Error('模型接口超时（60 秒）'),Object.assign(new Error('模型接口返回 401：bad key'),{fatal:true})]);
 const r=await draftEntries([{word:'fixtureadjust'},{word:'fixturemodify'},{word:'fixturemitigate'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,2);
 assert.deepEqual(r.failed.map(f=>f.word),['fixtureadjust','fixturemodify']);assert.deepEqual(r.pending,['fixturemitigate']);assert.match(r.aborted,/401/);
});

test('rate limits, server errors and timeouts are resent with backoff; configuration errors are not',async()=>{
 const waits=[],sleep=async ms=>{waits.push(ms);};
 const ok={ok:true,json:async()=>({choices:[{message:{content:'done'}}]})};
 const timeout=()=>Object.assign(new Error('The operation was aborted due to timeout'),{name:'TimeoutError'});
 const seq=(...rs)=>{const bodies=[];return {bodies,fetch:async(u,init)=>{bodies.push(JSON.parse(init.body));const r=rs.shift();if(r instanceof Error)throw r;return r;}};};
 let s=seq({ok:false,status:429,headers:{get:k=>k==='retry-after'?'3':null},text:async()=>'slow down'},{ok:false,status:503,text:async()=>''},ok);
 assert.equal(await createRequest({key:'k',model:'m',fetch:s.fetch,sleep})([]),'done');
 assert.deepEqual(waits,[3000,4000]);assert.equal(s.bodies.length,3);assert.equal('temperature' in s.bodies[0],false);
 s=seq(timeout(),timeout(),timeout());
 await assert.rejects(createRequest({key:'k',model:'m',fetch:s.fetch,sleep,timeoutMs:30000})([]),e=>/超时（30 秒）/.test(e.message)&&!e.fatal);
 assert.equal(s.bodies.length,3);
 s=seq({ok:false,status:401,text:async()=>'bad key'});
 await assert.rejects(createRequest({key:'k',model:'m',fetch:s.fetch,sleep})([]),e=>e.fatal===true);
 assert.equal(s.bodies.length,1);
 s=seq(ok);await createRequest({key:'k',model:'m',temperature:0.3,fetch:s.fetch,sleep})([]);
 assert.equal(s.bodies[0].temperature,0.3);
 // A reply that starts in time but is still streaming at the limit is a
 // timeout, not a malformed reply.
 const slow={ok:true,json:async()=>{throw timeout();}};
 s=seq(slow,slow,slow);
 await assert.rejects(createRequest({key:'k',model:'m',fetch:s.fetch,sleep,timeoutMs:45000})([]),e=>/超时（45 秒），回复未传完/.test(e.message)&&!e.fatal);
 assert.equal(s.bodies.length,3);
 s=seq({ok:true,json:async()=>{throw new SyntaxError('Unexpected token');}});
 await assert.rejects(createRequest({key:'k',model:'m',fetch:s.fetch,sleep,retries:0})([]),/不是 JSON/);
});

test('the request timeout defaults to 300 seconds and can be set in seconds',()=>{
 assert.equal(readTimeout(undefined),300000);assert.equal(readTimeout(''),300000);assert.equal(readTimeout('90'),90000);
 for(const v of ['0','-5','soon','4000'])assert.throws(()=>readTimeout(v),/WORDTRAIL_AI_TIMEOUT/);
});

test('unknown options, a missing --out value and a bad temperature are refused',async()=>{
 assert.deepEqual(parseArgs(['a.txt','--force']),{list:'a.txt',out:null,force:true,review:true});
 assert.equal(parseArgs(['a.txt','--no-review']).review,false);
 for(const argv of [['a.txt','--froce'],['a.txt','b.txt'],['a.txt','--out'],['a.txt','--out','--force'],[]])assert.equal(parseArgs(argv),null);
 assert.equal(readTemperature(undefined),undefined);assert.equal(readTemperature('0'),0);assert.throws(()=>readTemperature('hot'),/0 到 2/);
 const lines=[];
 assert.equal(await main(['a.txt'],{WORDTRAIL_AI_KEY:'k',WORDTRAIL_AI_MODEL:'m',WORDTRAIL_AI_TEMPERATURE:'3'},{print:l=>lines.push(l)}),1);
 assert.match(lines[0],/refused/);
});

test('drafts are saved after every accepted word and other draft files block repeats',async()=>{
 const dir=tmp(),drafts=path.join(dir,'drafts'),list=path.join(dir,'cet4-more.txt');
 fs.mkdirSync(drafts);fs.writeFileSync(path.join(drafts,'earlier.json'),JSON.stringify([normalizeDraft(fixturemodify(),'fixturemodify')]));
 fs.writeFileSync(list,'fixturemodify\nfixtureadjust\nfixturemitigate\nfixturescrutinize\n');
 const replies=[{ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(good())}}]})},{ok:true,json:async()=>({choices:[{message:{content:'{"issues":[]}'}}]})},{ok:false,status:401,text:async()=>'bad key'}];
 let calls=0;const fetch=async()=>{calls++;return replies.shift();};
 const lines=[];
 const code=await main([list],{WORDTRAIL_AI_KEY:'k',WORDTRAIL_AI_MODEL:'m'},{fetch,print:l=>lines.push(l),draftsDir:drafts,sleep:async()=>{}});
 assert.equal(code,1);assert.equal(calls,3);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(drafts,'cet4-more.json'),'utf8')).map(e=>e.id),['fixtureadjust']);
 assert.equal(fs.existsSync(path.join(drafts,'cet4-more.json.tmp')),false);
 const s=JSON.parse(lines.at(-1));
 assert.deepEqual([s.draft,s.skipped,s.failed.map(f=>f.word),s.pending],['written',['fixturemodify'],['fixturemitigate'],['fixturescrutinize']]);
 assert.match(s.aborted,/401/);
});

test('the reviewer sees each sentence with the base form filled in',()=>{
 const input=JSON.parse(reviewInput(normalizeDraft(good(),'fixtureadjust')));
 assert.equal(input.word,'fixtureadjust');assert.deepEqual(input.forms,['fixtureadjusts','fixtureadjusted','fixtureadjusting']);
 assert.equal(input.senses[0].id,'fixtureadjust');assert.deepEqual(input.senses[0].distractors,['protect','borrow','attend','reduce']);
 assert.deepEqual(input.senses[0].contexts[0],{no:1,cloze:'You can ____ the seat to fit your height.',filled:'You can fixtureadjust the seat to fit your height.',translation:'你可以调整座椅来适合你的身高。'});
 assert.match(REVIEW_PROMPT,/原形/);
});

test('review verdicts are read strictly and unknown types are kept as other',()=>{
 assert.deepEqual(parseReview('{"issues":[]}'),[]);
 assert.deepEqual(parseReview('```json\n{"issues":[{"sense":"fixtureadjust","context":2,"type":"distractor","detail":" reduce 也能填 "},{"sense":5,"context":-1,"type":"style","detail":"x"}]}\n```'),
  [{sense:'fixtureadjust',context:2,type:'distractor',detail:'reduce 也能填'},{sense:null,context:0,type:'other',detail:'x'}]);
 assert.throws(()=>parseReview('{"ok":true}'),/格式无法识别/);
 assert.throws(()=>parseReview('{"issues":[{"type":"form"}]}'),/格式无法识别/);
});

test('issues in later senses drop them; anything else sends the draft back',()=>{
 const base=normalizeDraft(good(),'fixtureadjust');
 const two={...base,senses:[base.senses[0],{...base.senses[0],id:'fixtureadjust~2',meaning:'适应'},{...base.senses[0],id:'fixtureadjust~3',meaning:'校准'}]};
 assert.deepEqual(applyReview(base,[]),{entry:base,errors:[],notes:[]});
 const dropped=applyReview(two,[{sense:'fixtureadjust~2',context:1,type:'sense',detail:'不常用'}]);
 assert.deepEqual(dropped.entry.senses.map(s=>[s.id,s.meaning]),[['fixtureadjust','调整；调节'],['fixtureadjust~2','校准']]);
 assert.deepEqual(dropped.errors,[]);assert.match(dropped.notes[0],/已删除义项 fixtureadjust~2 语境1：义项不当，不常用/);
 for(const issue of [{sense:'fixtureadjust',context:1,type:'form',detail:'需要过去式'},{sense:'fixtureadjust~2',context:0,type:'forms',detail:'多了派生词'},{sense:null,context:0,type:'other',detail:'x'}]){
  const r=applyReview(two,[issue]);assert.equal(r.entry,null);assert.equal(r.errors.length,1);
 }
 assert.match(applyReview(two,[{sense:'fixtureadjust',context:3,type:'distractor',detail:'reduce 也能填'}]).errors[0],/fixtureadjust 语境3：干扰项也能填，reduce 也能填/);
});

test('review runs in its own conversation and asks once more for an unreadable verdict',async()=>{
 let {request,calls}=scripted(['看不懂','{"issues":[]}']);
 assert.deepEqual(await createReview(request)(normalizeDraft(good(),'fixtureadjust')),[]);
 assert.equal(calls.length,2);assert.equal(calls[0][0].content,REVIEW_PROMPT);assert.equal(calls[0].length,2);
 ({request,calls}=scripted(['看不懂','还是看不懂']));
 await assert.rejects(createReview(request)(normalizeDraft(good(),'fixtureadjust')),/复核输出无法解析/);
});

test('review issues are sent back to the drafting conversation, up to three attempts',async()=>{
 const issue=[{sense:'fixtureadjust',context:2,type:'distractor',detail:'reduce 也能填'}];
 const verdicts=[issue,issue,[]],reviewed=[];
 const review=async e=>{reviewed.push(e.id);return verdicts.shift();};
 let {request,calls}=scripted([good(),good(),good()]);
 let r=await draftEntries([{word:'fixtureadjust'}],{request,review,attempts:3,words:c.words,books:c.books});
 assert.equal(calls.length,3);assert.equal(reviewed.length,3);assert.match(calls[1][3].content,/干扰项也能填，reduce 也能填/);
 assert.equal(r.accepted[0].attempts,3);
 ({request,calls}=scripted([leaky(),good()]));
 const seen=[];r=await draftEntries([{word:'fixtureadjust'}],{request,review:async e=>{seen.push(e);return [];},attempts:3,words:c.words,books:c.books});
 assert.equal(seen.length,1);assert.equal(r.accepted[0].attempts,2);
 ({request,calls}=scripted([good(),good()]));
 r=await draftEntries([{word:'fixtureadjust'},{word:'fixturemodify'}],{request,review:async()=>{throw Object.assign(new Error('模型接口返回 401：bad key'),{fatal:true});},attempts:3,words:c.words,books:c.books});
 assert.equal(calls.length,1);assert.deepEqual(r.failed.map(f=>f.word),['fixtureadjust']);assert.deepEqual(r.pending,['fixturemodify']);assert.match(r.aborted,/401/);
});
