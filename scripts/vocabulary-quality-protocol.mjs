// Independent quality protocol. The original compact v2 helpers and evidence
// remain untouched. This file changes prompts and the review response contract,
// not publication status, candidate provenance, paid transport or budgets.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import * as base from './vocabulary-batch-protocol.mjs';

export const QUALITY_PROTOCOL_VERSION='double-cue-independent-fits-v1';
export const QUALITY_GENERATION_PROMPT=[
 'For every sentence, supply TWO independent English constraints that support the taught sense and jointly exclude every allowed alternative in its common senses.',
 'A generic reaction, bad outcome, professional role, emotional response or financial difficulty alone does not establish a unique word. Do not rely on a story absent from the sentence or on the Chinese translation.',
 'Insert every alternative verbatim, keeping the complete sentence unchanged. If a less likely but ordinary reading still works, change the sentence or its distractors. Prefer a diagnostic grammatical frame plus a specific fact, contrast, unit or definition.',
 'Do not assume a document must be a bill merely because it concerns payment, or a noun must denote decline merely because a team performs badly. Test the exact substitutions rather than the intended topic.',
 'Avoid distractors that fail only because they belong to obviously unrelated semantic categories; choose comparable alternatives from each word\'s allowed pool. Never reuse a three-ID set across entries.'
].join('\n');
export const QUALITY_REVIEW_PROMPT=[
 'BLIND_CONTEXT_REVIEW independent-fits-v1. Evaluate ALL FOUR choices independently by inserting each exact word into its blank. Do not guess an intended answer or rank choices.',
 'For each exact completed sentence, fits is true if it is grammatical and natural in an ordinary reading using any common sense of that word. Less likely is not the same as wrong. Most likely is not the same as only acceptable.',
 'Judge the sentence AS WRITTEN. Do not insert missing headwords, modifiers, facts or earlier discourse. In particular, do not rewrite archive as archived billing records, section as section of food, or request as funding request to rescue an otherwise unnatural substitution.',
 'Common senses and ordinary context-supported metonymy are allowed; rare technical senses, fantasy, stretched metaphors and an invented occupational or financial story are not. A bill/contract, alarm/decline or request/deficit substitution must be decided from the exact sentence, not a blanket rule about those words.',
 'Return exactly one row per input sentence: {"id":"opaque row id","fits":[false,false,false,false],"defect":"none","reason":""}. fits positions correspond exactly to the displayed choice order, with four explicit booleans, never a preferred-choice ID.',
 'defect=none means the sentence is well formed and all four options were assessed; reason MUST be the empty string, even when fits has multiple true values or no true value. The local checker decides answer ambiguity.',
 'Use defect=language for a definite defect in the sentence as written; use defect=unassessed when any choice cannot be assessed reliably. Either requires a concrete nonempty reason of at most 120 characters and blocks acceptance. Do not add positive explanations or style preferences as defects.'
].join('\n');
const REVIEW_SCHEMA={type:'object',properties:{rows:{type:'array',items:{type:'object',properties:{id:{type:'string'},fits:{type:'array',minItems:4,maxItems:4,items:{type:'boolean'}},defect:{type:'string',enum:['none','language','unassessed']},reason:{type:'string',maxLength:120}},required:['id','fits','defect','reason'],additionalProperties:false}}},required:['rows'],additionalProperties:false};
export const QUALITY_BASE_SOURCE_HASH=createHash('sha256').update(fs.readFileSync(new URL('./vocabulary-batch-protocol.mjs',import.meta.url))).digest('hex');
export const QUALITY_ADAPTER_SOURCE_HASH=createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex');
export const QUALITY_PROTOCOL_HASH=createHash('sha256').update(JSON.stringify({version:QUALITY_PROTOCOL_VERSION,baseSourceHash:QUALITY_BASE_SOURCE_HASH,baseProtocolHash:base.COMPACT_PROTOCOL_HASH,sourceHash:QUALITY_ADAPTER_SOURCE_HASH,generationPrompt:QUALITY_GENERATION_PROMPT,reviewPrompt:QUALITY_REVIEW_PROMPT,schema:REVIEW_SCHEMA})).digest('hex');
const clone=value=>structuredClone(value);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
function onlyKeys(value,names,label){if(!object(value)||Object.keys(value).some(key=>!names.includes(key)))throw new Error(label+'包含未知字段或不是对象');}
function json(value){if(typeof value!=='string')return value;if(Buffer.byteLength(value,'utf8')>256*1024)throw new Error('quality review JSON过大');try{return JSON.parse(value);}catch{throw new Error('quality review不是有效JSON');}}

