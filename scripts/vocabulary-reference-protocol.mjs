// Draft-only reference-backed protocol. A reference gloss is not a published
// word and never receives invented contexts to pass the published-word gate.
import {createHash,randomBytes} from 'node:crypto';
import {normalize,validateEntries,entriesToWords,optionReference} from '../shared/core.mjs';
import {questionChoices,meaningChoices} from '../shared/presentation.mjs';
import {draftItem,normalizeDraft} from './draft-content.mjs';
import {checkContent} from './content-checks.mjs';
import {entryHash} from './content-workbench.mjs';
import {compatiblePos,checkReadyDraft,COMPACT_REVIEW_PROMPT,COMPACT_PROTOCOL_HASH,COMPACT_PROTOCOL_VERSION,compactReviewSchema,parseCompactReview} from './vocabulary-batch-protocol.mjs';

export const REFERENCE_PROTOCOL_VERSION='reference-bank-draft-v1';
export const REFERENCE_GENERATION_PROMPT=[
 'Write original English vocabulary drafts for Chinese learners. Return one compact JSON entry per requested id, with ONE taught sense, exactly 3 contexts and 3 different allowed distractor IDs.',
 'The bank contains SOURCE REFERENCES, not published or practice-ready content. Never invent candidate IDs, contexts for candidates, publication status or approval.',
 'Use each reference.taughtMeaning as its exact Chinese label and keep its real POS. Each context is 6-18 English words with exactly one ____; inserting the unchanged headword must be grammatical. Use base-form verbs; inflect no target in the blank.',
 'English facts, causes or contrasts must rule out all distractors. Check all substitutions mentally. Use natural faithful Chinese translations without untranslated English; only the necessary X in X射线/X光/X线 is allowed. English ends .?! and Chinese ends 。？！.',
 'Choose only each word\'s allowedDistractors. Normally POS must match. Only an explicit determiner-slot family permits art./det./num. alternatives sharing a determiner grammar slot; their true POS remains unchanged.',
 'Do not reuse one unordered distractor triple across entries. Forms are only real inflections for the taught sense, not derivatives or more/most phrases. Keep correct kind/case metadata from input; output lexical content only.'
].join('\n');
export const REFERENCE_PROTOCOL_HASH=createHash('sha256').update([REFERENCE_PROTOCOL_VERSION,REFERENCE_GENERATION_PROMPT,COMPACT_PROTOCOL_HASH,...[
 hasUntranslatedLatin,validateReferenceBank,itemsOf,compatible,allowedFor,bankFor,buildReferenceCandidateBank,referenceGenerationMessages,referenceGenerationSchema,normalizeReferenceBatch,checkReferenceDraft,checkReferenceClosure,prepareReferenceReview,parseReferenceReview
].map(fn=>fn.toString())].join('\0')).digest('hex');
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&!!value.trim();
const sha=value=>createHash('sha256').update(String(value)).digest('hex');
const unique=values=>[...new Set(values)];
const familyPOS=new Set(['art.','det.','num.']);
function parseJSON(value){if(typeof value!=='string')return value;if(Buffer.byteLength(value,'utf8')>256*1024)throw new Error('参考协议 JSON 过大');try{return JSON.parse(value.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,''));}catch{throw new Error('参考协议不是有效 JSON');}}
function keys(value,names,label){if(!object(value)||Object.keys(value).some(key=>!names.includes(key)))throw new Error(label+' 包含未知字段');}
function sourceRefs(value){return Array.isArray(value)&&value.length>0&&value.every(ref=>object(ref)&&text(ref.sourceId)&&text(ref.entryId));}
function rng(seed){let counter=0;return max=>{const limit=0x100000000-0x100000000%max;let n;do{n=Number.parseInt(sha(seed+'\0'+counter++).slice(0,8),16);}while(n>=limit);return n%max;};}
function shuffle(values,random){const out=[...values];for(let i=out.length-1;i>0;i--){const j=random(i+1);[out[i],out[j]]=[out[j],out[i]];}return out;}
export function hasUntranslatedLatin(value){return /[A-Za-z]/.test(String(value??'').replace(/X(?=射线|光|线)/g,''));}

