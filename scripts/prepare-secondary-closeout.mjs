// Offline audit and executable input wrappers, never a dispatcher or merger.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';
import {draftItem,normalizeDraft} from './draft-content.mjs';
import {savedGenerationEntries} from './prepare-vocabulary-closeout.mjs';
import {classifyStyleReason} from './reassess-openai-style.mjs';
import * as base from './vocabulary-batch-protocol.mjs';
import {createQualityAdapter} from './vocabulary-quality-protocol.mjs';
import {createReferenceAdapter} from './generate-vocabulary-reference.mjs';
import {createReferenceQualityAdapter} from './generate-vocabulary-reference-quality.mjs';
import {OPENAI_VOCABULARY_PRICING,repairIdentityInput,preserveRepairIdentity} from './generate-vocabulary-openai.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const OUTPUT_BASE='.local/vocabulary-openai';
const OUTPUT_NAME=/^secondary-closeout-[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
const list=value=>Array.isArray(value)?value:[];
const clone=value=>structuredClone(value);
const idOf=value=>value?.id??value?.word;
const unique=value=>[...new Set(value)];
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}':JSON.stringify(value);
const same=(a,b)=>stable(a)===stable(b);
const legal=entry=>entry?.status==='draft'&&!validateEntries([entry]).length;
const pointer=key=>String(key).replace(/~/g,'~0').replace(/\//g,'~1');
const defaultHash=()=>hash(['compact-batch-v1',fs.readFileSync(new URL('./vocabulary-batch-protocol.mjs',import.meta.url),'utf8')]);

// The runner normalizes input identity before both fingerprinting and generation.
// Repairs inherit explicitly present identity fields, including empty variants.
function runnerItems(items,mode){
 return items.map(raw=>{
  const lexical=mode==='review'?raw:draftItem(mode==='repair'?repairIdentityInput(raw):raw);
  return mode==='review'?raw:{...lexical,id:lexical.id??lexical.word,...raw.pos&&{pos:raw.pos},...raw.meaning&&{meaning:raw.meaning},...raw.reference&&{reference:raw.reference},...raw.candidateIds&&{candidateIds:raw.candidateIds},...raw.candidateFamily&&{candidateFamily:raw.candidateFamily},...raw.existingEntry&&{existingEntry:raw.existingEntry},...raw.repairIssues&&{repairIssues:raw.repairIssues}};
 });
}
// Mirrors the runner's immutable v1 fingerprint format, without starting it.
export function secondaryFingerprint(items,{mode,batchSize,protocolHash,publishedWords}){
 const selected=runnerItems(items,mode);
 return hash({mode,batchSize,items:selected,protocol:protocolHash,publishedWords,pricing:OPENAI_VOCABULARY_PRICING,reasoning:'medium',generateTokens:5000,reviewTokens:3000});
}
export function metadataPipelineHash(baseHash,items,sourceHash){
 const metadata=items.map(item=>({id:idOf(item),word:item.word,taughtPos:item.pos,taughtMeaning:item.meaning,generationNotes:item.generationNotes??null,metadataRecheckInstructions:item.metadataRecheckInstructions??null,metadataReview:item.metadataReview??null,repairIssues:item.repairIssues??[]}));
 return hash({kind:'common-priority-full-metadata-v1',baseHash,sourceHash,metadata});
}
function adapterFor(phase,items,state,metadataSourceHash){
 if(phase.manifest.reviewProjection===true&&phase.manifest.mode!=='review')throw new Error('review-projection-mode-mismatch');
 const reference=Array.isArray(phase.manifest.references),requiresMetadata=phase.manifest.metadata===true||/^(?:common-|family-)/.test(phase.name);
 const targets=phase.manifest.adapterItems?items.map(entry=>{const matches=phase.manifest.adapterItems.filter(item=>idOf(item)===idOf(entry)&&item.word===entry.word);if(matches.length!==1)throw new Error('adapter-items-identity-mismatch');return matches[0];}):items;
 if(phase.manifest.reviewProjection===true&&(reference||requiresMetadata)&&!phase.manifest.adapterItems)throw new Error('projected-review-requires-adapter-items');
 const adapters=reference?[createReferenceQualityAdapter(targets,{references:phase.manifest.references}),createReferenceAdapter(targets,{references:phase.manifest.references})]:[createQualityAdapter(),{...base,hash:defaultHash(),requiresClosure:false}];
 for(const adapter of adapters){
  if(requiresMetadata){if(hex(metadataSourceHash)&&metadataPipelineHash(adapter.hash,targets,metadataSourceHash)===state.protocolHash)return {...adapter,hash:state.protocolHash};}
  else if(adapter.hash===state.protocolHash)return adapter;
 }
 throw new Error('unrecognized-or-stale-original-adapter');
}
function identity(a,b){return ['id','word','version','kind','caseSensitive','variants'].every(key=>same(a?.[key],b?.[key]));}
function indexEntries(values){const found=new Map();for(const value of values){const entry=value?.entry??value;if(!entry?.id)continue;if(!found.has(entry.id))found.set(entry.id,[]);found.get(entry.id).push({entry,file:value?.entry?value.file??null:null});}return found;}
function rank(name){return name.startsWith('common-')?100:name==='primary-qa-repair'?80:name==='primary-review-gaps'?70:name==='primary-generation-gaps'?60:10;}
function targetOf(input){return {...clone(input),id:idOf(input),pos:input.pos??input.senses?.[0]?.pos,meaning:input.meaning??input.senses?.[0]?.meaning};}

function collect(items,state,adapter,publishedWords,mode){
 const targets=new Map(runnerItems(items,mode).map(item=>[idOf(item),item])),records=Object.entries(state.records??{}),found=new Map(),errors=[];
 const add=(entry,origin,recordId,protocolErrors=[],rawEvidence=null,rawReplayMethod=null)=>{if(!targets.has(entry?.id)||!legal(entry)||entry.word!==targets.get(entry.id).word)return;if(!found.has(entry.id))found.set(entry.id,[]);found.get(entry.id).push({entry,hash:entryHash(entry),origin,recordId,protocolErrors,rawEvidence,rawReplayMethod});};
 for(const kind of ['accepted','rejected'])for(const row of list(state[kind])){
  if(!targets.has(row.entry?.id)){errors.push('output-ID-outside-chunk');continue;}
  if(row.entryHash!==undefined&&legal(row.entry)&&row.entryHash!==entryHash(row.entry)){errors.push('stored-entry-hash-mismatch:'+row.entry.id);continue;}
  add(row.entry,kind,records.find(([,record])=>list(record.ids).includes(row.entry?.id))?.[0]);
 }
 for(const [recordId,record] of records){
  for(const entry of list(record.normalizedEntries)){if(!list(record.ids).includes(entry.id))errors.push('normalized-ID-outside-record');else add(entry,'normalizedEntries',recordId);}
  if(mode==='review')continue;
  const raw=savedGenerationEntries(record);let candidateBank,bankError;
  try{candidateBank=adapter.buildCandidateBank(record.ids.map(id=>targets.get(id)),{publishedWords,seed:hash(record.ids)});}catch(error){bankError=error.message;}
  const triples=new Map();for(const value of raw.entries){if(!list(record.ids).includes(value?.id))continue;const key=JSON.stringify([...list(value.sense?.distractors)].sort());triples.set(key,(triples.get(key)??0)+1);}
  for(const [rawIndex,value] of raw.entries.entries()){
   if(!list(record.ids).includes(value?.id))continue;const input=targets.get(value.id),protocolErrors=[];
   const rawEvidence={parsedEntriesIndex:rawIndex,jsonHash:hash(value)};
   if(triples.get(JSON.stringify([...list(value.sense?.distractors)].sort()))>1)protocolErrors.push('original-batch-repeated-distractor-triple');
   try{if(bankError)throw new Error(bankError);const [entry]=adapter.normalizeBatch({entries:[value]},[input],{publishedWords,candidateBank});if(mode==='repair')preserveRepairIdentity(entry,input.existingEntry);add(entry,raw.origin,recordId,protocolErrors,rawEvidence,'adapter.normalizeBatch');}
   catch(error){
    if(!value||Object.keys(value).some(key=>!['id','phonetic','forms','sense'].includes(key)))continue;
    try{const entry=normalizeDraft({phonetic:value.phonetic,forms:value.forms,senses:[{...value.sense,contexts:list(value.sense?.contexts).map((context,index)=>({...context,level:index+1}))}]},input);if(mode==='repair')preserveRepairIdentity(entry,input.existingEntry);add(entry,raw.origin,recordId,[...protocolErrors,error.message],rawEvidence,'normalizeDraft-fallback');}catch{}
   }
  }
 }
 return {found,errors};
}
function boundReview(record,entry,adapter,local,publishedWords){
 const manifest=record?.preparedReview?.manifest;if(!manifest)return {complete:false,reason:'missing-review-manifest'};
 let response=record.reviewResponse,origin='reviewResponse';if(response===undefined){try{response=JSON.parse(record.reviewRawResponse?.content);origin='reviewRawResponse.content';}catch{return {complete:false,reason:'no-complete-paid-review-json'};}}
 if(record.reviewRawResponse?.refusal)return {complete:false,reason:'paid-review-refusal'};
 let parsed;try{parsed=adapter.parseCompactReview(response,manifest);}catch(error){return {complete:false,reason:'invalid-paid-review: '+error.message};}
 const bank=new Map(list(local.candidateSources).map(ref=>[ref.id,ref])),rows=list(manifest.rows).filter(row=>row.entryId===entry.id),expected=entry.senses.flatMap(sense=>sense.contexts.map((context,index)=>({sense,context,index})));
 if(rows.length!==expected.length)return {complete:false,reason:'incomplete-entry-review-rows'};
 for(const {sense,context,index} of expected){
  const matching=rows.filter(row=>row.senseId===sense.id&&row.context===index+1&&row.cloze===context.cloze&&row.entryHash===entryHash(entry));if(matching.length!==1)return {complete:false,reason:'stale-entry-review-binding'};
  const row=matching[0],ids=[sense.id,...sense.distractors],choices=list(row.choices);
  if(choices.length!==ids.length||new Set(choices.map(choice=>choice.senseId)).size!==ids.length||!ids.every(id=>choices.some(choice=>choice.senseId===id))||choices.find(choice=>choice.id===row.expectedChoiceId)?.senseId!==sense.id)return {complete:false,bindingError:true,reason:'review-choice-identity-mismatch'};
  for(const choice of choices){const word=choice.senseId===sense.id?entry.word:(adapter.requiresClosure?bank.get(choice.senseId):publishedWords[choice.senseId])?.word;if(!word||choice.word!==word)return {complete:false,bindingError:true,reason:'review-option-source-mismatch'};}
 }
 if(adapter.requiresClosure){
  const metadata=list(manifest.entryMetadata).filter(row=>row.entryId===entry.id&&row.entryHash===entryHash(entry));
  if(metadata.length!==1||!same(metadata[0].candidateSources,local.candidateSources)||!same(metadata[0].compatibility,local.compatibility))return {complete:false,bindingError:true,reason:'reference-review-metadata-source-mismatch'};
 }
 return {complete:true,origin,manifest,parsed,issues:parsed.issues.filter(issue=>issue.entryId===entry.id),typed:manifest.choiceCount===4};
}

export function prepareSecondaryCloseout({phases=[],publishedBank={words:{}},canonicalDrafts=[],proposalEntries=[],priorities={items:[]},priorityPath='.local/vocabulary-openai/common-sense-production-targets.json',metadataSourceHash=null,books=publishedBank.books??[],basicWords=null}={}){
 const publishedWords=publishedBank.words??{},canonical=indexEntries(canonicalDrafts),proposals=indexEntries(proposalEntries),priority=new Map(list(priorities.items).map(item=>[idOf(item),item])),observations=[];
 const report={schema:1,kind:'offline-secondary-closeout',humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false,queues:{},referenceBanks:{},recoveredEntries:[],retained:[],superseded:[],conflicts:[],deferred:[],adjudicateLanguage:[],phases:[]};
 for(const name of ['missing','review-existing','repair-existing'])report.queues[name]={schema:1,kind:'secondary-'+name,mode:name==='missing'?'generate':name==='review-existing'?'review':'repair',humanReviewed:false,publicationApproved:false,items:[]};
 for(const phase of phases){
  const m=phase.manifest,summary=phase.summary??{},phaseErrors=[];
  if(m?.stage!==phase.name||!Array.isArray(m?.items)||!['generate','repair','review'].includes(m?.mode)||!Number.isSafeInteger(m?.batchSize)||m.batchSize<1||m.batchSize>5)throw new Error('Invalid pinned secondary manifest: '+phase.name);
  if(summary.manifestHash!==hash(m))phaseErrors.push('phase-summary-manifest-hash-mismatch');if(m.publishedBankHash!==hash(publishedBank))phaseErrors.push('published-bank-binding-mismatch');if(!hex(phase.manifestSHA))phaseErrors.push('missing-manifest-byte-SHA');
  const ids=m.items.map(idOf);if(new Set(ids).size!==ids.length)phaseErrors.push('duplicate-manifest-ID');const size=m.batchSize*5;
  report.phases.push({name:phase.name,manifestPath:phase.manifestPath,manifestSHA:phase.manifestSHA,originalSummary:clone(summary),errors:phaseErrors});
  for(let offset=0;offset<m.items.length;offset+=size){
   const chunk=String(offset/size+1).padStart(4,'0'),items=m.items.slice(offset,offset+size),source=phase.states?.[chunk],state=source?.state,status=summary.chunks?.[chunk];
   if(status?.status!=='complete'||source?.locked){report.deferred.push({stage:phase.name,chunk,ids:items.map(idOf),reason:source?.locked?'state-locked':'chunk-not-complete'});continue;}
   const errors=[...phaseErrors];if(!state||!hex(source?.sha256))errors.push('missing-original-state-or-byte-SHA');
   if(state&&(state.kind!=='compact-openai-vocabulary'||state.mode!==m.mode||state.model!==OPENAI_VOCABULARY_PRICING.model))errors.push('state-kind-mode-model-mismatch');
   let adapter,collected={found:new Map(),errors:[]};
   if(!errors.length)try{
    adapter=adapterFor(phase,items,state,metadataSourceHash);
    if(state.fingerprint!==secondaryFingerprint(items,{mode:m.mode,batchSize:m.batchSize,protocolHash:adapter.hash,publishedWords}))throw new Error('state-input-fingerprint-mismatch');
    const records=Object.entries(state.records??{}),recordIds=new Set();
    for(const [recordId,record] of records){const index=Number(recordId)-1;if(!/^\d+$/.test(recordId)||index<0||!same(record.ids,items.slice(index*m.batchSize,(index+1)*m.batchSize).map(idOf))||!record.ids.length)throw new Error('record-identity-mismatch');for(const id of record.ids){if(recordIds.has(id))throw new Error('duplicate-record-ID');recordIds.add(id);}}
    const outputs=[...list(state.accepted),...list(state.rejected)].map(row=>row.entry?.id);if(new Set(outputs).size!==outputs.length)throw new Error('duplicate-accepted-or-rejected-ID');
    collected=collect(items,state,adapter,publishedWords,m.mode);errors.push(...collected.errors);
   }catch(error){errors.push(error.message);}
   const referenceHash=Array.isArray(m.references)?hash(m.references):null;if(referenceHash)report.referenceBanks[referenceHash]=clone(m.references);
   for(const input of items){const id=idOf(input),recordPair=Object.entries(state?.records??{}).find(([,record])=>list(record.ids).includes(id)),candidates=collected.found.get(id)??[];observations.push({phase,chunk,input,id,source,state,adapter,errors,referenceHash,candidates,recordId:recordPair?.[0]??null,record:recordPair?.[1]??null,rank:rank(phase.name),output:status.output??'content/'+(m.mode==='repair'||phase.name==='primary-review-gaps'?'proposals':'drafts')+'/openai-full-'+phase.name+'-'+chunk+'.json'});
    if(!errors.length){const seen=new Set();for(const candidate of candidates)if(!seen.has(candidate.hash)){seen.add(candidate.hash);const matching=candidates.filter(row=>row.hash===candidate.hash);report.recoveredEntries.push({entry:clone(candidate.entry),entryHash:candidate.hash,stage:phase.name,chunk,recordId:candidate.recordId,origin:candidate.origin,rawEntryEvidence:clone(matching.filter(row=>row.rawEvidence).map(row=>row.rawEvidence)),rawReplayMethods:unique(matching.map(row=>row.rawReplayMethod).filter(Boolean)),protocolErrors:unique(matching.flatMap(row=>row.protocolErrors)),statePath:source.path,stateSHA:source.sha256,manifestPath:phase.manifestPath,manifestSHA:phase.manifestSHA,humanReviewed:false,publicationApproved:false});}}
   }
  }
 }
 const groups=new Map();for(const observation of observations){if(!groups.has(observation.id))groups.set(observation.id,[]);groups.get(observation.id).push(observation);}
 for(const [id,all] of groups){
  all.sort((a,b)=>b.rank-a.rank);const chosen=all[0];
  const correction=priority.get(id),priorityGap=correction&&chosen.phase.name==='primary-generation-gaps'&&chosen.phase.manifest.priorityOverrides?.sourceHash===hash(priorities)&&chosen.input.commonSenseCorrectionSource===priorityPath&&['word','pos','meaning','hint','reference'].every(key=>same(chosen.input[key],correction[key]));
  if(correction&&!chosen.phase.name.startsWith('common-')&&!priorityGap){report.superseded.push({id,reason:'reserved-for-pinned-common-sense-stage',sources:all.map(row=>({stage:row.phase.name,chunk:row.chunk}))});continue;}
  if(all.length>1&&all[1].rank===chosen.rank){report.conflicts.push({id,issues:['equal-priority-source-collision'],sources:all.map(row=>row.phase.name)});continue;}
  for(const old of all.slice(1))report.superseded.push({id,stage:old.phase.name,chunk:old.chunk,selectedStage:chosen.phase.name,reason:'higher-priority-pinned-revision'});
  const {phase,source,state,adapter,record,recordId,referenceHash,candidates,chunk}=chosen,input=chosen.input,m=phase.manifest,known=canonical.get(id)??[];
  const adapterInput=m.adapterItems?.find(item=>idOf(item)===id)??null;
  const item={...targetOf(adapterInput??input),input:clone(input),...adapterInput&&{adapterInput:clone(adapterInput)},...m.metadata===true&&{metadata:true},stage:phase.name,chunk,recordId,sourceRefs:clone((adapterInput??input).sourceRefs??[]),requiresClosure:!!referenceHash,dependenciesClosed:false,referenceBankHash:referenceHash,originalAdapterHash:state?.protocolHash??null,originalStateSHA:source?.sha256??null,evidence:{manifestPath:phase.manifestPath,manifestSHA:phase.manifestSHA,statePath:source?.path??null,stateSHA:source?.sha256??null,recordPath:source?.path&&recordId?source.path+'#/records/'+pointer(recordId):null,generateRawSHA:typeof record?.generateRawResponse?.content==='string'?sha(record.generateRawResponse.content):null,reviewRawSHA:typeof record?.reviewRawResponse?.content==='string'?sha(record.reviewRawResponse.content):null},priorDispatch:{phase:record?.phase??null,status:record?.status??null,error:record?.error??null,uncertain:!!record?.phase&&!record?.[record.phase+'Response'],generateFinishReason:record?.generateRawResponse?.finishReason??null,generateRefusal:record?.generateRawResponse?.refusal??null},humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false};
  const conflict=issues=>report.conflicts.push({...item,issues:unique(issues)}),put=(name,issues)=>report.queues[name].items.push({...item,runnable:name!=='repair-existing'||item.existingEntry?.senses.length===1,issues:unique(issues),repairIssues:unique([...list(input.repairIssues),...list(item.repairIssues),...issues])});
  if(chosen.errors.length){conflict(chosen.errors);continue;}if(known.length>1||Object.hasOwn(publishedWords,id)){conflict(['canonical-or-published-ID-collision']);continue;}
  if(new Set(candidates.map(row=>row.hash)).size>1){conflict(['multiple-generated-versions']);continue;}
  const original=m.mode==='repair'?input.existingEntry:m.mode==='review'?input:null,canonicalEntry=known[0]?.entry??null,candidate=candidates[0]?.entry??(m.mode!=='generate'?original:null),entry=candidate??canonicalEntry;
  if(canonicalEntry&&!legal(canonicalEntry)||entry&&!legal(entry)){conflict(['existing-content-is-not-a-legal-draft']);continue;}
  if(entry&&entry.word!==input.word){conflict(['word-identity-mismatch']);continue;}
  if(m.mode==='generate'&&entry&&(entry.version!==1||['kind','caseSensitive','variants'].some(key=>!same(entry[key],input[key])))){conflict(['generated-lexical-identity-mismatch']);continue;}
  if(original){
   if(!legal(original)||candidate&&!identity(original,candidate)){conflict(['proposal-identity-or-version-mismatch']);continue;}
   const originalHash=entryHash(original),canonicalHash=canonicalEntry?entryHash(canonicalEntry):null,newHash=entry?entryHash(entry):null;
   if(input.originalEntryHash!==undefined&&input.originalEntryHash!==originalHash){conflict(['input-original-entry-hash-mismatch']);continue;}
   if(!canonicalEntry||!identity(original,canonicalEntry)||canonicalHash!==originalHash&&canonicalHash!==newHash){conflict(['stale-or-missing-canonical-proposal-binding']);continue;}
   if(m.mode==='repair'&&record?.originalHashes&&!record.originalHashes.some(row=>row.entryId===id&&row.entryHash===originalHash)){conflict(['record-original-hash-mismatch']);continue;}
   item.canonicalBinding={originalEntryHash:originalHash,currentEntryHash:canonicalHash,proposalEntryHash:newHash,status:canonicalHash===newHash?'already-matches-proposal':'matches-original',mergedByThisTool:false};item.mergeOriginalEntryHash=canonicalHash;
  }else if(canonicalEntry&&candidate&&entryHash(canonicalEntry)!==entryHash(candidate)){conflict(['canonical-content-changed']);continue;}
  const outputRows=(proposals.get(id)??[]).filter(row=>row.file===chosen.output);if(outputRows.length>1||outputRows.some(row=>!entry||!legal(row.entry)||entryHash(row.entry)!==entryHash(entry))){conflict(['proposal-file-content-conflict']);continue;}
  item.existingEntry=entry?clone(entry):null;item.originalEntryHash=entry?entryHash(entry):null;item.canonicalEntryHash=canonicalEntry?entryHash(canonicalEntry):null;item.canonicalFiles=known.map(row=>row.file).filter(Boolean);item.outputPath=chosen.output;item.outputMissing=![...canonicalDrafts,...proposalEntries].some(row=>row.file===chosen.output&&idOf(row.entry??row)===id);item.recoveredFrom=unique(candidates.map(row=>row.origin));item.sourceEntryHashes=unique(candidates.map(row=>row.hash));item.rawEntryEvidence=clone(candidates.filter(row=>row.rawEvidence).map(row=>row.rawEvidence));
  if(!entry){try{adapter.buildCandidateBank([input],{publishedWords,seed:hash([id])});}catch(error){conflict(['candidate-bank-unavailable: '+error.message]);continue;}put('missing',['No legal generated, canonical or original proposal content exists.']);continue;}
  let candidateBank,local;try{const batchInputs=record?record.ids.map(value=>m.items.find(row=>idOf(row)===value)):[input];if(m.mode!=='review')candidateBank=adapter.buildCandidateBank(batchInputs,{publishedWords,seed:hash(record?.ids??[id])});local=adapter.checkReadyDraft(entry,{publishedWords,books,basicWords,candidateBank,batchEntries:[entry,...list(record?.normalizedEntries).filter(legal)]});}catch(error){local={errors:[error.message]};}
  item.dependenciesPending=clone(local.dependenciesPending??[]);const boundHash=entryHash(entry),storedLocal=list(record?.localChecks).find(row=>row.entryId===id&&row.entryHash===boundHash),rejected=list(state.rejected).find(row=>row.entry?.id===id&&legal(row.entry)&&entryHash(row.entry)===boundHash);
  const localErrors=unique([...list(local.errors),...list(storedLocal?.errors),...list(rejected?.errors),...candidates.filter(row=>row.hash===boundHash).flatMap(row=>row.protocolErrors)]);
  if(localErrors.length){put('repair-existing',localErrors);continue;}
  if(m.mode==='repair'&&!candidates.length){put('repair-existing',['Original repair attempt produced no replacement; preserve the existing draft and stated repair issues.']);continue;}
  const review=boundReview(record,entry,adapter,local,publishedWords);item.paidReview={complete:review.complete,origin:review.origin??null,reason:review.reason??null,reusedOffline:review.complete};
  if(!review.complete){if(review.bindingError)conflict([review.reason]);else put('review-existing',[review.reason]);continue;}
  if(rejected&&list(rejected.issues).some(issue=>!review.issues.some(parsed=>same(parsed,issue)))){conflict(['unmatched-original-rejection-evidence']);continue;}
  const hard=review.issues.filter(issue=>['multiple-answers','wrong-answer','no-answer'].includes(issue.type)||review.typed&&issue.type==='language');if(hard.length){put('repair-existing',hard.map(issue=>issue.detail||issue.type));continue;}
  if(review.issues.some(issue=>issue.type==='unassessed')){put('review-existing',review.issues.filter(issue=>issue.type==='unassessed').map(issue=>issue.detail));continue;}
  const warnings=[],unclassified=[];for(const issue of review.issues.filter(issue=>issue.type==='language')){const row=review.manifest.rows.find(row=>row.id===issue.rowId),word=row?.choices.find(choice=>choice.id===row.expectedChoiceId)?.word,decision=classifyStyleReason(issue.detail,{expectedWord:word,caseSensitive:entry.caseSensitive===true});if(decision.disposition==='editorial-warning')warnings.push(issue.detail);else unclassified.push(issue.detail);}
  if(unclassified.length){report.adjudicateLanguage.push({...item,issues:unclassified});continue;}
  report.retained.push({...item,offlineWarnings:warnings,disposition:original?'proposal-review-complete-awaiting-explicit-merge':'existing-paid-review-complete',machineAcceptanceNotHumanApproval:true});
 }
 const paid=Object.values(report.queues).flatMap(queue=>queue.items),paidIds=paid.map(item=>item.id);if(new Set(paidIds).size!==paidIds.length)throw new Error('Secondary paid queues are not ID-exclusive');
 for(const queue of Object.values(report.queues))queue.referenceBanks=report.referenceBanks;
 report.counts={phases:phases.length,observedUniqueIds:groups.size,...Object.fromEntries(Object.entries(report.queues).map(([name,queue])=>[name,queue.items.length])),recoveredEntries:report.recoveredEntries.length,retained:report.retained.length,conflicts:report.conflicts.length,deferredChunks:report.deferred.length,adjudicateLanguage:report.adjudicateLanguage.length,supersededSources:report.superseded.length};
 report.execution={review:'Keep wrappers for the reference adapter itemsMap; core mode=review receives existingEntry only. Do not use a published-only adapter for reference reviews.',repair:'Use existingEntry as the replacement input; canonicalBinding/mergeOriginalEntryHash govern a separate explicit draft merge.',references:'Banks are source glosses, not full entries; all reference rows require closure and human review before publication.',missing:'Only no-content rows; retain prior dispatch uncertainty and use a new explicit stage on the same ledger.'};return report;
}

function read(root,file){const absolute=path.resolve(root,file),relative=path.relative(root,absolute);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Source path must stay in project');let current=root;for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.lstatSync(current).isSymbolicLink())throw new Error('Source links are not permitted');}const bytes=fs.readFileSync(absolute);return {value:JSON.parse(bytes.toString('utf8')),path:relative.split(path.sep).join('/'),sha256:sha(bytes)};}
function entries(root,relative){const dir=path.join(root,relative);if(!fs.existsSync(dir))return [];const result=[];for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(item.isSymbolicLink())throw new Error('Content links are not permitted');const file=relative+'/'+item.name;if(item.isDirectory())result.push(...entries(root,file));else if(item.isFile()&&item.name.endsWith('.json')){const data=read(root,file);if(!Array.isArray(data.value))throw new Error('Content must be an entry array');for(const entry of data.value)result.push({entry,file:data.path});}}return result;}
export function main({root=ROOT,jobDir='.local/vocabulary-openai/full-20261203',outDir}={}){
 root=fs.realpathSync(root);const bank=read(root,path.join(jobDir,'published-bank.json')),secondary=path.resolve(root,jobDir,'secondary'),phases=[];
 if(fs.existsSync(secondary))for(const directory of fs.readdirSync(secondary,{withFileTypes:true})){if(directory.isSymbolicLink())throw new Error('Phase links are not permitted');if(!directory.isDirectory())continue;const folder=path.join(secondary,directory.name);if(!fs.existsSync(path.join(folder,'manifest.json')))continue;const manifest=read(root,path.join(folder,'manifest.json')),summary=fs.existsSync(path.join(folder,'summary.json'))?read(root,path.join(folder,'summary.json')).value:{},states={};
  for(const [chunk,status] of Object.entries(summary.chunks??{}))if(status.status==='complete'){if(!/^\d{4}$/.test(chunk))throw new Error('Invalid chunk ID');const file=path.join(folder,chunk,'state.json');if(fs.existsSync(file+'.lock'))states[chunk]={locked:true};else if(fs.existsSync(file)){const source=read(root,file);states[chunk]={state:source.value,path:source.path,sha256:source.sha256};}}
  phases.push({name:directory.name,manifest:manifest.value,manifestPath:manifest.path,manifestSHA:manifest.sha256,summary,states});
 }
 const priorityFile=['.local/vocabulary-openai/common-sense-production-targets.json','.local/vocabulary-openai/common-sense-final-targets.json'].find(file=>fs.existsSync(path.join(root,file))),priorities=priorityFile?read(root,priorityFile):null,metadataFile=path.join(root,'.local/common-metadata-adapter.mjs');
 const report=prepareSecondaryCloseout({phases,publishedBank:bank.value,canonicalDrafts:entries(root,'content/drafts'),proposalEntries:entries(root,'content/proposals'),priorities:priorities?.value,priorityPath:priorities?.path,metadataSourceHash:fs.existsSync(metadataFile)?sha(fs.readFileSync(metadataFile)):null});report.evidence={publishedBank:{path:bank.path,sha256:bank.sha256},priorities:priorities&&{path:priorities.path,sha256:priorities.sha256}};
 if(outDir){const output=path.resolve(root,outDir);if(path.relative(path.join(root,OUTPUT_BASE),path.dirname(output))!==''||!OUTPUT_NAME.test(path.basename(output))||fs.existsSync(output))throw new Error('Output must be a new secondary-closeout-<safe-label> directory under project .local/vocabulary-openai');let current=root;for(const part of path.relative(root,output).split(path.sep)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('Output links are not permitted');}fs.mkdirSync(output,{recursive:true});for(const [name,queue] of Object.entries(report.queues))fs.writeFileSync(path.join(output,name+'.json'),JSON.stringify(queue,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(output,'audit.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});}
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){const options={};for(let index=2;index<process.argv.length;index+=2){const key={'--root':'root','--job-dir':'jobDir','--out-dir':'outDir'}[process.argv[index]],value=process.argv[index+1];if(!key||!value)throw new Error('Invalid argument');options[key]=value;}console.log(JSON.stringify(main(options).counts));}
