// Reference-stage adapter only. Budget, dispatch, persistence and crash rules
// stay in runOpenaiVocabulary; the caller explicitly selects its run and ledger.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {draftItem,readDraftFiles} from './draft-content.mjs';
import {catalog,readEntries,readBasicWords} from './validate-content.mjs';
import {runOpenaiVocabulary,parseOpenaiArgs,OPENAI_VOCABULARY_PRICING} from './generate-vocabulary-openai.mjs';
import {
 REFERENCE_PROTOCOL_HASH,validateReferenceBank,buildReferenceCandidateBank,
 referenceGenerationMessages,referenceGenerationSchema,normalizeReferenceBatch,
 checkReferenceDraft,prepareReferenceReview,parseReferenceReview,referenceReviewSchema
} from './vocabulary-reference-protocol.mjs';

export const REFERENCE_ADAPTER_SOURCE_HASH=createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex');
const ROOT=fileURLToPath(new URL('../',import.meta.url));
const ENDPOINT='https://api.openai.com/v1/chat/completions';
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const clone=value=>structuredClone(value);

export function createReferenceAdapter(items,{references=[],perPos=8,maxCandidates=24}={}){
 if(!Array.isArray(items)||!items.length)throw new Error('reference adapter 需要非空目标数组');
 const snapshot=clone(items).map(raw=>{const item=draftItem(raw);return {...raw,...item,id:raw.id??item.id??item.word};});
 if(new Set(snapshot.map(item=>item.id)).size!==snapshot.length)throw new Error('reference adapter 目标ID重复');
 const rawReferenceSnapshot=clone(references),referenceSnapshot=validateReferenceBank(rawReferenceSnapshot,{max:20000}),itemsMap=new Map(snapshot.map(item=>[item.id,item])),referencesMap=new Map(referenceSnapshot.map(ref=>[ref.id,ref])),banks=new Map();
 const adapterHash=hash({kind:'source-reference-adapter-v1',referenceProtocolHash:REFERENCE_PROTOCOL_HASH,adapterSourceHash:REFERENCE_ADAPTER_SOURCE_HASH,references:rawReferenceSnapshot,items:snapshot,bankOptions:{perPos,maxCandidates}});
 function original(value){
  const id=value?.id??value?.word,item=itemsMap.get(id);
  if(!item||value?.word!==item.word)throw new Error('reference adapter 目标身份不一致：'+id);
  return item;
 }
 function batchOf(values){if(!Array.isArray(values)||!values.length||values.length>5)throw new Error('reference adapter 每批需1至5词');return values.map(original);}
 function trustedBank(candidateBank){
  const validated=validateReferenceBank(candidateBank);
  for(const ref of validated){const pinned=referencesMap.get(ref.id);if(!pinned||canonical(pinned)!==canonical(ref))throw new Error('reference bank与固定来源不一致：'+ref.id);}
  return validated;
 }
 function remember(values,bank){const pinned=trustedBank(bank);for(const item of values)banks.set(item.id,pinned);return clone(pinned);}
 function bankFor(values,options={}){
  const originals=batchOf(values);
  if(options.candidateBank!==undefined&&options.candidateBank!==null)return remember(originals,options.candidateBank);
  const existing=originals.map(item=>banks.get(item.id));
  if(existing.every(Boolean)){
   const union=new Map();for(const bank of existing)for(const ref of bank)union.set(ref.id,ref);return trustedBank([...union.values()]);
  }
  const bank=buildReferenceCandidateBank(originals,{references:referenceSnapshot,perPos,maxCandidates,seed:options.seed??hash(originals.map(item=>item.id))});
  return remember(originals,bank);
 }
 return Object.freeze({
  kind:'source-reference',hash:adapterHash,sourceHash:REFERENCE_ADAPTER_SOURCE_HASH,referenceProtocolHash:REFERENCE_PROTOCOL_HASH,requiresClosure:true,humanReviewed:false,publicationApproved:false,
  buildCandidateBank(values,options={}){
   const originals=batchOf(values),bank=buildReferenceCandidateBank(originals,{references:referenceSnapshot,perPos,maxCandidates,seed:options.seed??hash(originals.map(item=>item.id))});
   return remember(originals,bank);
  },
  compactGenerationMessages(values,options={}){const originals=batchOf(values);return referenceGenerationMessages(originals,{referenceBank:bankFor(originals,options)});},
  compactGenerationSchema(values,options={}){const originals=batchOf(values);return referenceGenerationSchema(originals,{referenceBank:bankFor(originals,options)});},
  normalizeBatch(raw,values,options={}){const originals=batchOf(values);return normalizeReferenceBatch(raw,originals,{referenceBank:bankFor(originals,options)});},
  checkReadyDraft(entry,options={}){
   const item=original(entry),referenceBank=bankFor([item],options);
   return {...checkReferenceDraft(entry,{...options,item,referenceBank}),dependencyOnly:item.dependencyOnly===true,sourceRefs:clone(item.sourceRefs||[]),adapterHash,referenceProtocolHash:REFERENCE_PROTOCOL_HASH};
  },
  prepareCompactReview(entries,options={}){
   const originals=batchOf(entries),referenceBank=bankFor(originals);
   return prepareReferenceReview(entries,{...options,referenceBank,items:originals});
  },
  parseCompactReview(raw,manifest){return parseReferenceReview(raw,manifest);},
  compactReviewSchema(){return referenceReviewSchema();},
  // Detached snapshots are useful for audit/export without letting a caller
  // mutate the source binding or another in-flight entry's candidate bank.
  candidateBankFor(entryId){const item=itemsMap.get(entryId);if(!item)throw new Error('未知reference目标ID');return bankFor([item]);}
 });
}

