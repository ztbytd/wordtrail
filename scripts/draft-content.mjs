// AI first drafts for new words (docs/product-plan.md 2.4).
// Usage: node scripts/draft-content.mjs <word-list.txt> [--out <file.json>] [--force] [--no-review]
// The list has one word per line, optionally "word|释义提示"; lines starting with
// # are comments. The model endpoint is OpenAI-compatible chat completions,
// configured by WORDTRAIL_AI_URL (optional), WORDTRAIL_AI_KEY,
// WORDTRAIL_AI_MODEL, WORDTRAIL_AI_REVIEW_MODEL (optional, defaults to the
// drafting model), WORDTRAIL_AI_TEMPERATURE (optional, 0–2; the model's
// default when unset) and WORDTRAIL_AI_TIMEOUT (optional, seconds per request,
// default 300). Without a key or model the script explains and exits
// without writing anything, so builds never depend on it.
// Every draft gets status "draft", keeps only the fields of the entry format
// and is checked with the same structure and content rules as the build, with
// the length, ending, similarity, distractor part-of-speech and derived-form
// warnings treated as errors. A draft that passes is then reviewed by the model
// in a separate conversation: base form in the blank, distractors that also
// fit, unnatural senses, translations and forms. Problems confined to later
// senses drop those senses; any other problem sends the draft back with the
// list, up to three attempts in all. Endpoint failures are not content errors:
// timeouts, rate limits and 5xx are resent with backoff, and a configuration
// error (401, 404, …) stops the run. Words already taken in content/words/ (any
// status), in other draft files or by an alias are skipped. Drafts are written
// to content/drafts/ by default, outside content/words/, after every accepted
// word, so nothing reaches a build until an editor reviews it and an
// interrupted run keeps what already passed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomBytes,randomInt} from 'node:crypto';
import {validateEntries,entriesToWords,CONTENT_STATUSES} from '../shared/core.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {checkContent} from './content-checks.mjs';
import {catalog,readEntries,readBasicWords} from './validate-content.mjs';
import {stableEntryId} from './import-dictionary.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
export const DEFAULT_URL='https://api.openai.com/v1/chat/completions';
export const USAGE='用法：node scripts/draft-content.mjs <词表.txt> [--out <输出.json>] [--force] [--no-review]';
export const SYSTEM_PROMPT=[
 '你是英语词汇学习应用的内容编辑，为准备四级、六级和广东普通专升本公共英语的中国学生编写原创词条初稿。输入给出词书与义项提示时必须遵守。',
 '只输出一个 JSON 对象，不要输出其他文字。格式：',
 '{"word":"单词原形","phonetic":{"us":"/…/","uk":"/…/"},"forms":["屈折变化"],"senses":[{"pos":"v.","meaning":"中文释义","contexts":[{"cloze":"含一个 ____ 的英文例句。","translation":"中文译文。","level":1}],"distractors":["干扰词"],"collocations":["常用搭配"]}]}',
 '规则：',
 '- 默认只写 1 个义项，选这个词在四六级中最常考的意思。只有第二个意思同样常考、而且与第一个明显不同（例如词性不同）时才写第 2 个；拿不准就不写。',
 '- 释义不超过 12 个汉字，近义释义用全角分号分隔。',
 '- 每个义项 3 条语境，由易到难，level 从 1 开始；每句 6 到 18 个英文单词，恰好一个 ____。',
 '- 判分只接受单词原形：把原形原样填进空位，句子必须完全合乎语法。动词空位放在 to、can、will、should、must、please 之后，或用 I、you、we、they 作主语的一般现在时；不要写需要过去式、第三人称单数、-ing 或被动语态的句子（例如 "Last week he ____ the dog."、"It was ____ by the rain."、"They were ____ in the story."）。名词空位用单数，形容词用原级。',
 '- 空位以外的例句和译文都不能出现目标词或它的任何变形。',
 '- 英文例句只用半角标点，以 . ? ! 结尾；译文只用全角标点，以 。？！ 结尾，不含英文字母和全角字母数字。',
 '- 每个义项 4 个干扰项：与目标词同词性、难度接近，优先用四六级常见词，不能是近义词。逐句检查：每个干扰项填进该义项的每条例句后都必须明显说不通；只要有一句能说通（例如 "The new job offers a real ____." 里填 chance 也成立），就换掉这个干扰项。',
 '- 语境本身必须给出事实、因果或转折线索排除干扰项，不能依靠中文译文、老师的意图或预期答案。拒绝 "Many students find this ____ hard to remember." 这类任意名词都能填的泛句。',
 '- 正例思路：abnormal 可用 "The doctor called the result ____ because it was far outside the normal range."，句内异常范围的原因排除 typical/natural/ordinary；abbreviation 可用 "We write cm instead of centimeter; this shortened form is an ____."，用 kg/kilogram、cm/centimeter 的缩写与全称对照提供明确线索。不要照搬整句，需逐句替换全部干扰项确认。',
 '- forms 只写这个单词自己的屈折变化：动词的三单、过去式、过去分词、现在分词，名词复数，形容词单个单词的比较级和最高级。不写原形本身、派生词（如加 -ly、-ness、in-、un-）、more/most 词组或其他单词的变形；不规则变化必须写。',
 '- 译文忠实对应英文，不增不减，读起来是自然的中文。',
 '- 例句和译文必须原创，不使用真实人名、品牌和敏感话题。'
].join('\n');
export const REVIEW_PROMPT=[
 '你是英语词汇题的审校员。学习者看到带 ____ 的英文例句，要从“答案 + 干扰项”里选出答案或拼出答案，判分只接受单词原形。',
 '逐个义项、逐条例句检查下面五类问题，只报告确定的问题，不报告风格偏好：',
 '- form：filled 是把原形原样填进空位后的句子。它必须完全合乎语法；需要 -s、-ed、-ing、被动语态等变形才通顺的就是问题。',
 '- distractor：把任一干扰项原样填进该义项的任一例句，句子语法和意思都成立、可以当作正确答案。',
 '- sense：义项不是这个词的常用义，例句里的搭配不地道，或与同词其他义项意思重复。',
 '- translation：译文与英文意思不对应，有漏译、错译或增译。',
 '- forms：forms 里有派生词、词组、原形本身或其他单词的变形，或漏了不规则变化。',
 '只输出一个 JSON 对象：{"issues":[{"sense":"义项 id","context":例句序号（与例句无关时写 0）,"type":"form|distractor|sense|translation|forms","detail":"简短中文说明"}]}。没有问题时输出 {"issues":[]}。'
].join('\n');
const REVIEW_TYPES={form:'空位需要变形',distractor:'干扰项也能填',sense:'义项不当',translation:'译文不对应',forms:'变形有误'};

