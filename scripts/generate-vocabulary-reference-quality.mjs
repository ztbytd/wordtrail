// Compose frozen source-reference generation with frozen independent-fits QA.
// Reference-only candidates remain pending until complete dependency closure.
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createReferenceAdapter} from './generate-vocabulary-reference.mjs';
import {runOpenaiVocabulary} from './generate-vocabulary-openai.mjs';
import {COMPACT_PROTOCOL_HASH} from './vocabulary-batch-protocol.mjs';
import {REFERENCE_PROTOCOL_VERSION} from './vocabulary-reference-protocol.mjs';
import {
 QUALITY_PROTOCOL_VERSION,QUALITY_PROTOCOL_HASH,QUALITY_BASE_SOURCE_HASH,QUALITY_ADAPTER_SOURCE_HASH,
 QUALITY_GENERATION_PROMPT,QUALITY_REVIEW_PROMPT,qualityReviewSchema,parseQualityReview
} from './vocabulary-quality-protocol.mjs';

export const REFERENCE_QUALITY_SOURCE_HASH=createHash('sha256').update(fs.readFileSync(new URL(import.meta.url))).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
const hash=value=>createHash('sha256').update(canonical(value)).digest('hex');
const clone=value=>structuredClone(value);

export function createReferenceQualityAdapter(items,options={}){
 const reference=createReferenceAdapter(items,options);
 const wrapperHash=hash({kind:'source-reference-quality-v1',referenceAdapterHash:reference.hash,qualityProtocolHash:QUALITY_PROTOCOL_HASH,wrapperSourceHash:REFERENCE_QUALITY_SOURCE_HASH});
 function checkedReferenceManifest(manifest){
  const original=manifest?.referenceManifest;
  if(manifest?.wrapperHash!==wrapperHash||manifest.referenceAdapterHash!==reference.hash||manifest.referenceProtocolHash!==reference.referenceProtocolHash||manifest.wrapperSourceHash!==REFERENCE_QUALITY_SOURCE_HASH||!original||original.version!==REFERENCE_PROTOCOL_VERSION||original.protocolHash!==reference.referenceProtocolHash||hash(original)!==manifest.referenceManifestHash)throw new Error('reference-quality manifest来源或wrapper hash不一致');
  if(!Array.isArray(original.entryMetadata)||canonical(original.rows)!==canonical(manifest.rows)||canonical(original.entryMetadata)!==canonical(manifest.entryMetadata))throw new Error('reference-quality rows或来源metadata被改变');
  return original;
 }
 return Object.freeze({
  ...reference,kind:'source-reference-quality',candidateBankKind:'source-reference',hash:wrapperHash,sourceHash:REFERENCE_QUALITY_SOURCE_HASH,referenceAdapterHash:reference.hash,qualityProtocolHash:QUALITY_PROTOCOL_HASH,requiresClosure:true,humanReviewed:false,publicationApproved:false,
  compactGenerationMessages(values,settings={}){
   return reference.compactGenerationMessages(values,settings).map((message,index)=>index===0?{...message,content:message.content+'\n'+QUALITY_GENERATION_PROMPT}:message);
  },
  checkReadyDraft(entry,settings={}){
   return {...reference.checkReadyDraft(entry,settings),adapterHash:wrapperHash,referenceAdapterHash:reference.hash,qualityProtocolHash:QUALITY_PROTOCOL_HASH,requiresClosure:true,humanReviewed:false,publicationApproved:false};
  },
  prepareCompactReview(entries,settings={}){
   // This deliberately calls the reference adapter, not prepareQualityReview:
   // source glosses need not have the practice contexts required by base QA.
   const prepared=reference.prepareCompactReview(entries,settings),original=clone(prepared.manifest),rows=clone(original.rows);
   if(rows.some(row=>row.choices.length!==4))throw new Error('reference-quality每句需要四个真实选项');
   const manifest={version:QUALITY_PROTOCOL_VERSION,protocolHash:QUALITY_PROTOCOL_HASH,baseProtocolHash:COMPACT_PROTOCOL_HASH,baseSourceHash:QUALITY_BASE_SOURCE_HASH,sourceHash:QUALITY_ADAPTER_SOURCE_HASH,choiceCount:4,rows,
    referenceManifest:original,referenceManifestHash:hash(original),entryMetadata:clone(original.entryMetadata),referenceProtocolHash:reference.referenceProtocolHash,referenceAdapterHash:reference.hash,wrapperHash,wrapperSourceHash:REFERENCE_QUALITY_SOURCE_HASH,
    requiresClosure:true,humanReviewed:false,publicationApproved:false};
   return {messages:prepared.messages.map((message,index)=>index===0?{...message,content:QUALITY_REVIEW_PROMPT}:message),manifest,protocolHash:wrapperHash,qualityProtocolHash:QUALITY_PROTOCOL_HASH,requiresClosure:true};
  },
  compactReviewSchema(){return qualityReviewSchema();},
  parseCompactReview(raw,manifest){
   const original=checkedReferenceManifest(manifest),result=parseQualityReview(raw,manifest);
   return {...result,protocolHash:wrapperHash,qualityProtocolHash:QUALITY_PROTOCOL_HASH,referenceProtocolHash:reference.referenceProtocolHash,referenceAdapterHash:reference.hash,entryMetadata:clone(original.entryMetadata),dependenciesPending:clone(original.entryMetadata.flatMap(check=>check.dependenciesPending)),requiresClosure:true,requiresHumanReview:true,humanReviewed:false,publicationApproved:false};
  }
 });
}

export async function runReferenceQualityVocabulary(items,{references=[],perPos=8,maxCandidates=24,...options}={}){
 if(!options.runDir||!options.ledgerFile)throw new Error('reference-quality必须显式指定runDir和统一ledgerFile');
 if(options.protocolAdapter!==undefined)throw new Error('reference-quality不接受覆盖protocolAdapter');
 const snapshot=clone(items),protocolAdapter=createReferenceQualityAdapter(snapshot,{references,perPos,maxCandidates});
 return runOpenaiVocabulary(snapshot,{batchSize:1,...options,protocolAdapter});
}
