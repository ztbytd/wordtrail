import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {parseWordList,parseModelJSON,normalizeDraft,checkDraft,draftEntries,createRequest,main,SYSTEM_PROMPT} from '../scripts/draft-content.mjs';
import {catalog} from '../scripts/validate-content.mjs';

const c=catalog();
const good=(word='adjust',over={})=>({word,forms:[word+'s',word+'ed',word+'ing'],senses:[{pos:'v.',meaning:'调整；调节',contexts:[
 {cloze:'You can ____ the seat to fit your height.',translation:'你可以调整座椅来适合你的身高。',level:1},
 {cloze:'It took him a week to ____ to the new job.',translation:'他花了一周时间适应新工作。',level:1},
 {cloze:'The company had to ____ its prices after the change.',translation:'变动之后，公司不得不调整价格。',level:2}],
 distractors:['protect','borrow','attend','reduce']}],...over});
const leaky=()=>good('adjust',{senses:[{...good().senses[0],contexts:[{cloze:'Adjust it first, then ____ the seat again.',translation:'先调好，再调一次座椅。'},...good().senses[0].contexts.slice(1)]}]});
const scripted=replies=>{const calls=[];const request=async messages=>{calls.push(structuredClone(messages));const r=replies.shift();if(r instanceof Error)throw r;return typeof r==='string'?r:JSON.stringify(r);};return {request,calls};};
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-draft-'));

test('word lists keep order, accept hints and skip comments and repeats',()=>{
 assert.deepEqual(parseWordList('# 四级补充\nAdjust\n\nadjust\nrequire|要求\n  well-being | 幸福 \n'),[{word:'adjust'},{word:'require',hint:'要求'},{word:'well-being',hint:'幸福'}]);
 assert.throws(()=>parseWordList('ok\nnot a word\n'),/第 2 行/);
});

test('model output may be fenced or wrapped in text but must hold one JSON object',()=>{
 assert.deepEqual(parseModelJSON('```json\n{"a":1}\n```'),{a:1});
 assert.deepEqual(parseModelJSON('Here it is: {"a":{"b":2}} done'),{a:{b:2}});
 assert.throws(()=>parseModelJSON('no json'),/不是 JSON/);
 assert.throws(()=>parseModelJSON('{"a":}'),/无法解析/);
});

test('drafts always get the requested ID, draft status and rule-based sense IDs',()=>{
 const e=normalizeDraft({...good(),id:'hack',status:'published',version:9,retired:true,senses:[good().senses[0],{...good().senses[0],id:'x'}]},'adjust');
 assert.equal(e.id,'adjust');assert.equal(e.word,'adjust');assert.equal(e.status,'draft');assert.equal(e.version,1);assert.equal('retired' in e,false);
 assert.deepEqual(e.senses.map(s=>s.id),['adjust','adjust~2']);
 assert.throws(()=>normalizeDraft([],'adjust'),/不是 JSON 对象/);
});

test('a draft is checked against structure, existing words and content rules',()=>{
 assert.deepEqual(checkDraft(normalizeDraft(good(),'adjust'),c).errors,[]);
 assert.match(checkDraft(normalizeDraft({...good(),senses:[{...good().senses[0],distractors:['a']}]},'adjust'),c).errors.join('\n'),/干扰项/);
 assert.match(checkDraft(normalizeDraft(good('attend',{senses:[{...good().senses[0],distractors:['protect','borrow','reduce']}]}),'attend'),c).errors.join('\n'),/词条已存在/);
 assert.match(checkDraft(normalizeDraft(leaky(),'adjust'),c).errors.join('\n'),/答案/);
 const dup=good('adjust',{senses:[{...good().senses[0],contexts:[{cloze:c.words.attend.contexts[0].cloze,translation:'所有学生都应参加。'},...good().senses[0].contexts.slice(1)]}]});
 assert.match(checkDraft(normalizeDraft(dup,'adjust'),c).errors.join('\n'),/相同/);
});