export async function runReferenceVocabulary(items,{references=[],perPos=8,maxCandidates=24,...options}={}){
 if(!options.runDir||!options.ledgerFile)throw new Error('reference阶段必须显式指定runDir和统一ledgerFile');
 if(options.protocolAdapter!==undefined)throw new Error('reference阶段不接受覆盖protocolAdapter');
 const snapshot=clone(items),protocolAdapter=createReferenceAdapter(snapshot,{references,perPos,maxCandidates});
 return runOpenaiVocabulary(snapshot,{batchSize:1,...options,protocolAdapter});
}

export function parseReferenceArgs(argv){
 const filtered=[];let referencesFile;
 for(let index=0;index<argv.length;index++){
  const arg=argv[index];
  if(arg==='--references'){
   if(referencesFile||!argv[index+1]||argv[index+1].startsWith('--'))throw new Error('--references缺值或重复');referencesFile=argv[++index];
  }else filtered.push(arg);
 }
 const parsed=parseOpenaiArgs(filtered);
 if(!filtered.includes('--batch-size'))parsed.batchSize=1;
 return {...parsed,...referencesFile&&{referencesFile}};
}
export async function main(argv=process.argv.slice(2),env=process.env){
 const args=parseReferenceArgs(argv);
 if(!args.runDir||!args.ledgerFile)throw new Error('必须显式指定--run-dir和--ledger');
 if(env.WORDTRAIL_AI_PROVIDER!=='openai'||!env.WORDTRAIL_AI_KEY)throw new Error('需要OpenAI专用本机配置');
 if(env.WORDTRAIL_AI_MODEL&&env.WORDTRAIL_AI_MODEL!==OPENAI_VOCABULARY_PRICING.model)throw new Error('未校定的模型，拒绝自动切换费用');
 if(env.WORDTRAIL_AI_URL&&env.WORDTRAIL_AI_URL!==ENDPOINT)throw new Error('只允许OpenAI官方API端点');
 const input=JSON.parse(fs.readFileSync(args.input,'utf8')),items=Array.isArray(input)?input:input.items;
 const document=args.referencesFile?JSON.parse(fs.readFileSync(args.referencesFile,'utf8')):input;
 const references=Array.isArray(document)&&args.referencesFile?document:document?.references??document?.entries;
 if(!Array.isArray(references))throw new Error('需要--references文件或input.references参考银行');
 const c=catalog(),reservedIds=[...readEntries(),...readDraftFiles(path.join(ROOT,'content/drafts')).flat()].map(entry=>entry.id);
 const {input:ignoredInput,referencesFile:ignoredReferences,...options}=args;
 const state=await runReferenceVocabulary(items,{...options,references,key:env.WORDTRAIL_AI_KEY,publishedWords:c.words,books:c.books,basicWords:readBasicWords(),reservedIds,log:event=>console.log(JSON.stringify(event))});
 console.log(JSON.stringify({event:'reference_run_complete',...state.lastRun,cost:state.costEstimate,requiresClosure:true,humanReviewed:false,publicationApproved:false}));return state.lastRun.stopped?1:0;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(String(error?.message||error).replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').replace(/Bearer\s+\S+/gi,'Bearer [redacted]'));process.exitCode=1;});
