// Offline export only. Completed paid evidence is read, never rewritten.
// Draft structure is preserved even when language QA failed or is incomplete.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries} from '../shared/core.mjs';
import {draftItem} from './draft-content.mjs';
import {buildCandidateBank,normalizeBatch} from './vocabulary-batch-protocol.mjs';
import {OPENAI_VOCABULARY_PRICING} from './generate-vocabulary-openai.mjs';
import {entryHash} from './content-workbench.mjs';
import {createQualityAdapter,parseQualityReview} from './vocabulary-quality-protocol.mjs';

const PROJECT=fileURLToPath(new URL('../',import.meta.url));
const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
const list=value=>Array.isArray(value)?value:[];
const clone=value=>structuredClone(value);
const protocolHash=()=>hash(['compact-batch-v1',fs.readFileSync(new URL('./vocabulary-batch-protocol.mjs',import.meta.url),'utf8')]);
const logicalPath=(root,file)=>{const relative=path.relative(root,file);return relative&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)?relative.split(path.sep).join('/'):file;};
function read(file){const bytes=fs.readFileSync(file);return {value:JSON.parse(bytes.toString('utf8')),sha256:sha(bytes),file};}
function inputFile(dir,names){const found=names.find(name=>fs.existsSync(path.join(dir,name)));if(!found)throw new Error('缺少原始证据：'+names.join(' / '));return path.join(dir,found);}
function atomic(file,value){
 const text=JSON.stringify(value,null,2)+'\n';if(fs.existsSync(file)&&fs.readFileSync(file,'utf8')===text)return false;
 fs.mkdirSync(path.dirname(file),{recursive:true});const temporary=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{fs.writeFileSync(temporary,text,{flag:'wx'});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}return true;
}
export function productionChunkFingerprint(items,publishedWords,{pipelineHash=protocolHash()}={}){
 const normalized=items.map(raw=>{const base=draftItem(raw);return {...base,id:base.id??base.word,...raw.pos&&{pos:raw.pos},...raw.meaning&&{meaning:raw.meaning},...raw.reference&&{reference:raw.reference},...raw.candidateIds&&{candidateIds:raw.candidateIds}};});
 return hash({mode:'generate',batchSize:5,items:normalized,protocol:pipelineHash,publishedWords,pricing:OPENAI_VOCABULARY_PRICING,reasoning:'medium',generateTokens:5000,reviewTokens:3000});
}
function rawResponse(record){
 if(record.generateResponse!==undefined)return {value:record.generateResponse,origin:'generateResponse'};
 const content=record.generateRawResponse?.content;if(typeof content!=='string')return {error:'missing-generated-response'};
 try{return {value:JSON.parse(content),origin:'generateRawResponse.content'};}catch{return {error:'raw-response-json-incomplete-or-invalid'};}
}
function boundReview(record,entry,{quality=false}={}){
 const contentHash=entryHash(entry),manifest=record?.preparedReview?.manifest;
 if(record?.status!=='complete'||!record.reviewResponse||!manifest||!Array.isArray(record.verdict?.judgements))return false;
 if(quality){try{const verified=parseQualityReview(record.reviewResponse,manifest);if(hash(verified.judgements)!==hash(record.verdict.judgements)||hash(verified.issues)!==hash(record.verdict.issues))return false;}catch{return false;}}
 if(list(record.verdict.issues).some(issue=>issue.entryId===entry.id))return false;
 const expected=entry.senses.flatMap(sense=>sense.contexts.map((_,index)=>[sense.id,index+1]));
 return expected.every(([senseId,context])=>{
  const rows=list(manifest.rows).filter(row=>row.entryId===entry.id&&row.senseId===senseId&&row.context===context&&row.entryHash===contentHash);
  if(rows.length!==1)return false;const row=rows[0],judgements=record.verdict.judgements.filter(value=>value.id===row.id&&value.entryId===entry.id&&value.senseId===senseId&&value.context===context);
  return judgements.length===1&&judgements[0].matches===true&&list(judgements[0].chosen).length===1&&judgements[0].chosen[0]===row.expectedChoiceId;
 });
}
function collectChunk({chunk,items,state,bank,fingerprintMatches}){
 const expected=new Map(items.map(item=>[item.id??item.word,item])),candidates=new Map(),issues=[],records=Object.entries(state.records||{});
 const entryRecord=id=>records.find(([,record])=>list(record.ids).includes(id));
 function add(entry,origin,rank,recordId,row){
  const target=expected.get(entry?.id),errors=validateEntries([entry]);
  if(!target||entry?.status!=='draft'||errors.length){issues.push({entryId:entry?.id??null,origin,code:!target?'outside-pinned-chunk':entry?.status!=='draft'?'not-draft':'invalid-draft-structure',errors});return;}
  if(entry.word!==draftItem(target).word){issues.push({entryId:entry.id,origin,code:'word-identity-mismatch'});return;}
  const record=recordId===undefined?entryRecord(entry.id):records.find(([id])=>id===recordId);
  if(record&&!list(record[1].ids).includes(entry.id)){issues.push({entryId:entry.id,origin,code:'record-identity-mismatch'});return;}
  const candidate={entry:clone(entry),hash:entryHash(entry),origin,rank,recordId:record?.[0]??null,record:record?.[1]??null,row};
  if(!candidates.has(entry.id))candidates.set(entry.id,[]);candidates.get(entry.id).push(candidate);
 }
 for(const row of list(state.accepted))add(row.entry,'accepted',100,undefined,row);
 for(const row of list(state.rejected))add(row.entry,'rejected',90,undefined,row);
 for(const [recordId,record] of records)for(const entry of list(record.normalizedEntries))add(entry,'normalizedEntries',80,recordId);
 for(const [recordId,record] of records){
  const raw=rawResponse(record);if(raw.error){if(!list(record.normalizedEntries).length)issues.push({recordId,code:raw.error,originalBatchError:record.error??null,finishReason:record.generateRawResponse?.finishReason??null,refusal:record.generateRawResponse?.refusal??null});continue;}
  const ids=list(record.ids);if(!ids.length||new Set(ids).size!==ids.length||ids.some(id=>!expected.has(id))){issues.push({recordId,code:'invalid-record-source-identities'});continue;}
  if(!fingerprintMatches){issues.push({recordId,code:'salvage-skipped-unverified-pinned-fingerprint'});continue;}
  let candidateBank;try{candidateBank=buildCandidateBank(ids.map(id=>expected.get(id)),{publishedWords:bank.words,seed:hash(ids)});}catch(error){issues.push({recordId,code:'candidate-bank-reconstruction-failed',error:error.message});continue;}
  const rawEntries=raw.value?.entries;
  if(!Array.isArray(rawEntries)){issues.push({recordId,code:'missing-raw-entries-array'});continue;}
  for(const value of rawEntries){
   if(!ids.includes(value?.id)){issues.push({recordId,entryId:value?.id??null,code:'raw-entry-outside-record'});continue;}
   // Reuse the original full-batch bank. Single-item normalization salvages
   // legal siblings only; it never reruns or upgrades the original batch QA.
   try{const [entry]=normalizeBatch({entries:[value]},[expected.get(value.id)],{publishedWords:bank.words,candidateBank});add(entry,'salvaged-'+raw.origin,10,recordId);}
   catch(error){issues.push({recordId,entryId:value.id,code:'raw-entry-not-legally-normalizable',error:error.message});}
  }
 }
 const entries=[],metadata=[];
 for(const item of items){
  const id=item.id??item.word,versions=candidates.get(id);if(!versions?.length)continue;
  versions.sort((a,b)=>b.rank-a.rank);const selected=versions[0],hashes=[...new Set(versions.map(value=>value.hash))],record=selected.record;
  const accepted=versions.find(value=>value.origin==='accepted'&&value.hash===selected.hash&&value.row?.entryHash===value.hash),rejected=versions.find(value=>value.origin==='rejected'&&value.hash===selected.hash);
  const rawFlags={finishReason:record?.generateRawResponse?.finishReason??null,refusal:record?.generateRawResponse?.refusal??null,originalBatchStatus:record?.status??null,originalBatchError:record?.error??null};
  let status=accepted&&fingerprintMatches&&boundReview(record,selected.entry,{quality:state.protocolHash===createQualityAdapter().hash})?'machine-accepted':rejected?'needs-repair':'review-incomplete';
  if(hashes.length>1)status='needs-repair';
  entries.push(selected.entry);
  metadata.push({entryId:id,entryHash:selected.hash,chunk,status,humanReviewed:false,publicationApproved:false,sourceRefs:clone(item.sourceRefs||[]),origins:[...new Set(versions.map(value=>value.origin))],recordId:selected.recordId,originalModelDisposition:accepted?'accepted':rejected?'rejected':'unclassified',originalIssues:clone(rejected?.row?.issues??list(record?.verdict?.issues).filter(issue=>issue.entryId===id)),originalErrors:clone(rejected?.row?.errors??[]),...rawFlags,...hashes.length>1&&{conflictingEvidenceHashes:hashes},salvagedFromRaw:versions.some(value=>value.origin.startsWith('salvaged-'))&&!versions.some(value=>!value.origin.startsWith('salvaged-')),fingerprintVerified:fingerprintMatches});
 }
 return {entries,metadata,issues,missingEntryIds:items.map(item=>item.id??item.word).filter(id=>!candidates.has(id))};
}