test('a good first answer is accepted without a retry',async()=>{
 const {request,calls}=scripted([good()]);
 const r=await draftEntries([{word:'adjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,1);assert.equal(calls[0][0].content,SYSTEM_PROMPT);assert.match(calls[0][1].content,/adjust/);
 assert.equal(r.accepted.length,1);assert.equal(r.accepted[0].attempts,1);assert.equal(r.accepted[0].entry.status,'draft');
 assert.deepEqual(r.failed,[]);
});

test('a draft with errors is retried once with the errors and can then pass',async()=>{
 const {request,calls}=scripted([leaky(),good()]);
 const r=await draftEntries([{word:'adjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,2);assert.equal(calls[1].length,4);
 assert.equal(calls[1][2].role,'assistant');assert.match(calls[1][3].content,/答案/);
 assert.equal(r.accepted[0].attempts,2);assert.deepEqual(r.failed,[]);
});

test('a word that fails twice is reported and never retried a third time',async()=>{
 const {request,calls}=scripted(['not json',new Error('模型接口返回 500')]);
 const r=await draftEntries([{word:'adjust'}],{request,words:c.words,books:c.books});
 assert.equal(calls.length,2);assert.equal(r.accepted.length,0);
 assert.deepEqual(r.failed,[{word:'adjust',errors:['模型接口返回 500']}]);
});

test('existing words are skipped and accepted drafts block later duplicates in the same run',async()=>{
 const second=good('modify',{senses:[{...good().senses[0],meaning:'修改'}]});
 const fixed=good('modify',{senses:[{...good().senses[0],meaning:'修改',contexts:[
  {cloze:'Please ____ the plan before the meeting.',translation:'请在会议前修改计划。'},
  {cloze:'We may ____ the design after the test.',translation:'测试后我们可能会修改设计。'}]}]});
 const {request,calls}=scripted([good(),second,fixed]);
 const r=await draftEntries([{word:'attend'},{word:'adjust'},{word:'modify'}],{request,words:c.words,books:c.books});
 assert.deepEqual(r.skipped,['attend']);assert.equal(calls.length,3);
 assert.deepEqual(r.accepted.map(a=>[a.entry.word,a.attempts]),[['adjust',1],['modify',2]]);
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
 const dir=tmp(),list=path.join(dir,'list.txt'),out=path.join(dir,'out.json');fs.writeFileSync(list,'adjust\n');
 const lines=[];let called=false;
 const code=await main([list,'--out',out],{},{fetch:async()=>{called=true;},print:l=>lines.push(l)});
 assert.equal(code,0);assert.equal(called,false);assert.equal(fs.existsSync(out),false);
 assert.match(lines.join('\n'),/"draft":"skipped".*WORDTRAIL_AI_KEY/);
 assert.equal(await main([list],{WORDTRAIL_AI_KEY:'k'},{print:()=>{}}),0);
});

test('with a mocked endpoint the script writes checked drafts and refuses to overwrite',async()=>{
 const dir=tmp(),list=path.join(dir,'list.txt'),out=path.join(dir,'drafts','cet4-extra.json');fs.writeFileSync(list,'adjust\nattend\n');
 const fetch=async()=>({ok:true,json:async()=>({choices:[{message:{content:'```json\n'+JSON.stringify(good())+'\n```'}}]})});
 const env={WORDTRAIL_AI_KEY:'k',WORDTRAIL_AI_MODEL:'m'},lines=[];
 assert.equal(await main([list,'--out',out],env,{fetch,print:l=>lines.push(l)}),0);
 const written=JSON.parse(fs.readFileSync(out,'utf8'));
 assert.deepEqual(written.map(e=>[e.id,e.status]),[['adjust','draft']]);
 const summary=JSON.parse(lines.at(-1));assert.equal(summary.draft,'written');assert.deepEqual(summary.skipped,['attend']);
 assert.equal(await main([list,'--out',out],env,{fetch,print:()=>{}}),1);
 assert.equal(await main([list,'--out',out,'--force'],env,{fetch,print:()=>{}}),0);
 assert.equal(await main([],env,{print:()=>{}}),1);
});
