// AI first drafts for new words (docs/product-plan.md 2.4).
// Usage: node scripts/draft-content.mjs <word-list.txt> [--out <file.json>] [--force]
// The list has one word per line, optionally "word|释义提示"; lines starting with
// # are comments. The model endpoint is OpenAI-compatible chat completions,
// configured by WORDTRAIL_AI_URL (optional), WORDTRAIL_AI_KEY,
// WORDTRAIL_AI_MODEL and WORDTRAIL_AI_TEMPERATURE (optional, 0–2; the model's
// default when unset). Without a key or model the script explains and exits
// without writing anything, so builds never depend on it.
// Every draft gets status "draft", keeps only the fields of the entry format
// and is checked with the same structure and content rules as the build; a
// draft with errors is retried once with the errors. Endpoint failures are not
// content errors: timeouts, rate limits and 5xx are resent with backoff, and a
// configuration error (401, 404, …) stops the run. Words already taken in
// content/words/ (any status), in other draft files or by an alias are
// skipped. Drafts are written to content/drafts/ by default, outside
// content/words/, after every accepted word, so nothing reaches a build until
// an editor reviews it and an interrupted run keeps what already passed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateEntries,entriesToWords,CONTENT_STATUSES} from '../shared/core.mjs';
import {checkContent} from './content-checks.mjs';
import {catalog,readEntries,readBasicWords} from './validate-content.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
export const DEFAULT_URL='https://api.openai.com/v1/chat/completions';
export const USAGE='用法：node scripts/draft-content.mjs <词表.txt> [--out <输出.json>] [--force]';
export const SYSTEM_PROMPT=[
 '你是英语词汇学习应用的内容编辑，为准备四六级的中国大学生编写原创词条初稿。',
 '只输出一个 JSON 对象，不要输出其他文字。格式：',
 '{"word":"单词原形","phonetic":{"us":"/…/","uk":"/…/"},"forms":["全部变形"],"senses":[{"pos":"v.","meaning":"中文释义","contexts":[{"cloze":"含一个 ____ 的英文例句。","translation":"中文译文。","level":1}],"distractors":["干扰词"],"collocations":["常用搭配"]}]}',
 '规则：',
 '- 只写考试常用义项，1 到 2 个；每个释义不超过 12 个汉字，近义释义用全角分号分隔。',
 '- 每个义项 3 条语境，由易到难，level 从 1 开始；每句 6 到 18 个英文单词，恰好一个 ____，目标词以原形填入空位。',
 '- 空位以外的例句和译文都不能出现目标词或它的任何变形。',
 '- 英文例句只用半角标点，以 . ? ! 结尾；译文是自然的中文，只用全角标点，以 。？！ 结尾，不含英文字母和全角字母数字。',
 '- 每个义项 4 个干扰项：与目标词同词性、难度接近，填进句子语法通顺但语义不对，不能是近义词或与答案同义。',
 '- forms 列出全部变形，包括不规则变形。',
 '- 例句和译文必须原创，不使用真实人名、品牌和敏感话题。'
].join('\n');