export function main({jobDir,root=PROJECT,chunkSize}={}){
 if(!jobDir)throw new Error('需要指定 jobDir');root=path.resolve(root);jobDir=path.resolve(jobDir);
 const summaryInput=read(inputFile(jobDir,['summary.json','job.summary.json'])),manifestInput=read(inputFile(jobDir,['primary-manifest.json','.primary-manifest.json'])),bankInput=read(inputFile(jobDir,['published-bank.json']));
 const summary=summaryInput.value,manifest=manifestInput.value,bank=bankInput.value,items=manifest.items;
 const knownPipelineHashes=new Set([protocolHash(),createQualityAdapter().hash]);
 if(!Array.isArray(items)||!bank.words||typeof bank.words!=='object'||!summary.chunks||typeof summary.chunks!=='object')throw new Error('固定manifest、bank或summary格式无效');
 if(new Set(items.map(item=>item.id??item.word)).size!==items.length)throw new Error('固定manifest存在重复ID');
 if(summary.manifestHash&&summary.manifestHash!==hash(items))throw new Error('summary与固定manifest哈希不一致');
 chunkSize=chunkSize??manifest.chunkSize??25;if(!Number.isSafeInteger(chunkSize)||chunkSize<1)throw new Error('chunkSize无效');
 const completed=Object.entries(summary.chunks).filter(([,chunk])=>chunk.status==='complete').sort(([a],[b])=>a.localeCompare(b));
 if(completed.some(([id])=>!/^\d{4}$/.test(id)||Number(id)<1))throw new Error('chunk ID无效');
 const lock=path.join(jobDir,'.offline-draft-export.lock');let handle;
 try{
  handle=fs.openSync(lock,'wx');fs.writeFileSync(handle,JSON.stringify({pid:process.pid}));
  const draftsDir=path.join(root,'content/drafts'),qualityFile=path.join(root,'content/quality/openai-full-primary-progress.json'),owners=new Map();
  const protectedIds=new Set(Object.entries(bank.words).flatMap(([id,word])=>[id,...word.entryId?[word.entryId]:[]]));
  const publishedDir=path.join(root,'content/words');
  if(fs.existsSync(publishedDir))for(const file of fs.readdirSync(publishedDir).filter(file=>file.endsWith('.json'))){const entries=read(path.join(publishedDir,file)).value;if(!Array.isArray(entries))throw new Error('既有content/words格式无效');for(const entry of entries){protectedIds.add(entry.id);for(const sense of list(entry.senses))protectedIds.add(sense.id);}}
  if(fs.existsSync(draftsDir))for(const file of fs.readdirSync(draftsDir).filter(file=>file.endsWith('.json'))){const entries=read(path.join(draftsDir,file)).value;if(!Array.isArray(entries))throw new Error('既有draft格式无效：'+file);for(const entry of entries){if(!owners.has(entry.id))owners.set(entry.id,[]);owners.get(entry.id).push({file,entry});}}
  const report={schema:1,kind:'offline-production-draft-export',humanReviewed:false,publicationApproved:false,jobDir:logicalPath(root,jobDir),evidence:{manifest:{path:logicalPath(root,manifestInput.file),sha256:manifestInput.sha256},publishedBank:{path:logicalPath(root,bankInput.file),sha256:bankInput.sha256},summarySnapshot:{path:logicalPath(root,summaryInput.file),sha256:summaryInput.sha256}},originalSummaryCounters:{accepted:summary.accepted??null,rejected:summary.rejected??null,processed:summary.processed??null},counts:{completedChunks:completed.length,exportedChunks:0,originalModelAcceptedCount:0,originalModelRejectedCount:0,allGeneratedExportedCount:0,machineAcceptedExported:0,needsRepairExported:0,reviewIncompleteExported:0},chunks:{},entries:{}};
  for(const [chunk,sourceSummary] of completed){
   const outputName='openai-full-primary-'+chunk+'.json',outputFile=path.join(draftsDir,outputName),stateFile=path.join(jobDir,'primary-'+chunk,'state.json');
   const start=(Number(chunk)-1)*chunkSize,pinned=items.slice(start,start+chunkSize);
   const info={status:'not-exported',originalSummary:clone(sourceSummary),output:logicalPath(root,outputFile),issues:[]};report.chunks[chunk]=info;
   if(!pinned.length||pinned.length!==sourceSummary.input){info.issues.push({code:'chunk-input-count-mismatch'});continue;}
   if(!fs.existsSync(stateFile)){info.issues.push({code:'original-state-missing'});continue;}
   const stateInput=read(stateFile),state=stateInput.value;info.state={path:logicalPath(root,stateFile),sha256:stateInput.sha256};
   if(!state.lastRun||state.lastRun.stopped){info.issues.push({code:'state-not-completed'});continue;}
   info.originalModelAcceptedCount=list(state.accepted).length;info.originalModelRejectedCount=list(state.rejected).length;
   report.counts.originalModelAcceptedCount+=info.originalModelAcceptedCount;report.counts.originalModelRejectedCount+=info.originalModelRejectedCount;
   const fingerprintMatches=state.mode==='generate'&&knownPipelineHashes.has(state.protocolHash)&&state.fingerprint===productionChunkFingerprint(pinned,bank.words,{pipelineHash:state.protocolHash});
   const collected=collectChunk({chunk,items:pinned,state,bank,fingerprintMatches});info.issues.push(...collected.issues);info.missingEntryIds=collected.missingEntryIds;
   const conflicts=collected.entries.flatMap(entry=>protectedIds.has(entry.id)?[{entryId:entry.id,code:'published-id-conflict'}]:(owners.get(entry.id)||[]).flatMap(owner=>owner.file!==outputName?[{entryId:entry.id,code:'other-draft-id-conflict',file:owner.file}]:entryHash(owner.entry)!==entryHash(entry)?[{entryId:entry.id,code:'existing-chunk-content-changed'}]:[]));
   if(conflicts.length){info.issues.push(...conflicts);continue;}
   const allErrors=validateEntries(collected.entries);if(allErrors.length){info.issues.push({code:'chunk-structure-error',errors:allErrors});continue;}
   atomic(outputFile,collected.entries);info.status='exported';info.allGeneratedExportedCount=collected.entries.length;info.outputSha256=sha(fs.readFileSync(outputFile));report.counts.exportedChunks++;report.counts.allGeneratedExportedCount+=collected.entries.length;
   for(const row of collected.metadata){
    const statePath=logicalPath(root,stateFile),recordPath=row.recordId===null?statePath:statePath+'#/records/'+row.recordId;
    row.evidence={statePath,stateSha256:stateInput.sha256,recordPath,manifestPath:logicalPath(root,manifestInput.file)};
    row.paidEvidencePaths=[recordPath,...['requests.jsonl','events.jsonl'].filter(file=>fs.existsSync(path.join(jobDir,file))).map(file=>logicalPath(root,path.join(jobDir,file)))];
    report.entries[row.entryHash]=row;if(row.status==='machine-accepted')report.counts.machineAcceptedExported++;else if(row.status==='needs-repair')report.counts.needsRepairExported++;else report.counts.reviewIncompleteExported++;
    if(!owners.has(row.entryId))owners.set(row.entryId,[]);if(!owners.get(row.entryId).some(owner=>owner.file===outputName))owners.get(row.entryId).push({file:outputName,entry:collected.entries.find(entry=>entry.id===row.entryId)});
   }
  }
  atomic(qualityFile,report);return report;
 }catch(error){if(error.code==='EEXIST')throw new Error('离线导出锁已存在，需先人工核对');throw error;}
 finally{if(handle!==undefined){fs.closeSync(handle);fs.unlinkSync(lock);}}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 let jobDir,root;for(let i=2;i<process.argv.length;i++){const flag=process.argv[i],value=process.argv[++i];if(!value||value.startsWith('--'))throw new Error('参数缺值');if(flag==='--job-dir')jobDir=value;else if(flag==='--root')root=value;else throw new Error('未知参数：'+flag);}
 console.log(JSON.stringify(main({jobDir,root}).counts));
}