export function qualityGenerationMessages(items,options={}){
 const messages=base.compactGenerationMessages(items,options);
 return messages.map((message,index)=>index===0?{...message,content:message.content+'\n'+QUALITY_GENERATION_PROMPT}:message);
}
export function prepareQualityReview(entries,options={}){
 const prepared=base.prepareCompactReview(entries,options),rows=clone(prepared.manifest.rows);
 if(rows.some(row=>row.choices.length!==4))throw new Error('quality review要求每句恰好四个选项');
 const manifest={version:QUALITY_PROTOCOL_VERSION,protocolHash:QUALITY_PROTOCOL_HASH,baseProtocolHash:base.COMPACT_PROTOCOL_HASH,baseSourceHash:QUALITY_BASE_SOURCE_HASH,sourceHash:QUALITY_ADAPTER_SOURCE_HASH,choiceCount:4,rows,humanReviewed:false,publicationApproved:false};
 const payload={rows:rows.map(row=>({id:row.id,sentence:row.cloze,choices:row.choices.map(({id,word})=>({id,word}))}))};
 return {messages:[{role:'system',content:QUALITY_REVIEW_PROMPT},{role:'user',content:JSON.stringify(payload)}],manifest,protocolHash:QUALITY_PROTOCOL_HASH};
}
export function qualityReviewSchema(){return clone(REVIEW_SCHEMA);}
export function parseQualityReview(raw,manifest){
 if(manifest?.version!==QUALITY_PROTOCOL_VERSION||manifest?.protocolHash!==QUALITY_PROTOCOL_HASH||manifest.baseProtocolHash!==base.COMPACT_PROTOCOL_HASH||manifest.baseSourceHash!==QUALITY_BASE_SOURCE_HASH||manifest.sourceHash!==QUALITY_ADAPTER_SOURCE_HASH||!Array.isArray(manifest.rows)||!manifest.rows.length||manifest.choiceCount!==4)throw new Error('quality review manifest版本或来源哈希不一致');
 const expected=new Map();
 for(const row of manifest.rows){
  if(!object(row)||typeof row.id!=='string'||expected.has(row.id)||!Array.isArray(row.choices)||row.choices.length!==4||new Set(row.choices.map(choice=>choice.id)).size!==4||!row.choices.some(choice=>choice.id===row.expectedChoiceId))throw new Error('quality review manifest行或选项不完整');expected.set(row.id,row);
 }
 raw=json(raw);onlyKeys(raw,['rows'],'quality review');if(!Array.isArray(raw.rows)||raw.rows.length!==expected.size)throw new Error('每个context必须恰好一条quality judgement row');
 const seen=new Set(),judgements=[],issues=[];
 for(const row of raw.rows){
  onlyKeys(row,['id','fits','defect','reason'],'quality judgement');const original=expected.get(row.id);if(!original||seen.has(row.id))throw new Error('quality row ID未知或重复');seen.add(row.id);
  if(!Array.isArray(row.fits)||row.fits.length!==4||Array.from(row.fits).some(value=>typeof value!=='boolean'))throw new Error('fits必须恰好包含四个boolean');
  if(!['none','language','unassessed'].includes(row.defect)||typeof row.reason!=='string'||[...row.reason].length>120)throw new Error('defect或reason格式无效');
  if(row.defect==='none'?row.reason!=='':!row.reason.trim())throw new Error('none要求空reason；非none要求具体非空reason');
  const chosen=original.choices.filter((_,index)=>row.fits[index]).map(choice=>choice.id),answerMatches=chosen.length===1&&chosen[0]===original.expectedChoiceId,matches=answerMatches&&row.defect==='none';
  const judgement={id:row.id,entryId:original.entryId,senseId:original.senseId,context:original.context,fits:[...row.fits],chosen,defect:row.defect,reason:row.reason,expectedChoiceId:original.expectedChoiceId,matches};judgements.push(judgement);
  const common={entryId:original.entryId,senseId:original.senseId,context:original.context,rowId:row.id,chosen};
  if(chosen.length!==1||!answerMatches){const type=chosen.length>1?'multiple-answers':!chosen.length?'no-answer':'wrong-answer';issues.push({...common,type,detail:row.defect!=='none'?row.reason:chosen.length>1?'Multiple exact substitutions were judged ordinary fits.':!chosen.length?'No displayed option was judged an ordinary fit.':'The only ordinary fit is not the local target.'});}
  if(row.defect!=='none')issues.push({...common,type:row.defect,detail:row.reason});
 }
 return {ok:issues.length===0,issues,judgements,protocolHash:QUALITY_PROTOCOL_HASH,humanReviewed:false,publicationApproved:false};
}
export function createQualityAdapter(){
 return Object.freeze({kind:'quality-published-bank',candidateBankKind:'published',requiresClosure:false,hash:QUALITY_PROTOCOL_HASH,sourceHash:QUALITY_ADAPTER_SOURCE_HASH,baseSourceHash:QUALITY_BASE_SOURCE_HASH,humanReviewed:false,publicationApproved:false,
  buildCandidateBank:base.buildCandidateBank,compactGenerationMessages:qualityGenerationMessages,compactGenerationSchema:base.compactGenerationSchema,normalizeBatch:base.normalizeBatch,checkReadyDraft:base.checkReadyDraft,
  prepareCompactReview:prepareQualityReview,compactReviewSchema:qualityReviewSchema,parseCompactReview:parseQualityReview
 });
}
