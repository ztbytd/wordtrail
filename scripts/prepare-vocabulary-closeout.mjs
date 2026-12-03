// Offline closeout work items only. Never dispatches, edits old evidence, changes
// content status, or resets accounting. Existing drafts are never regenerated.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {buildPrimaryRecoveryPlan} from './plan-openai-primary-recovery.mjs';
import {reassessStyleState,classifyStyleReason} from './reassess-openai-style.mjs';
import {productionChunkFingerprint} from './export-vocabulary-production.mjs';
import {buildCandidateBank,normalizeBatch,checkReadyDraft,parseCompactReview,COMPACT_PROTOCOL_HASH,COMPACT_PROTOCOL_VERSION} from './vocabulary-batch-protocol.mjs';
import {createQualityAdapter,parseQualityReview,QUALITY_PROTOCOL_HASH,QUALITY_PROTOCOL_VERSION} from './vocabulary-quality-protocol.mjs';
import {validateEntries} from '../shared/core.mjs';
import {normalizeDraft} from './draft-content.mjs';
import {entryHash} from './content-workbench.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const list=value=>Array.isArray(value)?value:[];
const hash=value=>createHash('sha256').update(value).digest('hex');
const jsonHash=value=>hash(JSON.stringify(value));
const clone=value=>structuredClone(value);
const idOf=item=>item.id??item.word;
const unique=values=>[...new Set(values)];
const queueNames=['generationMissing','reviewExisting','repairExisting','adjudicateLanguage','conflicts'];
const originalPipeline=()=>jsonHash(['compact-batch-v1',fs.readFileSync(new URL('./vocabulary-batch-protocol.mjs',import.meta.url),'utf8')]);
const keyIssue=issue=>JSON.stringify([issue?.rowId,issue?.type,issue?.detail]);
const pointerKey=key=>String(key).replace(/~/g,'~0').replace(/\//g,'~1');
function boundAdjudication(rows,{entry,sourceSha,issue,manifest,parsed}){
 const found=rows.filter(row=>row.entryId===entry.id&&row.rowId===issue.rowId);if(found.length!==1)return null;
 const decision=found[0],row=manifest.rows.find(row=>row.id===issue.rowId),judgement=parsed.judgements.find(row=>row.id===issue.rowId);
 const choices=value=>list(value).map(({id,word})=>({id,word}));
 if(decision.reviewed!==true||decision.entryHash!==entryHash(entry)||decision.sourceStateSHA!==sourceSha||decision.reason!==issue.detail||decision.originalIssueType!=='language'||decision.cloze!==row?.cloze||decision.expectedChoiceId!==row?.expectedChoiceId||JSON.stringify(decision.chosen)!==JSON.stringify(judgement?.chosen)||JSON.stringify(choices(decision.choices))!==JSON.stringify(choices(row?.choices)))return null;
 const classes={'affirmative-explanation':'editorial-warning','editorial-style-warning':'editorial-warning','real-language-defect':'repair','review-unassessed':'review','uncertain':'unclassified'};
 if(!Object.hasOwn(classes,decision.classification)||classes[decision.classification]!==decision.disposition)return null;return decision;
}

// A closed object prefix is existing paid text, not a guessed JSON completion.
// Stop at the first unclosed object; never manufacture brackets or fields.
export function savedGenerationEntries(record){
 if(Array.isArray(record?.generateResponse?.entries))return {entries:record.generateResponse.entries,origin:'generateResponse'};
 const content=record?.generateRawResponse?.content;if(typeof content!=='string')return {entries:[],origin:null};
 try{const value=JSON.parse(content);return {entries:list(value.entries),origin:'generateRawResponse.complete-json'};}catch{}
 const prefix=/^\s*\{\s*"entries"\s*:\s*\[/.exec(content);if(!prefix)return {entries:[],origin:'generateRawResponse.unparsed'};
 let at=prefix[0].length;const entries=[];
 while(at<content.length){
  while(/[\s,]/.test(content[at]||'')&&at<content.length)at++;
  if(content[at]!=='{')break;const start=at;let depth=0,quoted=false,escaped=false,closed=false;
  for(;at<content.length;at++){
   const char=content[at];if(quoted){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;continue;}
   if(char==='"'){quoted=true;continue;}if(char==='{')depth++;else if(char==='}'&&--depth===0){at++;closed=true;break;}
  }
  if(!closed)break;try{entries.push(JSON.parse(content.slice(start,at)));}catch{break;}
 }
 return {entries,origin:entries.length?'generateRawResponse.closed-object-prefix':'generateRawResponse.unparsed'};
}
function paidReview(record,entry){
 const manifest=record?.preparedReview?.manifest;if(!manifest)return {complete:false,reason:'missing-review-manifest'};
 let raw=record.reviewResponse,origin='reviewResponse';
 if(raw===undefined){try{raw=JSON.parse(record.reviewRawResponse?.content);origin='reviewRawResponse.content';}catch{return {complete:false,reason:'missing-or-invalid-paid-review-json'};}}
 if(record.reviewRawResponse?.refusal)return {complete:false,reason:'paid-review-refused',origin};
 let parsed,typed;
 try{
  if(manifest.version===QUALITY_PROTOCOL_VERSION&&manifest.protocolHash===QUALITY_PROTOCOL_HASH){parsed=parseQualityReview(raw,manifest);typed=true;}
  else if(manifest.version===COMPACT_PROTOCOL_VERSION&&manifest.protocolHash===COMPACT_PROTOCOL_HASH){parsed=parseCompactReview(raw,manifest);typed=false;}
  else return {complete:false,reason:'unsupported-paid-review-protocol',origin};
 }catch(error){return {complete:false,reason:'invalid-paid-review: '+error.message,origin};}
 const expected=entry.senses.flatMap(sense=>sense.contexts.map((context,index)=>({senseId:sense.id,context:index+1,cloze:context.cloze}))),contentHash=entryHash(entry);
 for(const wanted of expected){
  const rows=list(manifest.rows).filter(row=>row.entryId===entry.id&&row.senseId===wanted.senseId&&row.context===wanted.context&&row.cloze===wanted.cloze&&row.entryHash===contentHash);
  if(rows.length!==1||parsed.judgements.filter(row=>row.id===rows[0].id).length!==1)return {complete:false,reason:'paid-review-does-not-bind-current-entry',origin};
 }
 return {complete:true,typed,parsed,manifest,origin,issues:parsed.issues.filter(issue=>issue.entryId===entry.id)};
}
function generatedCandidates(items,state,publishedWords,canSalvage){
 const byId=new Map(items.map(item=>[idOf(item),item])),values=new Map();
 const add=(entry,origin,protocolErrors=[])=>{if(!byId.has(entry?.id)||entry?.status!=='draft'||validateEntries([entry]).length)return;if(entry.word!==byId.get(entry.id).word)return;if(!values.has(entry.id))values.set(entry.id,[]);values.get(entry.id).push({entry,origin,hash:entryHash(entry),protocolErrors});};
 for(const row of [...list(state?.accepted),...list(state?.rejected)])add(row.entry,'saved-output');
 for(const record of Object.values(state?.records||{})){
  for(const entry of list(record.normalizedEntries))add(entry,'normalizedEntries');
  if(!canSalvage)continue;const ids=list(record.ids);if(!ids.length||ids.some(id=>!byId.has(id)))continue;
  let bank,bankError;try{bank=buildCandidateBank(ids.map(id=>byId.get(id)),{publishedWords,seed:jsonHash(ids)});}catch(error){bankError=error;}
  const saved=savedGenerationEntries(record),triples=new Map();
  for(const raw of saved.entries)if(ids.includes(raw?.id)&&Array.isArray(raw.sense?.distractors)){const key=JSON.stringify([...raw.sense.distractors].sort());if(!triples.has(key))triples.set(key,[]);triples.get(key).push(raw.id);}
  for(const raw of saved.entries){
   if(!ids.includes(raw?.id))continue;const repeated=[...triples.values()].some(values=>values.length>1&&values.includes(raw.id)),protocolErrors=repeated?['原批次中该词重复使用完全相同的干扰项三元组']:[];
   try{if(bankError)throw bankError;const [entry]=normalizeBatch({entries:[raw]},[byId.get(raw.id)],{publishedWords,candidateBank:bank});add(entry,saved.origin,protocolErrors);}
   catch(error){
    // A wrong candidate/POS/count is repair work on already generated content,
    // not permission to buy that word again. Keep only a genuine legal draft.
    if(!raw||Object.keys(raw).some(key=>!['id','phonetic','forms','sense'].includes(key)))continue;
    try{const entry=normalizeDraft({phonetic:raw.phonetic,forms:raw.forms,senses:[{...raw.sense,contexts:list(raw.sense?.contexts).map((context,index)=>({...context,level:index+1}))}]},byId.get(raw.id));add(entry,saved.origin,[...protocolErrors,error.message]);}catch{}
   }
  }
 }
 return values;
}

export function prepareVocabularyCloseout({manifest,summary,states={},canonicalDrafts=[],progress={},adjudication,publishedWords={},chunkSize=25}={}){
 if(adjudication&&(adjudication.kind!=='agent-review'||!Array.isArray(adjudication.rows)))throw new Error('离线裁定必须为agent-review逐行证据');
 const adjudicationRows=adjudication?.rows??[];
 const recovery=buildPrimaryRecoveryPlan({manifest,summary,states,chunkSize}),plan={schema:1,kind:'offline-vocabulary-closeout',humanReviewed:false,publicationApproved:false,queues:{},retained:[],deferred:[],warnings:[],originalSummaryCounters:{accepted:summary.accepted??null,rejected:summary.rejected??null,processed:summary.processed??null}};
 for(const name of queueNames)plan.queues[name]={schema:1,kind:name,mode:name==='generationMissing'?'generate':name==='reviewExisting'?'review':name==='repairExisting'?'repair':null,humanReviewed:false,publicationApproved:false,items:[]};
 const canonical=new Map();for(const raw of canonicalDrafts){const entry=raw?.entry??raw;if(!entry?.id)continue;if(!canonical.has(entry.id))canonical.set(entry.id,[]);canonical.get(entry.id).push({entry,file:raw?.entry?raw.file??null:null});}
 const progressById=new Map();for(const row of Object.values(progress.entries||{})){if(!progressById.has(row.entryId))progressById.set(row.entryId,[]);progressById.get(row.entryId).push(row);}
 const inputs=new Map(manifest.items.map(item=>[idOf(item),item]));
 for(const chunk of recovery.chunks){
  const targets=recovery.items.filter(item=>item.chunk===chunk.number);
  if(chunk.masterStatus!=='complete'){plan.deferred.push({chunk:chunk.number,status:chunk.masterStatus,ids:targets.map(item=>item.id)});continue;}
  const source=states[chunk.number],state=source?.state??(source?.locked&&!source.kind?null:source),sourceSha=source?.sourceSha256??null,sourcePath=source?.sourcePath??null;
  const targetItems=targets.map(target=>inputs.get(target.id)),pinned=state&&[originalPipeline(),createQualityAdapter().hash].includes(state.protocolHash)&&state.fingerprint===productionChunkFingerprint(targetItems,publishedWords,{pipelineHash:state.protocolHash});
  const candidates=generatedCandidates(targetItems,state,publishedWords,pinned),recordFor=id=>Object.entries(state?.records||{}).find(([,record])=>list(record.ids).includes(id));
  let reassessed;try{if(state)reassessed=reassessStyleState(state,{sourcePath,sourceSha256:sourceSha});}catch{}
  for(const target of targets){
   const input=inputs.get(target.id),found=recordFor(target.id),record=found?.[1],known=canonical.get(target.id)||[],saved=candidates.get(target.id)||[],entry=known[0]?.entry??saved[0]?.entry??null,contentHash=entry?entryHash(entry):null;
   const item={...clone(input),input:clone(input),sourceRefs:clone(input.sourceRefs||[]),existingEntry:entry?clone(entry):null,originalEntryHash:contentHash,originalStateSHA:sourceSha,originalState:{path:sourcePath,sha256:sourceSha},chunk:chunk.number,recordId:found?.[0]??null,canonicalFiles:known.map(row=>row.file).filter(Boolean),generationOrigins:unique(saved.map(row=>row.origin)),sourceEntryHashes:unique(saved.map(row=>row.hash)),priorDispatch:{phase:record?.phase??null,recordStatus:record?.status??null,sourceDisposition:target.disposition,uncertain:!!record?.phase&&!(record.phase==='review'?record.reviewResponse||record.reviewRawResponse?.content:record.generateResponse||record.generateRawResponse?.content),generateFinishReason:record?.generateRawResponse?.finishReason??null,generateRefusal:record?.generateRawResponse?.refusal??null},humanReviewed:false,publicationApproved:false,requiresHumanReview:true,issues:[]};
   item.paidEvidence={recordPath:sourcePath&&found?sourcePath+'#/records/'+pointerKey(found[0]):null,generateRawContentSHA:typeof record?.generateRawResponse?.content==='string'?hash(Buffer.from(record.generateRawResponse.content,'utf8')):null,reviewRawContentSHA:typeof record?.reviewRawResponse?.content==='string'?hash(Buffer.from(record.reviewRawResponse.content,'utf8')):null};
   const put=(name,issues)=>{item.issues=unique(issues);item.repairIssues=[...item.issues];if(name==='repairExisting')item.runnable=!!entry&&!validateEntries([entry]).length&&entry.senses?.length===1;plan.queues[name].items.push(item);};
   if(chunk.sourceRunLockPresent||chunk.evidenceErrors.length||target.disposition==='evidence-conflict'||!state||!sourceSha){put('conflicts',[...chunk.evidenceErrors,chunk.sourceRunLockPresent?'source-run-locked':!state?'original-state-missing':!sourceSha?'original-state-SHA-missing':'source-evidence-conflict']);continue;}
   if(!pinned){put('conflicts',['pinned-manifest-or-bank-fingerprint-mismatch']);continue;}
   if(!known.length&&new Set(saved.map(row=>row.hash)).size>1){put('conflicts',['multiple-generated-versions']);continue;}
   if(known.length>1||entry&&entry.word!==input.word||entry&&entry.status!=='draft'||Object.hasOwn(publishedWords,target.id)){put('conflicts',['canonical-ID-or-identity-conflict']);continue;}
   const progressRows=(progressById.get(target.id)||[]).filter(row=>row.entryHash===contentHash);
   if(progressRows.some(row=>row.evidence?.stateSha256&&row.evidence.stateSha256!==sourceSha)){put('conflicts',['progress-state-SHA-mismatch']);continue;}
   if(!entry){
    if(!pinned){put('conflicts',['unverified-pinned-generation-evidence']);continue;}
    put('generationMissing',['No canonical or legally salvageable draft exists for this pinned target.']);continue;
   }
   const structure=validateEntries([entry]);if(structure.length){put('repairExisting',structure);continue;}
   let local;try{local=checkReadyDraft(entry,{publishedWords});}catch(error){local={errors:[error.message]};}
   const boundGeneration=saved.some(row=>row.hash===contentHash),priorLocal=record?.localChecks?.find(row=>row.entryId===target.id&&row.entryHash===contentHash),priorRejected=list(state.rejected).find(row=>row.entry?.id===target.id&&entryHash(row.entry)===contentHash);
   const localErrors=[...local.errors,...list(priorLocal?.errors),...(boundGeneration?list(priorRejected?.errors):[]),...saved.filter(row=>row.hash===contentHash).flatMap(row=>row.protocolErrors||[])];
   if(localErrors.length){put('repairExisting',localErrors);continue;}
   const review=paidReview(record,entry);item.paidReview={complete:review.complete,origin:review.origin??null,reason:review.reason??null,reusedOffline:review.complete};
   if(!review.complete){put('reviewExisting',[review.reason]);continue;}
   const hard=review.issues.filter(issue=>['multiple-answers','wrong-answer','no-answer'].includes(issue.type));
   if(hard.length){put('repairExisting',hard.map(issue=>issue.detail||issue.type));continue;}
   if(review.typed){
    if(review.issues.some(issue=>issue.type==='language')){put('repairExisting',review.issues.filter(issue=>issue.type==='language').map(issue=>issue.detail));continue;}
    if(review.issues.some(issue=>issue.type==='unassessed')){put('reviewExisting',review.issues.filter(issue=>issue.type==='unassessed').map(issue=>issue.detail));continue;}
   }
   const language=review.issues.filter(issue=>issue.type==='language'),warnings=[],unclassified=[],unassessed=[],confirmedDefects=[];
   const prior=reassessed?.entries.find(row=>row.entryId===target.id&&row.entryHash===contentHash),warningKeys=new Set(list(prior?.editorialWarnings).map(row=>keyIssue(row.issue)));
   for(const issue of language){
    const decision=boundAdjudication(adjudicationRows,{entry,sourceSha,issue,manifest:review.manifest,parsed:review.parsed});
    if(decision){
     (item.appliedAdjudications??=[]).push({rowId:decision.rowId,entryHash:decision.entryHash,sourceStateSHA:decision.sourceStateSHA,classification:decision.classification,disposition:decision.disposition,reason:decision.reason,comment:decision.comment??null,humanReviewed:false});
     if(decision.disposition==='editorial-warning'){warnings.push(issue.detail);continue;}
     if(decision.disposition==='repair'){confirmedDefects.push(decision.comment||issue.detail);continue;}
     if(decision.disposition==='review'){unassessed.push(decision.comment||issue.detail);continue;}
     unclassified.push(decision.comment||issue.detail);continue;
    }
    const row=review.manifest.rows.find(row=>row.id===issue.rowId),judgement=review.parsed.judgements.find(row=>row.id===issue.rowId),expectedWord=row?.choices.find(choice=>choice.id===row.expectedChoiceId)?.word;
    const classified=classifyStyleReason(issue.detail,{expectedWord,caseSensitive:entry.caseSensitive===true});
    if(judgement?.matches&&judgement.chosen.length===1&&(warningKeys.has(keyIssue(issue))||classified.disposition==='editorial-warning'))warnings.push(issue.detail);
    else if(classified.classification==='review-unassessed')unassessed.push(issue.detail);else unclassified.push(issue.detail);
   }
   if(confirmedDefects.length){put('repairExisting',confirmedDefects);continue;}
   if(unclassified.length){put('adjudicateLanguage',unclassified);continue;}
   if(unassessed.length){put('reviewExisting',unassessed);continue;}
   plan.retained.push({...item,offlineWarnings:warnings,disposition:warnings.length?'paid-review-reused-with-editorial-warnings':'paid-review-complete',machineAcceptanceNotHumanApproval:true});
  }
 }
 const queued=queueNames.flatMap(name=>plan.queues[name].items),ids=queued.map(item=>item.id??item.word);if(new Set(ids).size!==ids.length)throw new Error('closeout queues are not ID-exclusive');
 plan.counts={...Object.fromEntries(queueNames.map(name=>[name,plan.queues[name].items.length])),retained:plan.retained.length,deferredChunks:plan.deferred.length,completedTargets:queued.length+plan.retained.length};
 plan.execution={generationMissing:'generate using items; explicit new run, never reset the old ledger',reviewExisting:'reviewExisting.items.map(item => item.existingEntry), mode review',repairExisting:'mode repair with each wrapper item; runnable=false requires offline structural normalization first',adjudicateLanguage:'offline adjudication; no automatic paid rewrite',conflicts:'resolve source/identity evidence offline; no automatic dispatch'};
 return plan;
}

export function main({jobDir,root=ROOT,outDir,adjudicationFile,chunkSize=25}={}){
 if(!jobDir)throw new Error('需要jobDir');root=path.resolve(root);jobDir=path.resolve(jobDir);
 const read=file=>{const bytes=fs.readFileSync(file);return {state:JSON.parse(bytes.toString('utf8')),sourcePath:path.relative(root,file).split(path.sep).join('/'),sourceSha256:hash(bytes)};};
 const manifest=read(path.join(jobDir,'primary-manifest.json')),summary=read(path.join(jobDir,'summary.json')),bank=read(path.join(jobDir,'published-bank.json')),states={};
 for(const [number,chunk] of Object.entries(summary.state.chunks||{}))if(chunk.status==='complete'){
  if(!/^\d{4}$/.test(number))throw new Error('chunk ID无效');const file=path.join(jobDir,'primary-'+number,'state.json'),locked=fs.existsSync(file+'.lock');states[number]=locked?{locked:true}:fs.existsSync(file)?{...read(file),locked:false}:null;
 }
 const canonicalDrafts=[],draftDir=path.join(root,'content/drafts');if(fs.existsSync(draftDir))for(const name of fs.readdirSync(draftDir).filter(name=>name.endsWith('.json')).sort()){const entries=read(path.join(draftDir,name)).state;if(!Array.isArray(entries))throw new Error('canonical draft文件必须为数组');for(const entry of entries)canonicalDrafts.push({entry,file:'content/drafts/'+name});}
 const progressFile=path.join(root,'content/quality/openai-full-primary-progress.json'),progress=fs.existsSync(progressFile)?read(progressFile).state:{};
 const adjudication=adjudicationFile?read(path.resolve(adjudicationFile)):null;
 const plan=prepareVocabularyCloseout({manifest:manifest.state,summary:summary.state,states,canonicalDrafts,progress,adjudication:adjudication?.state,publishedWords:bank.state.words,chunkSize});
 plan.evidence={manifest:{path:manifest.sourcePath,sha256:manifest.sourceSha256},summary:{path:summary.sourcePath,sha256:summary.sourceSha256},publishedBank:{path:bank.sourcePath,sha256:bank.sourceSha256}};
 if(adjudication)plan.evidence.adjudication={path:adjudication.sourcePath,sha256:adjudication.sourceSha256};
 if(outDir){outDir=path.resolve(outDir);const relative=path.relative(path.join(root,'.local'),outDir);if(!relative||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative))throw new Error('收口计划只写入项目.local新目录');fs.mkdirSync(outDir,{recursive:true});for(const [name,queue] of Object.entries(plan.queues))fs.writeFileSync(path.join(outDir,name+'.json'),JSON.stringify(queue,null,2)+'\n');fs.writeFileSync(path.join(outDir,'closeout.json'),JSON.stringify(plan,null,2)+'\n');}
 return plan;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const options={};for(let i=2;i<process.argv.length;i+=2){const flag=process.argv[i],value=process.argv[i+1];if(!value||!['--job-dir','--out-dir','--root','--adjudication-file'].includes(flag))throw new Error('参数无效');options[{'--job-dir':'jobDir','--out-dir':'outDir','--root':'root','--adjudication-file':'adjudicationFile'}[flag]]=value;}
 console.log(JSON.stringify(main(options).counts));
}