export function parseWordList(text){
 const items=[],seen=new Set();
 for(const [index,raw] of String(text).split(/\r?\n/).entries()){
  const line=raw.trim();if(!line||line.startsWith('#'))continue;
  const [first,...rest]=line.split('|');const word=first.trim().toLowerCase(),hint=rest.join('|').trim();
  if(!/^[a-z][a-z'-]*$/.test(word))throw new Error('词表第 '+(index+1)+' 行单词无效：'+first.trim());
  if(seen.has(word))continue;seen.add(word);
  items.push(hint?{word,hint}:{word});
 }
 return items;
}
export function parseModelJSON(text){
 const s=String(text).replace(/^\s*```(?:json)?\s*/i,'').replace(/\s*```\s*$/,'');
 const start=s.indexOf('{'),end=s.lastIndexOf('}');
 if(start<0||end<start)throw new Error('模型输出不是 JSON 对象');
 try{return JSON.parse(s.slice(start,end+1));}catch{throw new Error('模型输出的 JSON 无法解析');}
}
// Only the fields of the entry format survive; anything else the model adds
// (notes, sources, …) is dropped. Non-object values are kept so validation
// reports them.
const ENTRY_KEYS=['phonetic','forms'],SENSE_KEYS=['pos','meaning','contexts','distractors','collocations'],CONTEXT_KEYS=['cloze','translation','level'];
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
function pickSense(s,id){
 if(!isObject(s))return s;
 const out={id,...pick(s,SENSE_KEYS)};
 if(Array.isArray(out.contexts))out.contexts=out.contexts.map(c=>isObject(c)?pick(c,CONTEXT_KEYS):c);
 return out;
}
// The model cannot choose IDs or status: the entry ID is the requested word,
// sense IDs follow the word / word~N rule and every draft starts as version 1.
export function normalizeDraft(raw,word){
 if(!isObject(raw))throw new Error('模型输出不是 JSON 对象');
 const senses=Array.isArray(raw.senses)?raw.senses.map((s,i)=>pickSense(s,i===0?word:word+'~'+(i+1))):raw.senses;
 return {id:word,word,status:'draft',version:1,...pick(raw,ENTRY_KEYS),senses};
}
export function checkDraft(entry,{words={},books=[],basicWords=null}={}){
 const structure=validateEntries([entry]);
 if(structure.length)return {errors:structure,warnings:[]};
 const own=entriesToWords([entry],{statuses:['draft']});
 const clash=Object.keys(own).filter(id=>Object.hasOwn(words,id));
 if(clash.length)return {errors:clash.map(id=>id+' 词条已存在'),warnings:[]};
 const r=checkContent({books,words:{...words,...own}},{basicWords});
 const mine=list=>list.filter(e=>Object.hasOwn(own,e.id)).map(e=>e.id+' '+e.message);
 return {errors:mine(r.errors),warnings:mine(r.warnings)};
}
// Every entry ID in content/words/ (any status) or another draft file, and
// every alias, is taken. Structurally valid entries also join the sentence
// checks, so a draft cannot reuse an unpublished entry's sentences.
export function collectKnown({words={},aliases={}},lists=[]){
 const known={...words},reserved=new Set(Object.keys(aliases));
 for(const list of lists)for(const e of list){
  if(typeof e?.id!=='string')continue;
  reserved.add(e.id);
  if(validateEntries([e]).length)continue;
  for(const [id,w] of Object.entries(entriesToWords([e],{statuses:CONTENT_STATUSES})))if(!Object.hasOwn(known,id))known[id]=w;
 }
 return {words:known,reserved};
}
export function readDraftFiles(dir,{exclude}={}){
 if(!fs.existsSync(dir))return [];
 const lists=[],skip=exclude&&path.resolve(exclude);
 for(const name of fs.readdirSync(dir).filter(n=>n.endsWith('.json')).sort()){
  const file=path.resolve(dir,name);if(file===skip)continue;
  let list;try{list=JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){throw new Error('草稿文件无法解析 '+name+'：'+error.message);}
  if(!Array.isArray(list))throw new Error('草稿文件必须是数组 '+name);
  lists.push(list);
 }
 return lists;
}
const userPrompt=item=>'请为这个单词写词条：'+JSON.stringify(item);
const retryPrompt=errors=>'上一版有以下问题，请修正后重新输出完整的 JSON 对象：\n'+errors.map(e=>'- '+e).join('\n');

// `request(messages)` returns the model's text; it retries endpoint failures
// itself, so a failure here ends the word without a content retry, and one
// marked `fatal` ends the run. Accepted drafts join the known words, so later
// drafts in the same run cannot reuse their sentences; `onAccept` receives all
// accepted entries after each one.
export async function draftEntries(items,{request,words={},books=[],reserved=[],basicWords=null,log=()=>{},onAccept=()=>{}}){
 const accepted=[],failed=[],skipped=[],pending=[],known={...words},taken=new Set(reserved);
 let aborted=null;
 for(const item of items){
  if(aborted){pending.push(item.word);continue;}
  if(Object.hasOwn(known,item.word)||taken.has(item.word)){skipped.push(item.word);log({word:item.word,result:'skipped'});continue;}
  const messages=[{role:'system',content:SYSTEM_PROMPT},{role:'user',content:userPrompt(item)}];
  let errors=[],done=false;
  for(let attempt=1;attempt<=2;attempt++){
   let text;
   try{text=await request(messages);}catch(error){errors=[error.message];if(error.fatal)aborted=error.message;break;}
   let entry=null,warnings=[];
   try{
    entry=normalizeDraft(parseModelJSON(text),item.word);
    const result=checkDraft(entry,{words:known,books,basicWords});
    if(result.errors.length){errors=result.errors;entry=null;}else warnings=result.warnings;
   }catch(error){errors=[error.message];entry=null;}
   if(entry){
    accepted.push({entry,attempts:attempt,warnings});Object.assign(known,entriesToWords([entry],{statuses:['draft']}));done=true;
    await onAccept(accepted.map(a=>a.entry));break;
   }
   if(attempt<2)messages.push({role:'assistant',content:text||'(无输出)'},{role:'user',content:retryPrompt(errors)});
  }
  if(!done)failed.push({word:item.word,errors});
  log({word:item.word,result:done?'accepted':'failed'});
 }
 return {accepted,failed,skipped,pending,aborted};
}

// Rate limits, timeouts and server errors are worth resending; other client
// errors (bad key, unknown model, unsupported parameter) fail every word.
const RETRY_STATUS=new Set([408,409,425,429]);
const apiError=(message,flags)=>Object.assign(new Error(message),Object.fromEntries(Object.entries(flags).filter(([,v])=>v!==undefined&&v!==false)));
function retryAfter(res){
 const v=res.headers?.get?.('retry-after'),n=Number(v);
 return v&&Number.isFinite(n)&&n>=0?Math.min(n*1000,60000):undefined;
}
export function createRequest({url=DEFAULT_URL,key,model,temperature,fetch=globalThis.fetch,timeoutMs=60000,retries=2,backoffMs=2000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const once=async messages=>{
  let res;
  try{res=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({model,messages,...temperature!==undefined&&{temperature}}),signal:AbortSignal.timeout(timeoutMs)});}
  catch(error){throw apiError(error?.name==='TimeoutError'?'模型接口超时（'+Math.round(timeoutMs/1000)+' 秒）':'无法连接模型接口：'+(error?.message||error),{retry:true});}
  if(!res.ok){
   let detail='';try{detail=(await res.text()).slice(0,200);}catch{}
   const retry=RETRY_STATUS.has(res.status)||res.status>=500;
   throw apiError('模型接口返回 '+res.status+(detail?'：'+detail:''),{retry,fatal:!retry,wait:retryAfter(res)});
  }
  let data;try{data=await res.json();}catch{throw apiError('模型接口返回的不是 JSON',{retry:true});}
  const text=data?.choices?.[0]?.message?.content;
  if(typeof text!=='string')throw apiError('模型接口返回格式无法识别',{});
  return text;
 };
 return async messages=>{
  for(let attempt=0;;attempt++){
   try{return await once(messages);}
   catch(error){if(!error.retry||attempt>=retries)throw error;await sleep(error.wait??backoffMs*2**attempt);}
  }
 };
}

export function parseArgs(argv){
 const positional=[];let out=null,force=false;
 for(let i=0;i<argv.length;i++){
  const a=argv[i];
  if(a==='--out'){out=argv[++i];if(!out||out.startsWith('-'))return null;}
  else if(a==='--force')force=true;
  else if(a.startsWith('-'))return null;
  else positional.push(a);
 }
 return positional.length===1?{list:positional[0],out,force}:null;
}
export function readTemperature(value){
 if(value===undefined||value==='')return undefined;
 const t=Number(value);
 if(!Number.isFinite(t)||t<0||t>2)throw new Error('WORDTRAIL_AI_TEMPERATURE 应为 0 到 2 之间的数字：'+value);
 return t;
}

export async function main(argv,env=process.env,{fetch=globalThis.fetch,print=console.log,sleep,draftsDir=path.join(root,'content','drafts')}={}){
 const args=parseArgs(argv);
 if(!args){print(USAGE);return 1;}
 if(!env.WORDTRAIL_AI_KEY||!env.WORDTRAIL_AI_MODEL){print(JSON.stringify({draft:'skipped',reason:'未配置模型接口：需要环境变量 WORDTRAIL_AI_KEY 和 WORDTRAIL_AI_MODEL，可选 WORDTRAIL_AI_URL（默认 '+DEFAULT_URL+'）和 WORDTRAIL_AI_TEMPERATURE'}));return 0;}
 let temperature;
 try{temperature=readTemperature(env.WORDTRAIL_AI_TEMPERATURE);}catch(error){print(JSON.stringify({draft:'refused',reason:error.message}));return 1;}
 const items=parseWordList(fs.readFileSync(args.list,'utf8'));
 const target=path.resolve(args.out||path.join(draftsDir,path.basename(args.list).replace(/\.[^.]*$/,'')+'.json'));
 if(fs.existsSync(target)&&!args.force){print(JSON.stringify({draft:'refused',reason:'输出文件已存在，加 --force 覆盖',out:target}));return 1;}
 const c=catalog();
 const {words,reserved}=collectKnown(c,[readEntries(),...readDraftFiles(draftsDir,{exclude:target})]);
 const request=createRequest({url:env.WORDTRAIL_AI_URL||DEFAULT_URL,key:env.WORDTRAIL_AI_KEY,model:env.WORDTRAIL_AI_MODEL,temperature,fetch,...sleep&&{sleep}});
 // Written through a temporary file after every accepted word, so an
 // interrupted run keeps everything that already passed.
 const save=entries=>{fs.mkdirSync(path.dirname(target),{recursive:true});const tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(entries,null,2)+'\n');fs.renameSync(tmp,target);};
 const result=await draftEntries(items,{request,words,books:c.books,reserved,basicWords:readBasicWords(),log:row=>print(JSON.stringify(row)),onAccept:save});
 const written=result.accepted.length>0;
 print(JSON.stringify({draft:written?'written':'empty',out:written?target:null,accepted:result.accepted.map(a=>({word:a.entry.word,attempts:a.attempts,warnings:a.warnings})),failed:result.failed,skipped:result.skipped,...result.pending.length?{pending:result.pending}:{},...result.aborted?{aborted:result.aborted}:{}}));
 return result.failed.length||result.pending.length?1:0;
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))process.exitCode=await main(process.argv.slice(2));