export function draftItem(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||typeof value.word!=='string')throw new Error('词表条目必须包含 word');
 const word=value.word.normalize('NFKC').replace(/\s+/g,' ').trim();
 if(!/^[\p{Script=Latin}][\p{Script=Latin}\p{M}0-9'. -]*$/u.test(word)||word.length>100)throw new Error('词表单词或短语无效：'+word);
 const id=value.id??stableEntryId(word);
 if(!/^[a-zA-Z][a-zA-Z0-9_'\-]{0,89}$/.test(id))throw new Error('词表 ID 无效');
 return {word,...id!==word&&{id},...value.kind&&{kind:value.kind},...value.caseSensitive!==undefined&&{caseSensitive:value.caseSensitive},
  ...value.variants&&{variants:value.variants},...value.hint&&{hint:value.hint},...value.bookIds&&{bookIds:value.bookIds},...value.sourceRefs&&{sourceRefs:value.sourceRefs}};
}
export function parseWordList(text){
 if(String(text).trim().startsWith('[')){
  const list=JSON.parse(text);if(!Array.isArray(list))throw new Error('词表必须为数组');
  const seen=new Set();return list.map(draftItem).filter(item=>{const id=item.id??item.word;if(seen.has(id))return false;seen.add(id);return true;});
 }
 const items=[],seen=new Set();
 for(const [index,raw] of String(text).split(/\r?\n/).entries()){
  const line=raw.trim();if(!line||line.startsWith('#'))continue;
  const [first,...rest]=line.split('|');const word=first.trim().toLowerCase(),hint=rest.join('|').trim();
  if(!/^[a-z][a-z' -]*$/.test(word))throw new Error('词表第 '+(index+1)+' 行单词无效：'+first.trim());
  if(seen.has(word))continue;seen.add(word);
  items.push(draftItem(hint?{word,hint}:{word}));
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
const ENTRY_KEYS=['phonetic','forms','variants'],SENSE_KEYS=['pos','meaning','contexts','distractors','collocations','phonetic'],CONTEXT_KEYS=['cloze','translation','level'];
const isObject=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o[k]!==undefined).map(k=>[k,o[k]]));
function pickSense(s,id){
 if(!isObject(s))return s;
 const out={id,...pick(s,SENSE_KEYS)};
 if(Array.isArray(out.contexts))out.contexts=out.contexts.map(c=>isObject(c)?pick(c,CONTEXT_KEYS):c);
 return out;
}
const senseId=(word,i)=>i===0?word:word+'~'+(i+1);
// The model cannot choose IDs or status: the entry ID is the requested word,
// sense IDs follow the word / word~N rule and every draft starts as version 1.
// The headword itself and repeats are dropped from forms.
export function normalizeDraft(raw,requested){
 if(!isObject(raw))throw new Error('模型输出不是 JSON 对象');
 const item=typeof requested==='string'?draftItem({word:requested}):draftItem(requested),word=item.word,id=item.id??word;
 const senses=Array.isArray(raw.senses)?raw.senses.map((s,i)=>pickSense(s,senseId(id,i))):raw.senses;
 const extra=pick(raw,ENTRY_KEYS);
 if(Array.isArray(extra.forms)){
  const seen=new Set([word]);
  extra.forms=extra.forms.map(f=>typeof f==='string'?f.trim():f).filter(f=>{if(typeof f!=='string')return true;const k=f.toLowerCase();if(seen.has(k))return false;seen.add(k);return true;});
  if(!extra.forms.length)delete extra.forms;
 }
 return {id,word,status:'draft',version:1,...extra,...item.kind&&{kind:item.kind},...item.caseSensitive!==undefined&&{caseSensitive:item.caseSensitive},...item.variants&&{variants:item.variants},senses};
}
// Warnings an editor would have to fix anyway block a draft, so the model
// rewrites it instead.
const STRICT=new Set(['derived-form','length','ending','similar','distractor-pos']);
export function checkDraft(entry,{words={},books=[],basicWords=null}={}){
 const structure=validateEntries([entry]);
 if(structure.length)return {errors:structure,warnings:[]};
 const own=entriesToWords([entry],{statuses:['draft']});
 const clash=Object.keys(own).filter(id=>Object.hasOwn(words,id));
 if(clash.length)return {errors:clash.map(id=>id+' 词条已存在'),warnings:[]};
 const all={...words,...own},r=checkContent({books,words:all},{basicWords,focusIds:Object.keys(own)});
 const mine=list=>list.filter(e=>Object.hasOwn(own,e.id)),text=e=>e.id+' '+e.message,warnings=mine(r.warnings);
 // Meaning questions show each distractor's Chinese meaning; one the catalog
 // cannot label would break the question once published.
 const glossless=[];
 for(const s of entry.senses)for(const d of s.distractors){try{meaningChoices({words:all},{options:[d],answer:null});}catch{glossless.push(s.id+' 干扰项 '+d+' 在词库中没有中文释义，发布前需补充，否则认义题无法显示');}}
 return {errors:[...mine(r.errors),...warnings.filter(e=>STRICT.has(e.rule))].map(text),warnings:[...warnings.filter(e=>!STRICT.has(e.rule)).map(text),...glossless]};
}
export function reviewInput(entry){
 return JSON.stringify({word:entry.word,forms:entry.forms||[],senses:entry.senses.map(s=>({id:s.id,pos:s.pos,meaning:s.meaning,distractors:s.distractors,
  contexts:s.contexts.map((c,i)=>({no:i+1,cloze:c.cloze,filled:c.cloze.replace('____',entry.word),translation:c.translation}))}))});
}
export function parseReview(text){
 const r=parseModelJSON(text);
 if(!Array.isArray(r?.issues))throw new Error('复核输出格式无法识别');
 return r.issues.map(i=>{
  if(!isObject(i)||typeof i.detail!=='string'||!i.detail.trim())throw new Error('复核输出格式无法识别');
  return {sense:typeof i.sense==='string'?i.sense:null,context:Number.isInteger(i.context)&&i.context>0?i.context:0,type:Object.hasOwn(REVIEW_TYPES,i.type)?i.type:'other',detail:i.detail.trim().slice(0,200)};
 });
}
// Review runs in its own conversation so the reviewer never sees the drafting
// instructions it is checking. An unreadable verdict is asked for once more;
// endpoint errors propagate like drafting errors.
export const EVIDENCE_PROMPT=[
 '进行对抗性审校。把每个 alternatives 中的 filled 当作独立英文句子，只判断语法和常见语义是否自然成立。',
 '不要用中文译文、目标词、预期答案或题目意图排除本来能成立的干扰项。例如 subject、sentence、method 填入后只要存在自然的常用解读就判 plausible:true。',
 '自然常见解读须符合日常语言和该完整句子的搭配，不用牵强拟人、临时造义、罕见专业义或另加长篇情境强行救句。例如 her weather/hobby sounds local 不能仅凭可编故事就视为正常用法。纯粹能造出语法结构不足以判true。',
 'issues只列确定存在的问题。认为“无问题”“不构成plausible”“没有distractor问题”时不得写进issues；没有问题就issues:[]，正常说明写在矩阵reason。不要把排除问题的理由误当成问题。',
 '每个义项的每条例句×每个干扰项必须有一行矩阵证据，不得省略或重复。逐字复制 sense/context/distractor/filled，填写 plausible 布尔值和具体 reason。',
 '输出 {"issues":[原有五类问题],"matrix":[{"sense":"义项ID","context":1,"distractor":"干扰项ID","filled":"完整替换句","plausible":false,"reason":"明确说明语法、搭配或常识语义为何不能成立"}]}。',
 '任何 plausible:true 都是 distractor 问题，必须报告。issues:[] 不能替代矩阵。矩阵全部填完后再提交。'
].join('\n');
function reviewAlternatives(entry,words){
 return entry.senses.flatMap(sense=>sense.contexts.flatMap((context,index)=>sense.distractors.map(distractor=>({sense:sense.id,context:index+1,distractor,filled:context.cloze.replace('____',words[distractor]?.word??distractor)}))));
}
export function validateReviewEvidence(entry,value,{words={}}={}){
 const expected=reviewAlternatives(entry,words),key=row=>JSON.stringify([row.sense,row.context,row.distractor]),byKey=new Map(expected.map(row=>[key(row),row])),seen=new Set();
 if(!Array.isArray(value.matrix)||value.matrix.length!==expected.length)throw new Error('对抗矩阵必须完整覆盖每句与每个干扰项');
 const text=value=>String(value).normalize('NFKC').replace(/\s+/g,' ').trim();
 for(const row of value.matrix){
  if(!isObject(row)||typeof row.plausible!=='boolean'||typeof row.reason!=='string'||row.reason.trim().length<4)throw new Error('对抗矩阵缺少布尔判定或具体理由');
  validateReasonConsistency(row);
  const id=key(row),original=byKey.get(id);if(!original||seen.has(id)||text(row.filled)!==text(original.filled))throw new Error('对抗矩阵包含重复、未知或替换不一致的句子');seen.add(id);
 }
 return value.matrix.map(row=>({sense:row.sense,context:row.context,distractor:row.distractor,filled:row.filled,plausible:row.plausible,reason:row.reason.trim()}));
}
// Reject explicit contradictions, while allowing a grammatical construction
// to be rejected for unnatural meaning or collocation. This is a consistency
// guard; linguistic truth still comes from the independent review.
export function validateReasonConsistency({plausible,reason}){
 const text=String(reason),negative=/(?:语义|搭配|解读|用法)[^。；;]{0,16}(?:不自然|不成立|牵强|生硬|错误)|\b(?:semantically unnatural|unnatural meaning|implausible meaning|not a natural (?:reading|sentence))\b/i;
 if(plausible===false&&/(?:原句意|目标词|原意|预期答案)|\b(?:intended meaning|target word|expected answer)\b/i.test(text))throw new Error('invalid-review: rejecting a candidate by an assumed intended answer is not independent evidence');
 for(const clause of text.split(/[。；;]/)){
  const semanticPositive=/(?:语义|句意)[^。；;]{0,40}(?:可以成立|能够成立|自然成立)|(?<!不)(?:属于|构成|具有)(?:一种|一个)?[^。；;]{0,12}自然(?:的)?(?:常见|常用)?解读|\b(?:is|remains|sounds)\s+(?:a\s+)?(?:perfectly\s+)?(?:natural|plausible)(?:\s+(?:and\s+)?common)?\s*(?:reading|sentence|interpretation)?\b/i.test(clause);
  const generalPositive=/(?:句子|表达|读法)[^。；;]{0,16}(?:可以成立|能够成立|完全自然)|\b(?:can|does) work (?:naturally|in (?:a )?common usage)\b/i.test(clause);
  const negated=/(?:不|没|无|非)(?:属于|构成|具有)|\b(?:is|sounds|remains)\s+not\b/i.test(clause);
  if(plausible===false&&!negated&&(semanticPositive||generalPositive&&!negative.test(clause)))throw new Error('invalid-review: plausible=false contradicts an explicitly affirmative reason');
 }
 if(plausible===true&&/^(?:不成立|无法成立|语法错误|语义不自然|cannot form a natural sentence|this sentence is ungrammatical)/i.test(text.trim()))throw new Error('invalid-review: plausible=true contradicts an explicitly negative reason');
}

export const BLIND_CONTEXT_PROMPT=[
 'BLIND_CONTEXT_REVIEW',
 'Evaluate every candidate independently in each English cloze. There is no indicated intended answer. Do not infer an intended lesson or translate the sentence.',
 'For every context id and every option id, substitute that option word literally for ____ and decide whether the complete sentence has a natural, ordinary grammatical and semantic reading.',
 'A natural reading is enough even if another word is also natural. Do not reject a reading because it differs from an assumed intended meaning. Do not rescue a sentence using contrived personification, invented meanings or an elaborate unusual story. Grammar alone is insufficient when the collocation or meaning is unnatural.',
 'Return JSON only: {"matrix":[{"context":"opaque context id","option":"opaque option id","filled":"the complete substituted sentence","plausible":true,"reason":"specific explanation in English"}]}.',
 'Cover every context-option pair exactly once, copy ids exactly, and include the entire substituted sentence. The boolean and explanation must agree. Do not choose a single best option; evaluate all options, including any that could work together.'
].join('\n');
const opaque=()=>randomBytes(12).toString('hex');
export function prepareBlindContextReview(entry,{words={},token=opaque,pick=randomInt}={}){
 const contexts=[],hidden=new Map(),used=new Set();
 const nextId=()=>{let id;do{id=token();}while(used.has(id));used.add(id);return id;};
 for(const sense of entry.senses)for(const [index,context] of sense.contexts.entries()){
  const pool=[{word:entry.word,target:true},...sense.distractors.map(id=>({word:words[id]?.word??id,distractor:id,target:false}))];
  for(let i=pool.length-1;i>0;i--){const j=pick(i+1);[pool[i],pool[j]]=[pool[j],pool[i]];}
  const id=nextId(),options=pool.map(candidate=>({id:nextId(),word:candidate.word}));
  contexts.push({id,cloze:context.cloze,options});hidden.set(id,{sense:sense.id,index:index+1,cloze:context.cloze,options:new Map(options.map((option,i)=>[option.id,{...pool[i],id:option.id}]))});
 }
 for(let i=contexts.length-1;i>0;i--){const j=pick(i+1);[contexts[i],contexts[j]]=[contexts[j],contexts[i]];}
 if(/\p{Script=Han}/u.test(JSON.stringify(contexts)))throw new Error('Blind review requires English clozes and option text');
 return {payload:{contexts},hidden};
}
export function validateBlindContextEvidence(prepared,value){
 const expected=[...prepared.hidden.values()].reduce((count,context)=>count+context.options.size,0),seen=new Set();
 if(!Array.isArray(value?.matrix)||value.matrix.length!==expected)throw new Error('invalid-review: matrix must cover every context-option pair');
 const clean=value=>String(value).normalize('NFKC').trim().replace(/\s+/g,' ');
 for(const row of value.matrix){
  if(!isObject(row)||typeof row.plausible!=='boolean'||typeof row.reason!=='string'||row.reason.trim().length<4)throw new Error('invalid-review: matrix requires a boolean and a specific reason');
  const context=prepared.hidden.get(row.context),option=context?.options.get(row.option),key=JSON.stringify([row.context,row.option]);
  if(!option||seen.has(key)||clean(row.filled)!==clean(context.cloze.replace('____',option.word)))throw new Error('invalid-review: duplicate, unknown, or incorrectly substituted matrix row');
  validateReasonConsistency(row);seen.add(key);
 }
 return value.matrix.map(row=>({...row,reason:row.reason.trim()}));
}
export function createBlindContextReview(request,{words={},onEvidence=()=>{},prepare=prepareBlindContextReview}={}){
 return async entry=>{
  const prepared=prepare(entry,{words}),messages=[{role:'system',content:BLIND_CONTEXT_PROMPT},{role:'user',content:JSON.stringify(prepared.payload)}];let last;
  for(let attempt=1;attempt<=2;attempt++){
   const text=await request(messages);let matrix,verdict;
   try{verdict=parseModelJSON(text);matrix=validateBlindContextEvidence(prepared,verdict);}
   catch(error){last=error;const detail=error.message.startsWith('invalid-review:')?error.message:'invalid-review: response must be a valid JSON object containing the complete matrix';await onEvidence({phase:'blind-context',entryId:entry.id,attempt,status:'invalid-review',error:detail,...Array.isArray(verdict?.matrix)&&{matrix:verdict.matrix},humanReviewed:false});messages.push({role:'user',content:'Return a complete, consistent matrix. '+detail});continue;}
   const issues=[];
   for(const row of matrix){const context=prepared.hidden.get(row.context),option=context.options.get(row.option);
    if(option.target&&!row.plausible)issues.push({sense:context.sense,context:context.index,type:'form',detail:'目标词填入后不自然：'+row.filled+'；'+row.reason});
    if(!option.target&&row.plausible)issues.push({sense:context.sense,context:context.index,type:'distractor',detail:option.distractor+' 也能填：'+row.filled+'；'+row.reason});
   }
   await onEvidence({phase:'blind-context',entryId:entry.id,attempt,status:issues.length?'rejected':'passed',contexts:prepared.payload.contexts,matrix,issues,humanReviewed:false});return issues;
  }
  throw new Error('盲审输出无法解析：'+last.message);
 };
}
export function createReview(request,{requireEvidence=false,words={},onEvidence=()=>{}}={}){
 if(requireEvidence){
  const blind=createBlindContextReview(request,{words,onEvidence});
  const metadataPrompt=REVIEW_PROMPT.split('\n').filter(line=>!line.startsWith('- distractor')).join('\n')+'\n本请求只核对目标义项、译文、变形与原形语法，不判断干扰项可填性。语境候选是否唯一由独立盲审负责；不要报告distractor问题。issues只列确定的问题，无问题说明不得列为issue。';
  return async entry=>{
   const messages=[{role:'system',content:metadataPrompt},{role:'user',content:'请审校这个词条：'+reviewInput(entry)}];let metadataIssues,last;
   for(let attempt=1;attempt<=2;attempt++){const text=await request(messages);try{metadataIssues=parseReview(text);break;}catch(error){last=error;}}
   if(!metadataIssues)throw new Error('复核输出无法解析：'+last.message);
   await onEvidence({phase:'metadata-review',entryId:entry.id,issues:metadataIssues,humanReviewed:false});
   const blindIssues=await blind(entry);return [...metadataIssues.filter(issue=>issue.type!=='distractor'),...blindIssues];
  };
 }
 return async entry=>{
  const messages=[{role:'system',content:REVIEW_PROMPT},{role:'user',content:'请审校这个词条：'+reviewInput(entry)}];
  let last;
  for(let k=0;k<2;k++){
   const text=await request(messages);try{return parseReview(text);}catch(error){last=error;}
  }
  throw new Error('复核输出无法解析：'+last.message);
 };
}
const describe=(entry,i)=>(i.sense||entry.id)+(i.context?' 语境'+i.context:'')+'：'+(REVIEW_TYPES[i.type]||'复核意见')+'，'+i.detail;
// Problems that only concern later senses drop those senses (renumbered, which
// is safe before publication); anything touching the first sense, the forms
// or an unknown sense sends the whole draft back.
export function applyReview(entry,issues){
 if(!issues.length)return {entry,errors:[],notes:[]};
 const ids=entry.senses.map(s=>s.id);
 if(issues.every(i=>i.type!=='forms'&&ids.indexOf(i.sense)>0)){
  const bad=new Set(issues.map(i=>i.sense));
  const senses=entry.senses.filter(s=>!bad.has(s.id)).map((s,k)=>({...s,id:senseId(entry.id,k)}));
  return {entry:{...entry,senses},errors:[],notes:issues.map(i=>'已删除义项 '+describe(entry,i))};
 }
 return {entry:null,errors:issues.map(i=>describe(entry,i)),notes:[]};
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
// marked `fatal` ends the run. `review(entry)` returns the reviewer's issues.
// Accepted drafts join the known words, so later drafts in the same run cannot
// reuse their sentences; `onAccept` receives all accepted entries after each one.
export async function draftEntries(items,{request,review=null,attempts=2,words={},books=[],reserved=[],basicWords=null,log=()=>{},onAccept=()=>{},onCandidate=()=>{}}){
 const accepted=[],failed=[],skipped=[],pending=[],known={...words},taken=new Set(reserved);
 let aborted=null;
 for(const item of items){
  if(aborted){pending.push(item.word);continue;}
  const entryId=item.id??item.word;
  if(Object.hasOwn(known,entryId)||taken.has(entryId)){skipped.push(item.word);log({word:item.word,result:'skipped'});continue;}
  const messages=[{role:'system',content:SYSTEM_PROMPT},{role:'user',content:userPrompt(item)}];
  let errors=[],done=false,stop=false;
  for(let attempt=1;attempt<=attempts&&!stop;attempt++){
   let text;
   try{text=await request(messages);}catch(error){errors=[error.message];if(error.fatal)aborted=error.message;break;}
   const check=entry=>{const r=checkDraft(entry,{words:known,books,basicWords});if(r.errors.length){errors=r.errors;return null;}return r;};
   let entry=null,candidate=null,warnings=[],qaOutcome='content-rejected',reviewIssues=[];
   try{entry=normalizeDraft(parseModelJSON(text),item);if(!validateEntries([entry]).length)candidate=entry;const r=check(entry);if(r)warnings=r.warnings;else entry=null;}catch(error){errors=[error.message];entry=null;}
   if(entry&&review){
    let issues;
    try{issues=await review(entry);}catch(error){errors=[error.message];if(error.fatal)aborted=error.message;entry=null;stop=true;qaOutcome='review-error';}
    if(issues){
     reviewIssues=issues;
     const outcome=applyReview(entry,issues);
     if(outcome.errors.length){errors=outcome.errors;entry=null;}
     else if(outcome.entry!==entry){const r=check(outcome.entry);entry=r?outcome.entry:null;if(r)warnings=[...r.warnings,...outcome.notes];}
    }
   }
   if(candidate)await onCandidate({entryId:candidate.id,entry:candidate,attempt,qaOutcome:entry?(review?(reviewIssues.length?'model-revised':'model-pass'):'not-reviewed'):qaOutcome==='review-error'?'review-error':reviewIssues.length?'model-rejected':'content-rejected',errors:entry?[]:[...errors],issues:reviewIssues,humanReviewed:false});
   if(entry){
    accepted.push({entry,attempts:attempt,warnings});Object.assign(known,entriesToWords([entry],{statuses:['draft']}));done=true;
    await onAccept(accepted.map(a=>a.entry));break;
   }
   if(!stop&&attempt<attempts)messages.push({role:'assistant',content:text||'(无输出)'},{role:'user',content:retryPrompt(errors)});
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
export function createRequest({url=DEFAULT_URL,key,model,temperature,reasoningEffort,maxTokens,onUsage=()=>{},fetch=globalThis.fetch,timeoutMs=60000,retries=2,backoffMs=2000,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 const once=async messages=>{
  let res;
  try{res=await fetch(url,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:JSON.stringify({model,messages,...temperature!==undefined&&{temperature},...reasoningEffort&&{reasoning_effort:reasoningEffort},...maxTokens&&{max_tokens:maxTokens}}),signal:AbortSignal.timeout(timeoutMs)});}
  catch(error){if(error?.budget)throw error;throw apiError(error?.name==='TimeoutError'?'模型接口超时（'+Math.round(timeoutMs/1000)+' 秒）':'无法连接模型接口：'+(error?.message||error),{retry:true});}
  if(!res.ok){
   let detail='';try{detail=(await res.text()).slice(0,200);}catch{}
   const retry=RETRY_STATUS.has(res.status)||res.status>=500;
   throw apiError('模型接口返回 '+res.status+(detail?'：'+detail:''),{retry,fatal:!retry,wait:retryAfter(res)});
  }
  // The timeout also covers reading the body: a reasoning model can start
  // answering at once and keep streaming past the limit, which must be
  // reported as a timeout rather than as a malformed reply.
  let data;try{data=await res.json();}catch(error){throw apiError(error?.name==='TimeoutError'||error?.name==='AbortError'?'模型接口超时（'+Math.round(timeoutMs/1000)+' 秒），回复未传完':'模型接口返回的不是 JSON',{retry:true});}
  const text=data?.choices?.[0]?.message?.content;
  if(typeof text!=='string')throw apiError('模型接口返回格式无法识别',{});
  onUsage(data.usage||{});
  if(data.choices[0].finish_reason==='length')throw apiError('模型回复达到输出上限，需要增加输出额度或减少内容',{});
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
 const positional=[];let out=null,force=false,review=true;
 for(let i=0;i<argv.length;i++){
  const a=argv[i];
  if(a==='--out'){out=argv[++i];if(!out||out.startsWith('-'))return null;}
  else if(a==='--force')force=true;
  else if(a==='--no-review')review=false;
  else if(a.startsWith('-'))return null;
  else positional.push(a);
 }
 return positional.length===1?{list:positional[0],out,force,review}:null;
}
export function readTemperature(value){
 if(value===undefined||value==='')return undefined;
 const t=Number(value);
 if(!Number.isFinite(t)||t<0||t>2)throw new Error('WORDTRAIL_AI_TEMPERATURE 应为 0 到 2 之间的数字：'+value);
 return t;
}

// Seconds per request; reasoning models can take minutes for one entry.
export const DEFAULT_TIMEOUT_SECONDS=300;
export function readTimeout(value){
 if(value===undefined||value==='')return DEFAULT_TIMEOUT_SECONDS*1000;
 const t=Number(value);
 if(!Number.isFinite(t)||t<=0||t>3600)throw new Error('WORDTRAIL_AI_TIMEOUT 应为 1 到 3600 之间的秒数：'+value);
 return Math.round(t*1000);
}

export async function main(argv,env=process.env,{fetch=globalThis.fetch,print=console.log,sleep,draftsDir=path.join(root,'content','drafts')}={}){
 if(env.WORDTRAIL_AI_PROVIDER==='openai'){print(JSON.stringify({draft:'refused',reason:'OpenAI配置请使用generate-vocabulary-openai.mjs；旧逐词多轮任务已禁用'}));return 1;}
 const args=parseArgs(argv);
 if(!args){print(USAGE);return 1;}
 if(!env.WORDTRAIL_AI_KEY||!env.WORDTRAIL_AI_MODEL){print(JSON.stringify({draft:'skipped',reason:'未配置模型接口：需要环境变量 WORDTRAIL_AI_KEY 和 WORDTRAIL_AI_MODEL，可选 WORDTRAIL_AI_URL（默认 '+DEFAULT_URL+'）、WORDTRAIL_AI_REVIEW_MODEL、WORDTRAIL_AI_TEMPERATURE 和 WORDTRAIL_AI_TIMEOUT（秒，默认 '+DEFAULT_TIMEOUT_SECONDS+'）'}));return 0;}
 let temperature,timeoutMs;
 try{temperature=readTemperature(env.WORDTRAIL_AI_TEMPERATURE);timeoutMs=readTimeout(env.WORDTRAIL_AI_TIMEOUT);}catch(error){print(JSON.stringify({draft:'refused',reason:error.message}));return 1;}
 const items=parseWordList(fs.readFileSync(args.list,'utf8'));
 const target=path.resolve(args.out||path.join(draftsDir,path.basename(args.list).replace(/\.[^.]*$/,'')+'.json'));
 if(fs.existsSync(target)&&!args.force){print(JSON.stringify({draft:'refused',reason:'输出文件已存在，加 --force 覆盖',out:target}));return 1;}
 const c=catalog();
 const {words,reserved}=collectKnown(c,[readEntries(),...readDraftFiles(draftsDir,{exclude:target})]);
 const endpoint={url:env.WORDTRAIL_AI_URL||DEFAULT_URL,key:env.WORDTRAIL_AI_KEY,temperature,timeoutMs,fetch,...env.WORDTRAIL_AI_REASONING_EFFORT&&{reasoningEffort:env.WORDTRAIL_AI_REASONING_EFFORT},...env.WORDTRAIL_AI_MAX_TOKENS&&{maxTokens:Number(env.WORDTRAIL_AI_MAX_TOKENS)},...sleep&&{sleep}};
 const request=createRequest({...endpoint,model:env.WORDTRAIL_AI_MODEL});
 const review=args.review?createReview(createRequest({...endpoint,model:env.WORDTRAIL_AI_REVIEW_MODEL||env.WORDTRAIL_AI_MODEL})):null;
 // Written through a temporary file after every accepted word, so an
 // interrupted run keeps everything that already passed.
 const save=entries=>{fs.mkdirSync(path.dirname(target),{recursive:true});const tmp=target+'.tmp';fs.writeFileSync(tmp,JSON.stringify(entries,null,2)+'\n');fs.renameSync(tmp,target);};
 const result=await draftEntries(items,{request,review,attempts:review?3:2,words,books:c.books,reserved,basicWords:readBasicWords(),log:row=>print(JSON.stringify(row)),onAccept:save});
 const written=result.accepted.length>0;
 print(JSON.stringify({draft:written?'written':'empty',out:written?target:null,review:!!review,accepted:result.accepted.map(a=>({word:a.entry.word,attempts:a.attempts,warnings:a.warnings})),failed:result.failed,skipped:result.skipped,...result.pending.length?{pending:result.pending}:{},...result.aborted?{aborted:result.aborted}:{}}));
 return result.failed.length||result.pending.length?1:0;
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))process.exitCode=await main(process.argv.slice(2));
