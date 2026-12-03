// Pure protocol helpers. This module never reads credentials, calls a model,
// writes drafts, creates human evidence or publishes reference dictionary data.
import {createHash,randomBytes} from 'node:crypto';
import {normalize,validateEntries,entriesToWords,optionReference} from '../shared/core.mjs';
import {questionChoices,meaningChoices} from '../shared/presentation.mjs';
import {normalizeDraft,draftItem,checkDraft} from './draft-content.mjs';
import {entryHash} from './content-workbench.mjs';

export const BATCH_SIZE=5;
export const MAX_BANK_SIZE=24;
export const COMPACT_PROTOCOL_VERSION='compact-batch-single-sense-v2';
export const COMPACT_GENERATION_PROMPT=[
 'Write original English vocabulary practice for Chinese learners. Return the requested JSON only, one entry per input id, no extra entries.',
 'Each entry teaches ONE common sense matching its reference part of speech. Give US/UK IPA, real inflections only, 3 distinct contexts, 3 distractor sense IDs from bank, and short collocations.',
 'If reference.taughtMeaning is present, teach only that supplied meaning. Follow reference.notes to exclude other senses.',
 'Each context: 6-18 English words, exactly one ____, ending .?!; natural Chinese translation ending 。？！, no Latin letters. Inserting the unchanged headword must be grammatical. Use base-form verbs and singular nouns.',
 'English facts, causes or contrasts must exclude every distractor, without relying on Chinese. Reject generic sentences accepting several words. Substitute all 3 distractors mentally into all 3 sentences.',
 'Choose each word\'s 3 distractors ONLY from its allowedDistractors. Match part of speech, difficulty and semantic category; avoid cheap abstract-versus-concrete mismatches. Chinese labels must differ. Do not reuse the same three IDs for two entries, even in another order.',
 'Bank IDs are identifiers, not words. Never invent an ID or use the target, its variants or another sense of its spelling.',
 'Forms contain only this lexeme\'s inflections for the taught sense, no more/most phrases or derivatives. Match translation exactly; do not invent gender/age. Output draft content only, never approval.'
].join('\n');
export const COMPACT_REVIEW_PROMPT=[
 'BLIND_CONTEXT_REVIEW compact-v1. Judge every independent English sentence without guessing any intended answer.',
 'For EACH row, choose ALL choices that make the complete sentence grammatical and natural in ordinary usage. Choose [] if none. Do not invent a story or rare technical meaning to rescue a choice.',
 'Return {"rows":[{"id":"row id","chosen":["choice id"]}]} with exactly one judgement for every row, no omissions or extras.',
 'No explanation for a normal single choice. For zero/multiple choices or a definite language defect, add reason of at most 120 characters. Report problems only; no per-choice reasoning or long matrix.'
].join('\n');
export const COMPACT_PROTOCOL_HASH=createHash('sha256').update([COMPACT_PROTOCOL_VERSION,COMPACT_GENERATION_PROMPT,COMPACT_REVIEW_PROMPT,JSON.stringify({batchSize:BATCH_SIZE,maxBankSize:MAX_BANK_SIZE}),'validator-v1-exact-rows-published-bank-all-meaning-options',...[
 json,onlyKeys,integer,compatiblePos,partOfSpeech,itemsOf,lexemes,validPublished,candidateIdsOf,allowedFor,random,shuffled,referenceOf,
 buildCandidateBank,bankFrom,compactGenerationMessages,compactGenerationSchema,normalizeBatch,lexicalErrors,checkReadyDraft,prepareCompactReview,compactReviewSchema,parseCompactReview
].map(fn=>fn.toString())].join('\0')).digest('hex');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const text=v=>typeof v==='string'&&!!v.trim();
const unique=values=>[...new Set(values)];
const digest=value=>createHash('sha256').update(String(value)).digest('hex');
const MAX_JSON_BYTES=256*1024;
function json(value){
 if(typeof value!=='string')return value;
 if(Buffer.byteLength(value,'utf8')>MAX_JSON_BYTES)throw new Error('协议 JSON 超过大小限制');
 const trimmed=value.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');
 try{return JSON.parse(trimmed);}catch{throw new Error('协议输出不是有效 JSON');}
}
function onlyKeys(value,keys,where){
 if(!object(value)||Object.keys(value).some(key=>!keys.includes(key)))throw new Error(where+' 包含未知字段或不是对象');
}
function integer(value,label,min,max){if(!Number.isSafeInteger(value)||value<min||value>max)throw new Error(label+' 必须为 '+min+' 至 '+max+' 的整数');return value;}
const POS={n:'n.',noun:'n.',v:'v.',vt:'v.',vi:'v.',verb:'v.',adj:'adj.',adjective:'adj.',adv:'adv.',adverb:'adv.',prep:'prep.',preposition:'prep.',conj:'conj.',conjunction:'conj.',pron:'pron.',pronoun:'pron.',det:'det.',determiner:'det.',num:'num.',numeral:'num.',abbr:'abbr.',abbreviation:'abbr.',interj:'interj.',interjection:'interj.',aux:'aux.',art:'art.'};
export function compatiblePos(value){return typeof value==='string'?POS[value.trim().toLowerCase().replace(/\.$/,'')]||null:null;}
function partOfSpeech(item){
 const sources=[item.pos,item.referencePos,item.reference?.pos,item.reference?.referencePos,item.hint];
 for(const source of sources){
  for(const value of Array.isArray(source)?source:[source]){
   const direct=compatiblePos(value);if(direct)return direct;
   const match=typeof value==='string'&&value.match(/\b(adj|adv|prep|conj|pron|det|num|abbr|interj|aux|art|vt|vi|n|v)\./i);if(match)return compatiblePos(match[0]);
  }
 }
 return null;
}
function itemsOf(items){
 if(!Array.isArray(items)||items.length<1||items.length>BATCH_SIZE)throw new Error('每批必须为 1 至 '+BATCH_SIZE+' 个词');
 const out=items.map(raw=>{const item=draftItem(raw);return {...raw,...item,id:raw.id??item.id??item.word};});
 if(new Set(out.map(item=>item.id)).size!==out.length||new Set(out.map(item=>normalize(item.word))).size!==out.length)throw new Error('批次词目 ID 或拼写重复');
 return out;
}
function lexemes(items){return new Set(items.flatMap(item=>[item.word,...item.variants||[]]).map(normalize));}
function validPublished(id,word){
 return object(word)&&text(id)&&text(word.word)&&text(word.meaning)&&/[\u3400-\u9fff]/.test(word.meaning)&&(!word.status||word.status==='published')&&!word.retired&&compatiblePos(word.pos)
  &&Array.isArray(word.contexts)&&word.contexts.length>=2&&word.contexts.every(ctx=>text(ctx?.cloze)&&text(ctx?.translation))
  &&Array.isArray(word.distractors)&&word.distractors.length>=3&&word.distractors.every(text);
}
function candidateIdsOf(item){
 if(item.candidateIds===undefined)return null;
 const ids=item.candidateIds;
 if(!Array.isArray(ids)||ids.length<4||ids.length>MAX_BANK_SIZE||!ids.every(text)||new Set(ids).size!==ids.length)throw new Error(item.id+' candidateIds 必须为4至24个不同的已发布义项 ID');
 return [...ids];
}
function allowedFor(item,bank){
 const pos=partOfSpeech(item),explicit=candidateIdsOf(item),byId=new Map(bank.map(ref=>[ref.id,ref]));
 if(explicit)for(const id of explicit)if(!byId.has(id)||byId.get(id).pos!==pos)throw new Error(item.id+' candidateIds 不在银行中或词性不符：'+id);
 return explicit??bank.filter(ref=>ref.pos===pos).map(ref=>ref.id);
}
// A seeded hash stream plus rejection sampling avoids answer-position or modulo
// bias. The seed is local audit data; no original IDs are sent as choice IDs.
function random(seed){let counter=0;return max=>{const range=0x100000000,limit=range-range%max;let value;do{value=Number.parseInt(digest(seed+'\0'+counter++).slice(0,8),16);}while(value>=limit);return value%max;};}
function shuffled(values,rng){const out=[...values];for(let i=out.length-1;i>0;i--){const j=rng(i+1);[out[i],out[j]]=[out[j],out[i]];}return out;}
function bankFrom(items,{publishedWords={},candidateBank}={}){
 const excluded=lexemes(items),bank=candidateBank??buildCandidateBank(items,{publishedWords});
 if(!Array.isArray(bank)||bank.length>MAX_BANK_SIZE)throw new Error('候选银行最多 '+MAX_BANK_SIZE+' 项');
 const ids=new Set(),spellings=new Set(),targets=new Set(items.map(item=>item.id));
 const out=bank.map(ref=>{
  const known=object(ref)&&Object.hasOwn(publishedWords,ref.id)?publishedWords[ref.id]:null;
  if(!known||!validPublished(ref.id,known))throw new Error('候选不是可解析的已发布义项：'+(ref?.id??'?'));
  const pos=compatiblePos(known.pos);
  if(ref.word!==known.word||ref.meaning!==known.meaning||compatiblePos(ref.pos)!==pos)throw new Error('候选银行内容与已发布义项不一致：'+ref.id);
  if(targets.has(ref.id)||[known.word,...known.variants||[]].some(word=>excluded.has(normalize(word))))throw new Error('候选包含目标 ID、拼写或变体：'+ref.id);
  if(ids.has(ref.id)||spellings.has(normalize(known.word)))throw new Error('候选银行包含重复 ID 或拼写');
  ids.add(ref.id);spellings.add(normalize(known.word));return {id:ref.id,word:known.word,pos,meaning:known.meaning.trim()};
 });
 for(const item of items)allowedFor(item,out);
 return out;
}
export function buildCandidateBank(items,{publishedWords={},perPos=8,maxCandidates=MAX_BANK_SIZE,seed='published-bank-v1'}={}){
 items=itemsOf(items);integer(perPos,'perPos',4,12);integer(maxCandidates,'maxCandidates',4,MAX_BANK_SIZE);
 const needed=unique(items.map(item=>{const pos=partOfSpeech(item);if(!pos)throw new Error('缺少常用义词性参考：'+item.id);return pos;}));
 if(needed.length*4>maxCandidates)throw new Error('候选上限不足以为每个词性提供四项');
 const excluded=lexemes(items),targets=new Set(items.map(item=>item.id)),rng=random(seed),bank=[],explicitIds=new Set();
 const automatic=unique(items.filter(item=>candidateIdsOf(item)===null).map(partOfSpeech));
 for(const item of items)for(const id of candidateIdsOf(item)||[]){
  const word=Object.hasOwn(publishedWords,id)?publishedWords[id]:null;
  if(!validPublished(id,word))throw new Error(item.id+' candidateIds 不是可解析的已发布义项：'+id);
  if(compatiblePos(word.pos)!==partOfSpeech(item))throw new Error(item.id+' candidateIds 词性不符：'+id);
  if(targets.has(id)||[word.word,...word.variants||[]].some(word=>excluded.has(normalize(word))))throw new Error(item.id+' candidateIds 包含目标 ID、拼写或变体：'+id);
  if(!explicitIds.has(id)){explicitIds.add(id);bank.push({id,word:word.word,pos:compatiblePos(word.pos),meaning:word.meaning.trim()});}
 }
 if(bank.length>maxCandidates)throw new Error('candidateIds 的 union 超过候选银行上限 '+maxCandidates);
 // Validate the explicit union before scanning automatic candidates. Exact
 // per-word pools are retained, never silently trimmed or replaced by random IDs.
 bankFrom(items.filter(item=>candidateIdsOf(item)!==null),{publishedWords,candidateBank:bank});
 if(!automatic.length)return shuffled(bank,rng);
 const groups=new Map(automatic.map(pos=>[pos,[]]));
 const seenWords=new Set(bank.map(ref=>normalize(ref.word))),seenMeanings=new Set(bank.map(ref=>normalize(ref.meaning)));
 for(const [id,word] of shuffled(Object.entries(publishedWords).sort(([a],[b])=>a.localeCompare(b)),rng)){
  if(!validPublished(id,word))continue;const pos=compatiblePos(word.pos);
  if(!groups.has(pos)||targets.has(id)||[word.word,...word.variants||[]].some(word=>excluded.has(normalize(word))))continue;
  const spelling=normalize(word.word),meaning=normalize(word.meaning);
  if(seenWords.has(spelling)||seenMeanings.has(meaning))continue;
  seenWords.add(spelling);seenMeanings.add(meaning);groups.get(pos).push({id,word:word.word,pos,meaning:word.meaning.trim()});
 }
 for(const [pos,list] of groups)if(list.length+bank.filter(ref=>ref.pos===pos).length<4)throw new Error('已发布同词性候选不足：'+pos+' ('+(list.length+bank.filter(ref=>ref.pos===pos).length)+'/4)');
 for(let i=0;i<perPos&&bank.length<maxCandidates;i++)for(const pos of automatic){if(bank.length>=maxCandidates)break;if(bank.filter(ref=>ref.pos===pos).length>=perPos)continue;const ref=groups.get(pos).shift();if(ref)bank.push(ref);}
 for(const pos of automatic)if(bank.filter(ref=>ref.pos===pos).length<4)throw new Error('显式 union 后剩余容量不足以补齐同词性候选：'+pos);
 return bankFrom(items,{publishedWords,candidateBank:shuffled(bank,rng)});
}
function referenceOf(item){
 const pos=partOfSpeech(item);if(!pos)throw new Error('缺少常用义词性参考：'+item.id);
 const meanings=text(item.meaning)?[item.meaning]:(item.reference?.referenceMeanings??item.referenceMeanings??(item.hint?[item.hint]:[]));
 const list=(Array.isArray(meanings)?meanings:[meanings]).filter(text).slice(0,3).map(value=>value.trim().slice(0,70));
 const pronunciation=item.reference?.pronunciation??item.reference?.phonetic;
 return {pos,meanings:list,...text(item.meaning)&&{taughtMeaning:item.meaning.trim().slice(0,70)},...text(item.hint)&&{notes:item.hint.trim().slice(0,140)},...object(pronunciation)&&{ipa:Object.fromEntries(['us','uk'].filter(key=>text(pronunciation[key])).map(key=>[key,pronunciation[key].slice(0,60)]))}};
}
export function compactGenerationMessages(items,options={}){
 items=itemsOf(items);const bank=bankFrom(items,options);
 const words=items.map(item=>{const reference=referenceOf(item),allowedDistractors=allowedFor(item,bank);if(allowedDistractors.length<4)throw new Error('候选银行同词性不足四项：'+item.id);return {id:item.id,word:item.word,...item.kind&&item.kind!=='word'&&{kind:item.kind},reference,allowedDistractors};});
 return [{role:'system',content:COMPACT_GENERATION_PROMPT},{role:'user',content:JSON.stringify({words,bank:bank.map(({id,word,pos,meaning})=>[id,word,pos,meaning])})}];
}
export function compactGenerationSchema(items,options={}){
 items=itemsOf(items);const bank=bankFrom(items,options),str={type:'string'};
 const fields={id:{type:'string',enum:items.map(item=>item.id)},phonetic:{type:'object',properties:{us:str,uk:str},required:['us','uk'],additionalProperties:false},forms:{type:'array',items:str},sense:{type:'object',properties:{pos:{type:'string',enum:unique(bank.map(ref=>ref.pos))},meaning:str,contexts:{type:'array',minItems:3,maxItems:3,items:{type:'object',properties:{cloze:str,translation:str},required:['cloze','translation'],additionalProperties:false}},distractors:{type:'array',minItems:3,maxItems:3,items:{type:'string',enum:bank.map(ref=>ref.id)}},collocations:{type:'array',items:str}},required:['pos','meaning','contexts','distractors','collocations'],additionalProperties:false}};
 return {type:'object',properties:{entries:{type:'array',minItems:items.length,maxItems:items.length,items:{type:'object',properties:fields,required:Object.keys(fields),additionalProperties:false}}},required:['entries'],additionalProperties:false};
}
export function normalizeBatch(raw,items,options={}){
 items=itemsOf(items);const bank=bankFrom(items,options),byId=new Map(bank.map(ref=>[ref.id,ref]));raw=json(raw);onlyKeys(raw,['entries'],'批次');
 if(!Array.isArray(raw.entries)||raw.entries.length!==items.length)throw new Error('返回条目数与请求不一致');
 const requested=new Map(items.map(item=>[item.id,item])),results=new Map(),triples=new Map();
 for(const value of raw.entries){
  onlyKeys(value,['id','phonetic','forms','sense'],'词条');
  if(!requested.has(value.id)||results.has(value.id))throw new Error('返回了未知或重复词条 ID：'+value.id);
  const item=requested.get(value.id),sense=value.sense;onlyKeys(sense,['pos','meaning','contexts','distractors','collocations'],'义项');
  const pos=compatiblePos(sense.pos);if(!pos||pos!==partOfSpeech(item))throw new Error('生成词性与常用义参考不一致：'+value.id);
  if(!Array.isArray(sense.contexts)||sense.contexts.length!==3)throw new Error('每个词必须恰好三条语境');
  for(const ctx of sense.contexts)onlyKeys(ctx,['cloze','translation'],'语境');
  if(!Array.isArray(sense.distractors)||sense.distractors.length!==3||new Set(sense.distractors).size!==3)throw new Error('每个词必须使用三个不同的候选 ID');
  for(const id of sense.distractors)if(!byId.has(id)||byId.get(id).pos!==pos)throw new Error('使用银行外或词性不符候选：'+id);
  const allowed=new Set(allowedFor(item,bank));for(const id of sense.distractors)if(!allowed.has(id))throw new Error(value.id+' 使用自身 candidateIds 子池外的候选：'+id);
  const triple=JSON.stringify([...sense.distractors].sort());if(triples.has(triple))throw new Error(value.id+' 与 '+triples.get(triple)+' 重复使用完全相同的干扰项三元组');triples.set(triple,value.id);
  if(!Array.isArray(value.forms)||!object(value.phonetic)||!Array.isArray(sense.collocations))throw new Error('词条缺少 forms、phonetic 或 collocations');
  const entry=normalizeDraft({phonetic:value.phonetic,forms:value.forms,senses:[{...sense,pos,contexts:sense.contexts.map((ctx,index)=>({...ctx,level:index+1}))}]},item);
  const errors=validateEntries([entry]);if(errors.length)throw new Error(errors.join('；'));results.set(item.id,entry);
 }
 return items.map(item=>results.get(item.id));
}
function lexicalErrors(entry,words,{books=[],basicWords=null}={}){
 const own=entry.senses.map(s=>s.id),known=Object.fromEntries(Object.entries(words).filter(([id])=>!own.includes(id)));
 const checked=checkDraft(entry,{words:known,books,basicWords}),errors=[...checked.errors];
 for(const form of entry.forms||[])if(/\s/.test(form)||/^(?:more|most)\b/i.test(form))errors.push(entry.id+' forms 含词组而非单词屈折变化：'+form);
 for(const sense of entry.senses){
  if(!/[\u3400-\u9fff]/.test(sense.meaning)||/[A-Za-z]/.test(sense.meaning))errors.push(sense.id+' 目标释义必须为中文');
  for(const [index,context] of sense.contexts.entries())if(/[A-Za-z]/.test(context.translation))errors.push(sense.id+' 语境'+(index+1)+' 译文含英文字母');
  const refIds=[sense.id,...sense.distractors],refs=refIds.map(id=>optionReference({words},id));
  for(const [index,ref] of refs.entries()){
   if(!Object.hasOwn(words,refIds[index])||!text(ref.meaning))errors.push(sense.id+' 缺少可练词条及中文释义：'+refIds[index]);
   if(index&&(!compatiblePos(sense.pos)||compatiblePos(words[refIds[index]]?.pos)!==compatiblePos(sense.pos)))errors.push(sense.id+' 干扰项词性不相容：'+refIds[index]);
  }
  if(new Set(refs.map(ref=>normalize(ref.word))).size!==refs.length)errors.push(sense.id+' 英文选项拼写重复');
  try{
   const q={options:refs.map(ref=>ref.word),optionRefs:refs,answerId:sense.id,meaning:sense.meaning};questionChoices({words},q);
   const labels=meaningChoices({words},q).map(choice=>normalize(choice.label));if(new Set(labels).size!==labels.length)errors.push(sense.id+' 所有认义选项的中文释义必须互不相同');
  }catch(error){errors.push(sense.id+' '+error.message);}
 }
 return {errors:unique(errors),warnings:checked.warnings};
}
export function checkReadyDraft(entry,{publishedWords={},batchEntries=[],candidateBank,books=[],basicWords=null}={}){
 const errors=validateEntries([entry]);if(entry?.status!=='draft')errors.push('只接受 draft，不创建人工通过或发布状态');
 if(errors.length)return {ok:false,errors,warnings:[],humanReviewed:false,publicationApproved:false};
 const candidates=new Map();for(const e of [...batchEntries,entry]){
  if(!e||typeof e.id!=='string')continue;
  if(candidates.has(e.id)&&entryHash(candidates.get(e.id))!==entryHash(e))errors.push('同批 ID 内容冲突：'+e.id);
  candidates.set(e.id,e);
 }
 const good=[];for(const e of candidates.values()){
  const bad=validateEntries([e]);if(bad.length||e.status!=='draft'){if(e.id===entry.id)errors.push(...bad);continue;}
  const own=entriesToWords([e],{statuses:['draft']});
  if(Object.keys(own).some(id=>Object.hasOwn(publishedWords,id))){errors.push(e.id+' 与已发布义项 ID 冲突');continue;}good.push(e);
 }
 const published=Object.fromEntries(Object.entries(publishedWords).filter(([id,word])=>validPublished(id,word)));
 const words={...published,...entriesToWords(good,{statuses:['draft']})};
 const checked=lexicalErrors(entry,words,{books,basicWords});errors.push(...checked.errors);
 const unavailable=new Map(good.map(e=>[e.id,lexicalErrors(e,words,{books,basicWords}).errors]));
 // Propagate invalid dependencies to a fixed point. Complete mutually dependent
 // drafts can be practiced together; a reference gloss or broken draft cannot
 // make an otherwise unplayable dependency look ready.
 for(let pass=0;pass<good.length;pass++){
  let changed=false;
  for(const e of good){
   if(unavailable.get(e.id).length)continue;
   for(const id of e.senses.flatMap(s=>s.distractors)){
    if(Object.hasOwn(published,id))continue;
    const dependency=good.find(value=>value.senses.some(s=>s.id===id));
    if(dependency&&unavailable.get(dependency.id).length){unavailable.set(e.id,['同批依赖不可练：'+id]);changed=true;break;}
   }
  }
  if(!changed)break;
 }
 const ownIds=new Set(entry.senses.map(s=>s.id)),dependencies=unique(entry.senses.flatMap(s=>s.distractors).filter(id=>!ownIds.has(id)&&!Object.hasOwn(published,id)));
 for(const id of dependencies){
  const dependency=good.find(e=>e.senses.some(s=>s.id===id));
  if(!dependency)continue;
  const bad=unavailable.get(dependency.id);if(bad.length)errors.push('同批依赖不可练 '+id+'：'+bad.join('；'));
 }
 if(candidateBank){
  try{const bank=bankFrom([entry],{publishedWords,candidateBank}),allowed=new Set(bank.map(ref=>ref.id));for(const sense of entry.senses)for(const id of sense.distractors)if(!allowed.has(id))errors.push('使用银行外候选：'+id);}catch(error){errors.push(error.message);}
 }
 return {ok:!errors.length,errors:unique(errors),warnings:checked.warnings,dependencies,humanReviewed:false,publicationApproved:false};
}
export function prepareCompactReview(entries,{publishedWords={},seed=randomBytes(16).toString('hex')}={}){
 if(!Array.isArray(entries)||!entries.length||entries.length>BATCH_SIZE)throw new Error('盲审批次必须为 1 至 '+BATCH_SIZE+' 条');
 const errors=validateEntries(entries);if(errors.length)throw new Error(errors.join('；'));
 for(const entry of entries){const checked=checkReadyDraft(entry,{publishedWords,batchEntries:entries});if(!checked.ok)throw new Error(checked.errors.join('；'));}
 const words={...publishedWords,...entriesToWords(entries,{statuses:['draft']})},rng=random(seed),rows=[];
 for(const entry of entries)for(const sense of entry.senses)for(const [index,context] of sense.contexts.entries()){
  const id='c_'+digest(seed+'\0row\0'+entry.id+'\0'+sense.id+'\0'+index).slice(0,24);
  const choices=shuffled([sense.id,...sense.distractors].map(senseId=>({id:'o_'+digest(seed+'\0'+id+'\0'+senseId).slice(0,24),senseId,word:words[senseId].word})),rng);
  rows.push({id,entryId:entry.id,senseId:sense.id,context:index+1,entryHash:entryHash(entry),cloze:context.cloze,expectedChoiceId:choices.find(choice=>choice.senseId===sense.id).id,choices});
 }
 const ordered=shuffled(rows,rng),payload={rows:ordered.map(row=>({id:row.id,sentence:row.cloze,choices:row.choices.map(({id,word})=>({id,word}))}))};
 const manifest={version:COMPACT_PROTOCOL_VERSION,protocolHash:COMPACT_PROTOCOL_HASH,rows:ordered,humanReviewed:false};
 return {messages:[{role:'system',content:COMPACT_REVIEW_PROMPT},{role:'user',content:JSON.stringify(payload)}],manifest,protocolHash:COMPACT_PROTOCOL_HASH};
}
export function compactReviewSchema(){return {type:'object',properties:{rows:{type:'array',items:{type:'object',properties:{id:{type:'string'},chosen:{type:'array',items:{type:'string'}},reason:{type:'string',maxLength:120}},required:['id','chosen','reason'],additionalProperties:false}}},required:['rows'],additionalProperties:false};}
export function parseCompactReview(raw,manifest){
 if(manifest?.protocolHash!==COMPACT_PROTOCOL_HASH||manifest?.version!==COMPACT_PROTOCOL_VERSION||!Array.isArray(manifest.rows)||!manifest.rows.length)throw new Error('盲审 manifest 版本或内容无效');
 raw=json(raw);onlyKeys(raw,['rows'],'盲审');if(!Array.isArray(raw.rows)||raw.rows.length!==manifest.rows.length)throw new Error('每个 context 必须恰好一条 judgement row');
 const expected=new Map(manifest.rows.map(row=>[row.id,row])),seen=new Set(),issues=[],judgements=[];
 for(const row of raw.rows){
  onlyKeys(row,['id','chosen','reason'],'judgement');const original=expected.get(row.id);
  if(!original||seen.has(row.id))throw new Error('盲审 row ID 未知或重复');seen.add(row.id);
  if(!Array.isArray(row.chosen)||new Set(row.chosen).size!==row.chosen.length||row.chosen.some(id=>!original.choices.some(choice=>choice.id===id)))throw new Error('chosen 包含未知或重复 choice ID');
  if(row.reason!==undefined&&typeof row.reason!=='string')throw new Error('reason 必须为字符串');
  const reason=(row.reason||'').trim();if([...reason].length>120)throw new Error('异常 reason 不得超过120字符');
  if(row.chosen.length!==1&&!reason)throw new Error('零答案或多答案必须给出简短异常 reason');
  const matches=row.chosen.length===1&&row.chosen[0]===original.expectedChoiceId;
  const type=row.chosen.length>1?'multiple-answers':!row.chosen.length?'no-answer':!matches?'wrong-answer':reason?'language':null;
  const judgement={id:row.id,entryId:original.entryId,senseId:original.senseId,context:original.context,chosen:[...row.chosen],reason,expectedChoiceId:original.expectedChoiceId,matches};judgements.push(judgement);
  if(type)issues.push({entryId:original.entryId,senseId:original.senseId,context:original.context,type,detail:reason||'唯一选中的选项与本地目标不一致',rowId:row.id,chosen:[...row.chosen]});
 }
 return {ok:issues.length===0,issues,judgements,protocolHash:COMPACT_PROTOCOL_HASH,humanReviewed:false,publicationApproved:false};
}