export function validateReferenceBank(value,{max=24}={}){
 if(!Array.isArray(value)||value.length>max)throw new Error('reference bank 大小无效');
 const ids=new Set(),words=new Set();
 return value.map(ref=>{
  if(!object(ref)||ref.status!=='reference'||!text(ref.id)||/[\s|]/.test(ref.id)||!text(ref.word)||!compatiblePos(ref.pos)||!text(ref.meaning)||!/[\u3400-\u9fff]/.test(ref.meaning)||hasUntranslatedLatin(ref.meaning)||!sourceRefs(ref.sourceRefs))throw new Error('候选必须有真实 reference 状态、POS、中文和 sourceRefs：'+(ref?.id||'?'));
  if(ref.contexts!==undefined||ref.senses!==undefined)throw new Error('reference 候选不能冒充有完整 contexts 的可练词条');
  if(ids.has(ref.id)||words.has(normalize(ref.word)))throw new Error('reference bank 的 ID 或拼写重复');ids.add(ref.id);words.add(normalize(ref.word));
  return {id:ref.id,word:ref.word,pos:compatiblePos(ref.pos),meaning:ref.meaning.trim(),status:'reference',sourceRefs:structuredClone(ref.sourceRefs),...ref.source&&{source:structuredClone(ref.source)}};
 });
}
function itemsOf(items){
 if(!Array.isArray(items)||!items.length||items.length>5)throw new Error('参考批次需1至5词');
 const out=items.map(raw=>{const item=draftItem(raw),pos=compatiblePos(raw.pos);if(!pos||!text(raw.meaning)||!/[\u3400-\u9fff]/.test(raw.meaning)||hasUntranslatedLatin(raw.meaning)||!sourceRefs(raw.sourceRefs))throw new Error('目标缺少真实 POS、窄义中文或来源');
  if(raw.candidateFamily!==undefined&&(raw.candidateFamily!=='determiner-slot'||!familyPOS.has(pos)))throw new Error('不支持的显式 candidateFamily');
  if(raw.candidateIds!==undefined&&(!Array.isArray(raw.candidateIds)||raw.candidateIds.length<4||!raw.candidateIds.every(text)||new Set(raw.candidateIds).size!==raw.candidateIds.length))throw new Error('candidateIds 至少4项且不能重复');
  return {...raw,...item,id:raw.id??item.id??item.word,pos,meaning:raw.meaning.trim()};});
 if(new Set(out.map(item=>item.id)).size!==out.length||new Set(out.map(item=>normalize(item.word))).size!==out.length)throw new Error('目标 ID 或拼写重复');return out;
}
function compatible(item,ref){return item.pos===ref.pos||item.candidateFamily==='determiner-slot'&&familyPOS.has(item.pos)&&familyPOS.has(ref.pos);}
function allowedFor(item,bank){
 const eligible=bank.filter(ref=>compatible(item,ref)),byId=new Map(eligible.map(ref=>[ref.id,ref]));
 const ids=item.candidateIds??eligible.map(ref=>ref.id);
 if(ids.length<4||ids.some(id=>!byId.has(id)))throw new Error(item.id+' 缺少4个同POS或显式兼容槽的参考候选');return ids;
}
function bankFor(items,referenceBank){
 const bank=validateReferenceBank(referenceBank),excluded=new Set(items.flatMap(item=>[item.word,...item.variants||[]]).map(normalize)),ids=new Set(items.map(item=>item.id));
 if(bank.some(ref=>ids.has(ref.id)||excluded.has(normalize(ref.word))))throw new Error('reference bank 不能包含本批目标或变体');
 for(const item of items)allowedFor(item,bank);return bank;
}
export function buildReferenceCandidateBank(items,{references=[],perPos=8,maxCandidates=24,seed='source-reference-bank'}={}){
 items=itemsOf(items);if(!Number.isInteger(perPos)||perPos<4||perPos>12||!Number.isInteger(maxCandidates)||maxCandidates<4||maxCandidates>24)throw new Error('参考银行容量设置无效');
 const all=validateReferenceBank(references,{max:20000}),excluded=new Set(items.flatMap(item=>[item.word,...item.variants||[]]).map(normalize)),targetIds=new Set(items.map(item=>item.id)),random=rng(seed);
 const eligible=shuffle(all.filter(ref=>!targetIds.has(ref.id)&&!excluded.has(normalize(ref.word))),random),byId=new Map(eligible.map(ref=>[ref.id,ref])),bank=[];
 for(const item of items)for(const id of item.candidateIds||[]){if(!byId.has(id)||!compatible(item,byId.get(id)))throw new Error('显式参考候选缺失或槽不兼容：'+id);if(!bank.some(ref=>ref.id===id))bank.push(byId.get(id));}
 if(bank.length>maxCandidates)throw new Error('显式参考 union 超过24候选');
 const automatic=items.filter(item=>item.candidateIds===undefined);
 for(let round=0;round<perPos&&bank.length<maxCandidates;round++)for(const item of automatic){
  if(bank.length>=maxCandidates)break;if(bank.filter(ref=>compatible(item,ref)).length>=perPos)continue;
  const ref=eligible.find(ref=>compatible(item,ref)&&!bank.some(selected=>selected.id===ref.id));if(ref)bank.push(ref);
 }
 return bankFor(items,shuffle(bank,random));
}
export function referenceGenerationMessages(items,{referenceBank}={}){
 items=itemsOf(items);const bank=bankFor(items,referenceBank);
 const words=items.map(item=>({id:item.id,word:item.word,...item.kind&&{kind:item.kind},...item.caseSensitive!==undefined&&{caseSensitive:item.caseSensitive},reference:{pos:item.pos,taughtMeaning:item.meaning,...text(item.hint)&&{notes:item.hint.slice(0,180)}},...item.candidateFamily&&{candidateFamily:item.candidateFamily},allowedDistractors:allowedFor(item,bank)}));
 return [{role:'system',content:REFERENCE_GENERATION_PROMPT},{role:'user',content:JSON.stringify({words,bank:bank.map(({id,word,pos,meaning,status})=>({id,word,pos,meaning,status})),bankIsPublished:false,dependenciesRequireCompleteDrafts:true})}];
}
export function referenceGenerationSchema(items,{referenceBank}={}){
 items=itemsOf(items);const bank=bankFor(items,referenceBank),string={type:'string'};
 const sense={type:'object',properties:{pos:{type:'string',enum:unique(items.map(item=>item.pos))},meaning:string,contexts:{type:'array',minItems:3,maxItems:3,items:{type:'object',properties:{cloze:string,translation:string},required:['cloze','translation'],additionalProperties:false}},distractors:{type:'array',minItems:3,maxItems:3,items:{type:'string',enum:bank.map(ref=>ref.id)}},collocations:{type:'array',items:string}},required:['pos','meaning','contexts','distractors','collocations'],additionalProperties:false};
 return {type:'object',properties:{entries:{type:'array',minItems:items.length,maxItems:items.length,items:{type:'object',properties:{id:{type:'string',enum:items.map(item=>item.id)},phonetic:{type:'object',properties:{us:string,uk:string},required:['us','uk'],additionalProperties:false},forms:{type:'array',items:string},sense},required:['id','phonetic','forms','sense'],additionalProperties:false}}},required:['entries'],additionalProperties:false};
}
export function normalizeReferenceBatch(raw,items,{referenceBank}={}){
 items=itemsOf(items);const bank=bankFor(items,referenceBank),byId=new Map(items.map(item=>[item.id,item])),results=new Map(),triples=new Set();raw=parseJSON(raw);keys(raw,['entries'],'参考批次');
 if(!Array.isArray(raw.entries)||raw.entries.length!==items.length)throw new Error('参考批次数量不一致');
 for(const value of raw.entries){
  keys(value,['id','phonetic','forms','sense'],'参考词条');const item=byId.get(value.id);if(!item||results.has(item.id))throw new Error('参考词条 ID 未知或重复');
  const sense=value.sense;keys(sense,['pos','meaning','contexts','distractors','collocations'],'参考义项');
  if(compatiblePos(sense.pos)!==item.pos||normalize(sense.meaning)!==normalize(item.meaning))throw new Error('参考目标的真实POS或窄义标签被改变');
  if(!Array.isArray(sense.contexts)||sense.contexts.length!==3||!Array.isArray(sense.distractors)||sense.distractors.length!==3||new Set(sense.distractors).size!==3)throw new Error('每词恰需3条语境和3个不同候选');
  for(const context of sense.contexts)keys(context,['cloze','translation'],'参考语境');
  const allowed=new Set(allowedFor(item,bank));if(sense.distractors.some(id=>!allowed.has(id)))throw new Error('参考候选超出本词真实POS或兼容槽');
  const triple=JSON.stringify([...sense.distractors].sort());if(triples.has(triple))throw new Error('同批不能重复干扰项三元组');triples.add(triple);
  if(!Array.isArray(value.forms)||!object(value.phonetic)||!Array.isArray(sense.collocations))throw new Error('参考词条缺少词汇字段');
  const entry=normalizeDraft({phonetic:value.phonetic,forms:value.forms,senses:[{...sense,pos:item.pos,contexts:sense.contexts.map((context,index)=>({...context,level:index+1}))}]},item),errors=validateEntries([entry]);
  if(errors.length)throw new Error(errors.join('；'));results.set(item.id,entry);
 }
 return items.map(item=>results.get(item.id));
}
export function checkReferenceDraft(entry,{referenceBank=[],item,publishedWords={},batchEntries=[],books=[],basicWords=null}={}){
 const errors=validateEntries([entry]),warnings=[];
 if(entry?.status!=='draft')errors.push('reference 协议只接受draft');
 if(errors.length)return {ok:false,errors,warnings,dependenciesPending:[],requiresClosure:true,humanReviewed:false,publicationApproved:false};
 const bank=validateReferenceBank(referenceBank),byId=new Map(bank.map(ref=>[ref.id,ref]));
 const actualItems=[...batchEntries,entry].filter(value=>value?.status==='draft'&&!validateEntries([value]).length),actual={...publishedWords,...entriesToWords(actualItems,{statuses:['draft']})};
 const ownIds=entry.senses.map(sense=>sense.id);
 for(const id of ownIds)if(Object.hasOwn(publishedWords,id))errors.push('目标与已发布ID冲突：'+id);
 const optionGlosses=Object.fromEntries(bank.map(ref=>[ref.id,{word:ref.word,meaning:ref.meaning}]));
 const catalog={words:actual,books,optionGlosses},quality=checkContent(catalog,{focusIds:ownIds,basicWords});
 const strict=new Set(['length','ending','similar','derived-form']);
 errors.push(...quality.errors.map(error=>error.id+' '+error.message),...quality.warnings.filter(warning=>strict.has(warning.rule)).map(warning=>warning.id+' '+warning.message));warnings.push(...quality.warnings.filter(warning=>!strict.has(warning.rule)).map(warning=>warning.id+' '+warning.message));
 const dependenciesPending=[],candidateSources=[],compatibility=[];
 for(const sense of entry.senses){
  const target={pos:compatiblePos(sense.pos),candidateFamily:item?.candidateFamily};
  if(!/[\u3400-\u9fff]/.test(sense.meaning)||hasUntranslatedLatin(sense.meaning))errors.push('目标义项必须保留中文标签');
  if(item&&(entry.id!==item.id||entry.word!==item.word||target.pos!==compatiblePos(item.pos)||normalize(sense.meaning)!==normalize(item.meaning)))errors.push('目标身份、POS或窄义与来源输入不一致');
  if(item?.candidateFamily!==undefined&&(item.candidateFamily!=='determiner-slot'||!familyPOS.has(target.pos)))errors.push('不支持的目标兼容槽');
  if(sense.contexts.length!==3||sense.distractors.length!==3)errors.push('参考目标必须有3条完整语境和3个候选');
  for(const context of sense.contexts)if(hasUntranslatedLatin(context.translation))errors.push('译文含未翻译的英文字母');
  for(const form of entry.forms||[])if(/\s/.test(form))errors.push('forms 含词组');
  for(const id of sense.distractors){
   const ref=byId.get(id);if(!ref){errors.push('缺少真实reference候选：'+id);continue;}
   if(!compatible(target,ref))errors.push('候选真实POS不相容：'+id);
   if(normalize(ref.word)===normalize(entry.word)||listVariants(entry).includes(normalize(ref.word)))errors.push('候选是目标或变体：'+id);
   if(item?.candidateIds&&!item.candidateIds.includes(id))errors.push('候选不在本词子池：'+id);
   candidateSources.push(structuredClone(ref));compatibility.push({id,targetPos:target.pos,candidatePos:ref.pos,family:item?.candidateFamily??null});
   const full=actual[id];
   if(!full)dependenciesPending.push({id,reason:'complete-entry-missing',sourceRefs:structuredClone(ref.sourceRefs)});
   else if(normalize(full.word)!==normalize(ref.word)||compatiblePos(full.pos)!==ref.pos||normalize(full.meaning)!==normalize(ref.meaning)){
    errors.push('完整依赖义项与reference不一致：'+id);dependenciesPending.push({id,reason:'reference-sense-mismatch',sourceRefs:structuredClone(ref.sourceRefs)});
   }
  }
  const refs=[{id:sense.id,word:entry.word,meaning:sense.meaning},...sense.distractors.map(id=>optionReference(catalog,id))];
  if(new Set(refs.map(ref=>normalize(ref.word))).size!==refs.length)errors.push('英文选项重复');
  try{const question={options:refs.map(ref=>ref.word),optionRefs:refs,answerId:sense.id,meaning:sense.meaning};questionChoices(catalog,question);const labels=meaningChoices(catalog,question).map(choice=>normalize(choice.label));if(new Set(labels).size!==labels.length)errors.push('认义选项的中文标签重复');}catch(error){errors.push(error.message);}
 }
 return {ok:errors.length===0,entryId:entry.id,entryHash:entryHash(entry),errors:unique(errors),warnings:unique(warnings),candidateSources,compatibility,dependenciesPending,directDependenciesPresent:dependenciesPending.length===0,dependenciesClosed:false,closureStatus:'not-checked',requiresClosure:true,requiresHumanReview:true,humanReviewed:false,publicationApproved:false};
}
const listVariants=entry=>(entry.variants||[]).map(normalize);
export function checkReferenceClosure(entries,{referenceBank=[],publishedWords={},books=[],basicWords=null}={}){
 const bank=validateReferenceBank(referenceBank),structure=validateEntries(entries),words={...publishedWords,...entriesToWords(structure.length?[]:entries,{statuses:['draft']})},pending=[],issues=[...structure],checks=[];
 for(const entry of structure.length?[]:entries){
  const checked=checkReadyDraft(entry,{publishedWords,batchEntries:entries,books,basicWords});checks.push({entryId:entry.id,...checked});issues.push(...checked.errors);
  for(const id of entry.senses.flatMap(sense=>sense.distractors)){
   const ref=bank.find(ref=>ref.id===id),full=words[id];
   if(!full)pending.push({id,reason:'complete-entry-missing'});
   else if(ref&&(normalize(full.word)!==normalize(ref.word)||compatiblePos(full.pos)!==ref.pos||normalize(full.meaning)!==normalize(ref.meaning))){pending.push({id,reason:'reference-sense-mismatch'});issues.push('完整依赖义项与reference不一致：'+id);}
  }
 }
 return {ok:issues.length===0&&pending.length===0,dependenciesClosed:pending.length===0,dependenciesPending:pending,baseReadyChecks:checks,errors:unique(issues),requiresHumanReview:true,humanReviewed:false,publicationApproved:false};
}
export function prepareReferenceReview(entries,{referenceBank=[],items=[],publishedWords={},seed=randomBytes(16).toString('hex')}={}){
 if(!Array.isArray(entries)||!entries.length||entries.length>5)throw new Error('参考盲审批次需1至5词');
 const bank=validateReferenceBank(referenceBank),actual={...publishedWords,...entriesToWords(entries.filter(entry=>!validateEntries([entry]).length),{statuses:['draft']})},byRef=new Map(bank.map(ref=>[ref.id,ref])),random=rng(seed),rows=[],metadata=[];
 for(const entry of entries){
  const check=checkReferenceDraft(entry,{referenceBank:bank,item:items.find(item=>item.id===entry.id),publishedWords,batchEntries:entries});if(!check.ok)throw new Error(check.errors.join('；'));metadata.push(check);
  for(const sense of entry.senses)for(const [index,context] of sense.contexts.entries()){
   const id='rc_'+sha(seed+'\0'+entry.id+'\0'+sense.id+'\0'+index).slice(0,24);
   const choices=shuffle([sense.id,...sense.distractors].map(senseId=>({id:'ro_'+sha(seed+'\0'+id+'\0'+senseId).slice(0,24),senseId,word:(actual[senseId]??byRef.get(senseId)).word})),random);
   rows.push({id,entryId:entry.id,senseId:sense.id,context:index+1,entryHash:entryHash(entry),cloze:context.cloze,expectedChoiceId:choices.find(choice=>choice.senseId===sense.id).id,choices});
  }
 }
 const ordered=shuffle(rows,random),manifest={version:REFERENCE_PROTOCOL_VERSION,protocolHash:REFERENCE_PROTOCOL_HASH,rows:ordered,entryMetadata:metadata,humanReviewed:false,publicationApproved:false};
 return {messages:[{role:'system',content:COMPACT_REVIEW_PROMPT},{role:'user',content:JSON.stringify({rows:ordered.map(row=>({id:row.id,sentence:row.cloze,choices:row.choices.map(({id,word})=>({id,word}))}))})}],manifest,protocolHash:REFERENCE_PROTOCOL_HASH};
}
export const referenceReviewSchema=compactReviewSchema;
export function parseReferenceReview(raw,manifest){
 if(manifest?.version!==REFERENCE_PROTOCOL_VERSION||manifest?.protocolHash!==REFERENCE_PROTOCOL_HASH)throw new Error('reference review manifest 版本不匹配');
 const parsed=parseCompactReview(raw,{...manifest,version:COMPACT_PROTOCOL_VERSION,protocolHash:COMPACT_PROTOCOL_HASH});
 return {...parsed,protocolHash:REFERENCE_PROTOCOL_HASH,dependenciesPending:manifest.entryMetadata.flatMap(check=>check.dependenciesPending),requiresClosure:true,requiresHumanReview:true,humanReviewed:false,publicationApproved:false};
}
