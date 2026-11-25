// AI first drafts for new words (docs/product-plan.md 2.4).
// Usage: node scripts/draft-content.mjs <word-list.txt> [--out <file.json>] [--force]
// The list has one word per line, optionally "word|释义提示"; lines starting with
// # are comments. The model endpoint is OpenAI-compatible chat completions,
// configured by WORDTRAIL_AI_URL (optional), WORDTRAIL_AI_KEY and
// WORDTRAIL_AI_MODEL. Without a key or model the script explains and exits
// without writing anything, so builds never depend on it.
// Every draft gets status "draft" and is checked with the same structure and
// content rules as the build; a draft with errors is retried once with the
// errors. Drafts are written to content/drafts/ by default, outside
// content/words/, so nothing reaches a build until an editor reviews it.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {validateEntries,entriesToWords} from '../shared/core.mjs';
import {checkContent} from './content-checks.mjs';
import {catalog} from './validate-content.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
export const DEFAULT_URL='https://api.openai.com/v1/chat/completions';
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
// The model cannot choose IDs or status: the entry ID is the requested word,
// sense IDs follow the word / word~N rule and every draft starts as version 1.
export function normalizeDraft(raw,word){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('模型输出不是 JSON 对象');
 const {id,status,version,retired,senses,...rest}=raw;
 return {id:word,...rest,word,status:'draft',version:1,senses:Array.isArray(senses)?senses.map((s,i)=>({...s,id:i===0?word:word+'~'+(i+1)})):senses};
}
export function checkDraft(entry,{words={},books=[]}={}){
 const structure=validateEntries([entry]);
 if(structure.length)return {errors:structure,warnings:[]};
 const own=entriesToWords([entry],{statuses:['draft']});
 const clash=Object.keys(own).filter(id=>Object.hasOwn(words,id));
 if(clash.length)return {errors:clash.map(id=>id+' 词条已存在'),warnings:[]};
 const r=checkContent({books,words:{...words,...own}});
 const mine=list=>list.filter(e=>Object.hasOwn(own,e.id)).map(e=>e.id+' '+e.message);
 return {errors:mine(r.errors),warnings:mine(r.warnings)};
}
const userPrompt=item=>'请为这个单词写词条：'+JSON.stringify(item);
const retryPrompt=errors=>'上一版有以下问题，请修正后重新输出完整的 JSON 对象：\n'+errors.map(e=>'- '+e).join('\n');

// `request(messages)` returns the model's text. Accepted drafts join the known
// words, so later drafts in the same run cannot reuse their sentences.
export async function draftEntries(items,{request,words={},books=[],log=()=>{}}){
 const accepted=[],failed=[],skipped=[],known={...words};
 for(const item of items){
  if(Object.hasOwn(known,item.word)){skipped.push(item.word);log({word:item.word,result:'skipped'});continue;}
  const messages=[{role:'system',content:SYSTEM_PROMPT},{role:'user',content:userPrompt(item)}];
  let errors=[],done=false;
  for(let attempt=1;attempt<=2;attempt++){
   let text='';
   try{
    text=await request(messages);
    const entry=normalizeDraft(parseModelJSON(text),item.word),result=checkDraft(entry,{words:known,books});
    if(!result.errors.length){accepted.push({entry,attempts:attempt,warnings:result.warnings});Object.assign(known,entriesToWords([entry],{statuses:['draft']}));done=true;break;}
    errors=result.errors;
   }catch(error){errors=[error.message];}
   if(attempt<2)messages.push({role:'assistant',content:text||'(无输出)'},{role:'user',content:retryPrompt(errors)});
  }
  if(!done)failed.push({word:item.word,errors});
  log({word:item.word,result:done?'accepted':'failed'});
 }
 return {accepted,failed,skipped};
}

export function createRequest({url=DEFAULT_URL,key,model,fetch=globalThis.fetch,timeoutMs=60000}){
 return async messages=>{
  const res=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({model,messages,temperature:0.7}),signal:AbortSignal.timeout(timeoutMs)});
  if(!res.ok){let detail='';try{detail=(await res.text()).slice(0,200);}catch{}throw new Error('模型接口返回 '+res.status+(detail?'：'+detail:''));}
  let data;try{data=await res.json();}catch{throw new Error('模型接口返回的不是 JSON');}
  const text=data?.choices?.[0]?.message?.content;
  if(typeof text!=='string')throw new Error('模型接口返回格式无法识别');
  return text;
 };
}

export async function main(argv,env=process.env,{fetch=globalThis.fetch,print=console.log}={}){
 const positional=[];let out=null,force=false;
 for(let i=0;i<argv.length;i++){if(argv[i]==='--out')out=argv[++i];else if(argv[i]==='--force')force=true;else positional.push(argv[i]);}
 if(!positional[0]||out===undefined){print('用法：node scripts/draft-content.mjs <词表.txt> [--out <输出.json>] [--force]');return 1;}
 if(!env.WORDTRAIL_AI_KEY||!env.WORDTRAIL_AI_MODEL){print(JSON.stringify({draft:'skipped',reason:'未配置模型接口：需要环境变量 WORDTRAIL_AI_KEY 和 WORDTRAIL_AI_MODEL，可选 WORDTRAIL_AI_URL（默认 '+DEFAULT_URL+'）'}));return 0;}
 const items=parseWordList(fs.readFileSync(positional[0],'utf8'));
 const target=path.resolve(out||path.join(root,'content','drafts',path.basename(positional[0]).replace(/\.[^.]*$/,'')+'.json'));
 if(fs.existsSync(target)&&!force){print(JSON.stringify({draft:'refused',reason:'输出文件已存在，加 --force 覆盖',out:target}));return 1;}
 const c=catalog();
 const request=createRequest({url:env.WORDTRAIL_AI_URL||DEFAULT_URL,key:env.WORDTRAIL_AI_KEY,model:env.WORDTRAIL_AI_MODEL,fetch});
 const result=await draftEntries(items,{request,words:c.words,books:c.books,log:row=>print(JSON.stringify(row))});
 if(result.accepted.length){fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(result.accepted.map(a=>a.entry),null,2)+'\n');}
 print(JSON.stringify({draft:result.accepted.length?'written':'empty',out:result.accepted.length?target:null,accepted:result.accepted.map(a=>({word:a.entry.word,attempts:a.attempts,warnings:a.warnings})),failed:result.failed,skipped:result.skipped}));
 return result.failed.length?1:0;
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))process.exitCode=await main(process.argv.slice(2));
