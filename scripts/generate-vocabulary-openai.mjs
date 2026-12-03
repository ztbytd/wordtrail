// Bounded small-batch vocabulary production. No automatic retries or publication.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {withUsdBudget,assertUsdBudgetContinuation,canonicalUsdLedger,resolveUsdRequestBytesLimit} from './openai-vocabulary-budget.mjs';
import {buildCandidateBank,compactGenerationMessages,normalizeBatch,checkReadyDraft,prepareCompactReview,parseCompactReview,compactGenerationSchema,compactReviewSchema} from './vocabulary-batch-protocol.mjs';
import {draftItem,readDraftFiles} from './draft-content.mjs';
import {catalog,readEntries,readBasicWords} from './validate-content.mjs';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
export const OPENAI_VOCABULARY_PRICING=Object.freeze({model:'gpt-6.1-sol',inputUsdPerMillion:2.5,outputUsdPerMillion:10,allowedReportedModels:['gpt-6.1-sol'],source:'https://developers.openai.com/api/docs/models/gpt-6.1-sol',verifiedAt:'2026-12-03',inputIncludesCacheWriteUpperBound:true});
export const OPENAI_VOCABULARY_TRANSPORT_PROFILES=Object.freeze({
 'openai-official':'https://api.openai.com/v1/chat/completions',
 'xigong-us':'https://us.xigong.cloud/v1/chat/completions'
});
const GENERATE_TOKENS=5000,REVIEW_TOKENS=3000,REASONING='medium';
const DEFAULT_PROTOCOL=Object.freeze({buildCandidateBank,compactGenerationMessages,normalizeBatch,checkReadyDraft,prepareCompactReview,parseCompactReview,compactGenerationSchema,compactReviewSchema});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const byteHash=value=>createHash('sha256').update(value).digest('hex');
// Transport is a separate binding. Never add it to the historical content
// fingerprint or USD ledger terms: those remain the original reference prices.
export function resolveOpenaiTransport(options={}){
 const profile=options.transportProfile===undefined?'openai-official':options.transportProfile,endpoint=OPENAI_VOCABULARY_TRANSPORT_PROFILES[profile];
 if(typeof profile!=='string'||!Object.hasOwn(OPENAI_VOCABULARY_TRANSPORT_PROFILES,profile)||options.endpoint!==undefined&&options.endpoint!==endpoint)throw sessionError('传输profile或endpoint不在明确白名单');
 const url=new URL(endpoint);if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash)throw sessionError('传输endpoint必须为固定HTTPS地址');
 if(profile!=='openai-official'&&options.unlimited!==true)throw sessionError('非官方profile仅允许unlimited；官网参考估算不能作为网关金额上限');
 return Object.freeze({profile,endpoint,model:OPENAI_VOCABULARY_PRICING.model,referencePricing:{inputUsdPerMillion:OPENAI_VOCABULARY_PRICING.inputUsdPerMillion,outputUsdPerMillion:OPENAI_VOCABULARY_PRICING.outputUsdPerMillion,source:OPENAI_VOCABULARY_PRICING.source},estimateBasis:profile==='openai-official'?'official-price-conservative-estimate-not-actual-bill':'official-price-reference-estimate-not-gateway-bill',providerActualBill:false,providerActualPriceKnown:false,referenceIsProviderUpperBound:profile==='openai-official'});
}
const REPAIR_IDENTITY_DEFAULTS=Object.freeze({kind:'word',caseSensitive:false,variants:[]});
// Legacy JSON may omit optional identity fields. Compare their legal defaults,
// but retain the original field presence in the repaired draft and its hash.
export function preserveRepairIdentity(entry,original){
 for(const field of Object.keys(REPAIR_IDENTITY_DEFAULTS)){
  if(original?.[field]===undefined)delete entry[field];else entry[field]=structuredClone(original[field]);
 }
 entry.version=original?.version;return entry;
}
export function repairIdentityInput(raw){
 for(const [field,fallback] of Object.entries(REPAIR_IDENTITY_DEFAULTS)){
  const original=raw.existingEntry?.[field];
  if(raw[field]!==undefined&&hash(raw[field])!==hash(original===undefined?fallback:original))throw new Error('返修身份字段与原草稿不一致：'+field);
 }
 return preserveRepairIdentity({...raw.existingEntry,...raw},raw.existingEntry);
}
const protocolHash=()=>hash(['compact-batch-v1',fs.readFileSync(new URL('./vocabulary-batch-protocol.mjs',import.meta.url),'utf8')]);
const positive=(value,name,max)=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<1||n>max)throw new Error(name+' 必须为1至'+max+'的整数');return n;};
const runConcurrency=options=>positive(options.concurrency??5,'concurrency',options.full===true&&options.unlimited===true?10:5);
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
function write(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+randomBytes(6).toString('hex')+'.tmp';try{fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,file);}finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}}
function localPath(file,root=ROOT){const base=path.resolve(root,'.local'),absolute=path.resolve(file),relative=path.relative(base,absolute);if(!relative||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative))throw new Error('运行目录必须位于项目 .local 内');let current=base;if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('运行目录不能使用链接');for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('运行目录不能使用链接');}return absolute;}
const safeError=error=>{const text=String(error?.message||error);const status=/OpenAI HTTP (\d{3})/.exec(text);return status?'OpenAI HTTP '+status[1]:text.replace(/sk-[A-Za-z0-9_-]+/g,'[redacted]').replace(/Bearer\s+\S+/gi,'Bearer [redacted]').slice(0,400);};
const sharedSessions=new WeakMap();
const sessionError=message=>Object.assign(new Error(message),{fatal:true,code:'OPENAI_SESSION_STOPPED'});
function transportSegment(transport,guard,now=Date.now){
 const snapshot=guard.snapshot();return {id:randomBytes(12).toString('hex'),startedAt:now(),transport:structuredClone(transport),referenceEstimateStartUsd:snapshot.estimatedUpperBoundUsd,referenceUsageStart:structuredClone(snapshot.usage),startsAfterCrashReservationRecovery:true,providerActualCost:null,providerBillingScope:'separate-account-observations-not-a-job-invoice'};
}
function archiveForTransport({state,existed,stateFile,originalBytes,transport,options,root}){
 const previous=state.transportBinding;
 if(Object.hasOwn(state,'transportBinding')&&(!previous||typeof previous!=='object'||Array.isArray(previous)))throw sessionError('保存的transport binding无效');
 if(previous){const known=resolveOpenaiTransport({transportProfile:previous.profile,endpoint:previous.endpoint,unlimited:true});if(hash(known)!==hash(previous))throw sessionError('保存的transport binding无效');}
 for(const field of ['transportHistory','transportSegments'])if(state[field]!==undefined&&!Array.isArray(state[field]))throw sessionError('保存的transport记录无效');
 const priorProfile=previous?.profile??'openai-official';if(!existed||priorProfile===transport.profile)return null;
 if(!Object.hasOwn(options,'transportProfile'))throw sessionError('切换保存的transport必须显式指定profile和原state归档');
 const proof=options.transportArchiveProof;
 if(!proof||Object.keys(proof).some(key=>!['file','sha256'].includes(key))||typeof proof.file!=='string'||!/^[a-f0-9]{64}$/.test(proof.sha256??''))throw sessionError('切换transport需要transportArchiveProof {file,sha256}');
 const file=localPath(path.isAbsolute(proof.file)?proof.file:path.resolve(root,proof.file),root);
 if(!fs.existsSync(file)||!fs.statSync(file).isFile()||fs.realpathSync(file)===fs.realpathSync(stateFile))throw sessionError('transport归档必须为.local中独立的原state文件');
 const bytes=fs.readFileSync(file),currentSHA=byteHash(originalBytes);
 if(byteHash(bytes)!==proof.sha256||proof.sha256!==currentSHA)throw sessionError('transport归档SHA与当前旧state原始字节不一致');
 return {fromProfile:priorProfile,toProfile:transport.profile,archive:{file,sha256:proof.sha256},sourceStateFile:stateFile,sourceStateSha256:currentSHA};
}
function sessionBudgetOptions(options,root){
 resolveUsdRequestBytesLimit(options);
 for(const key of ['model','inputUsdPerMillion','outputUsdPerMillion','allowedReportedModels'])if(options[key]!==undefined&&hash(options[key])!==hash(OPENAI_VOCABULARY_PRICING[key]))throw sessionError('共享session模型或价格不匹配');
 if(options.unlimited!==undefined&&typeof options.unlimited!=='boolean')throw sessionError('共享session unlimited必须为boolean');
 return {...OPENAI_VOCABULARY_PRICING,ledgerFile:localPath(options.ledgerFile||path.join(root,'.local/vocabulary-openai/cost-usd.json'),root),...options.unlimited?{unlimited:true}:{maxUsd:options.maxUsd??.10},...options.unlimited&&options.maxUsd!==undefined&&{maxUsd:options.maxUsd},...options.requestBytesLimit!==undefined&&{full:options.full,requestBytesLimit:options.requestBytesLimit},reconcileApprovedCap:options.reconcileApprovedCap===true};
}
// One real USD scope and bounded FIFO batch lifecycles, including generation and
// review. Chunk states and their fingerprints remain independent.
export async function withOpenaiVocabularySession(options={},work){
 if(typeof work!=='function')throw new Error('共享session需要callback');
 const transport=resolveOpenaiTransport(options);if(options.pauseRequested!==undefined&&typeof options.pauseRequested!=='function')throw sessionError('pauseRequested必须为同步boolean callback');
 const maxConcurrentBatches=runConcurrency(options),root=fs.realpathSync(options.root??ROOT),budgetOptions=sessionBudgetOptions(options,root),full=options.full===true;
 if(!fs.existsSync(budgetOptions.ledgerFile))throw sessionError('共享session仅续用已有USD账本，拒绝创建或重置缺失账本');
 const maxRequests=positive(options.maxRequests??8,'maxRequests',full?50000:100),maxTokens=positive(options.maxTokens??40000,'maxTokens',full?200000000:1000000);
 return withUsdBudget({...budgetOptions,requireExistingLedger:true,requireExactCap:true},async guard=>{
  const shared={root,guard,transport,transportSegment:transportSegment(transport,guard,options.now),pauseRequested:options.pauseRequested,acceptingRuns:true,open:true,stopped:null,active:0,queue:[],runs:new Set(),reservedTokens:0,admission:Promise.resolve()};
  const check=()=>{if(!shared.open)throw sessionError('共享session已关闭');if(shared.stopped)throw shared.stopped;assertUsdBudgetContinuation(guard,budgetOptions);};
  const pump=()=>{let failure;try{check();}catch(error){failure=error;}if(failure){for(const waiter of shared.queue.splice(0))waiter.reject(failure);return;}while(shared.active<maxConcurrentBatches&&shared.queue.length){const waiter=shared.queue.shift();shared.active++;let released=false;waiter.resolve(()=>{if(released)return;released=true;shared.active--;pump();});}};
  shared.stop=error=>{shared.stopped??=sessionError(safeError(error));pump();};
  shared.acquire=()=>new Promise((resolve,reject)=>{shared.queue.push({resolve,reject});pump();});
  shared.assertRun=runOptions=>{
   if(!shared.acceptingRuns)throw sessionError('共享session已关闭，不再接受新run');check();
   if(runConcurrency(runOptions)>maxConcurrentBatches)throw sessionError('child concurrency 超过共享session批次并发上限');
   if(hash(resolveOpenaiTransport(runOptions))!==hash(transport))throw sessionError('共享session transport profile不匹配');
   const runRoot=fs.realpathSync(runOptions.root??ROOT);if(runRoot!==root)throw sessionError('共享session root不匹配');
   assertUsdBudgetContinuation(guard,sessionBudgetOptions(runOptions,runRoot));
   const runFull=runOptions.full===true,requests=positive(runOptions.maxRequests??8,'maxRequests',runFull?50000:100),tokens=positive(runOptions.maxTokens??40000,'maxTokens',runFull?200000000:1000000);
   if(requests!==maxRequests||tokens!==maxTokens)throw sessionError('共享session请求或Token限额不匹配');
  };
  const capability=Object.freeze({snapshot:()=>({...guard.snapshot(),transportBinding:structuredClone(transport),transportSegment:structuredClone(shared.transportSegment),acceptingRuns:shared.acceptingRuns,maxConcurrentBatches,activeBatches:shared.active,queuedBatches:shared.queue.length,activeRuns:shared.runs.size,stopped:guard.snapshot().stopped??shared.stopped?.code??null,stopReason:shared.stopped?.message??null})});
  sharedSessions.set(capability,shared);
  try{return await work(capability);}catch(error){shared.stop(error);throw error;}
  finally{shared.acceptingRuns=false;await Promise.allSettled([...shared.runs]);shared.open=false;pump();}
 });
}

export async function runOpenaiVocabulary(input,options={}){
 const shared=options.sharedSession===undefined?null:sharedSessions.get(options.sharedSession);
 if(options.sharedSession!==undefined&&!shared)throw sessionError('共享session capability无效');
 if(!shared)return runOpenaiVocabularyRun(input,options);
 shared.assertRun(options);const job=runOpenaiVocabularyRun(input,options,shared);shared.runs.add(job);job.then(()=>shared.runs.delete(job),()=>shared.runs.delete(job));return job;
}
async function runOpenaiVocabularyRun(input,options={},shared=null){
 resolveUsdRequestBytesLimit(options);
 const transport=resolveOpenaiTransport(options),pauseCallbacks=[...new Set([shared?.pauseRequested,options.pauseRequested].filter(value=>value!==undefined))];
 if(pauseCallbacks.some(callback=>typeof callback!=='function'))throw sessionError('pauseRequested必须为同步boolean callback');
 const {root=ROOT,publishedWords={},books=[],basicWords=null,reservedIds=[],fetch=globalThis.fetch,key,now=Date.now,log=()=>{}}=options;
 const {buildCandidateBank,compactGenerationMessages,normalizeBatch,checkReadyDraft,prepareCompactReview,parseCompactReview,compactGenerationSchema,compactReviewSchema}=options.protocolAdapter??DEFAULT_PROTOCOL;
 const pipelineHash=options.protocolAdapter?.hash??protocolHash();
 const full=options.full===true;
 const mode=options.mode||'generate',limit=positive(options.limit??20,'limit',full?20000:100),batchSize=positive(options.batchSize??5,'batchSize',5),concurrency=runConcurrency(options),maxRequests=positive(options.maxRequests??8,'maxRequests',full?50000:100),maxTokens=positive(options.maxTokens??40000,'maxTokens',full?200000000:1000000);
 if(!['generate','repair','review'].includes(mode))throw new Error('mode 只支持 generate、repair 或 review');
 if(!Array.isArray(input)||!input.length)throw new Error('输入必须为非空词条数组');
 const runDir=localPath(options.runDir||path.join(root,'.local/vocabulary-openai/pilot'),root),ledgerFile=localPath(options.ledgerFile||path.join(root,'.local/vocabulary-openai/cost-usd.json'),root);
 const stateFile=path.join(runDir,'state.json');if(['state.json','accepted.json','rejected.json'].some(name=>path.relative(canonicalUsdLedger(ledgerFile),canonicalUsdLedger(path.join(runDir,name)))===''))throw new Error('状态、导出和费用账本必须使用不同文件');
 const ids=new Set(),reserved=new Set(reservedIds);
 const items=input.map(raw=>{
  const base=mode==='review'?raw:draftItem(mode==='repair'?repairIdentityInput(raw):raw);
  const item=mode==='review'?raw:{...base,id:base.id??base.word,...raw.pos&&{pos:raw.pos},...raw.meaning&&{meaning:raw.meaning},...raw.reference&&{reference:raw.reference},...raw.candidateIds&&{candidateIds:raw.candidateIds},...raw.candidateFamily&&{candidateFamily:raw.candidateFamily},...raw.existingEntry&&{existingEntry:raw.existingEntry},...raw.repairIssues&&{repairIssues:raw.repairIssues}};
  const id=item.id??item.word;if(!id||ids.has(id))throw new Error('输入ID重复或缺失');ids.add(id);
  if(mode==='generate'&&(reserved.has(id)||Object.hasOwn(publishedWords,id)))throw new Error('不能重新生成已有词条：'+id);
  if(mode==='review'&&(item.status!=='draft'||validateEntries([item]).length))throw new Error('只读复核必须提供合法draft词条');
  if(mode==='repair'&&(!item.existingEntry||item.existingEntry.id!==id||item.existingEntry.word!==item.word||item.existingEntry.status!=='draft'||item.existingEntry.senses?.length!==1||validateEntries([item.existingEntry]).length||Object.hasOwn(publishedWords,id)))throw new Error('返修只接受身份一致的未发布单义草稿');
  return item;
 });
 const selected=items.slice(0,limit),fingerprint=hash({mode,batchSize,items:selected,protocol:pipelineHash,publishedWords,pricing:OPENAI_VOCABULARY_PRICING,reasoning:REASONING,generateTokens:GENERATE_TOKENS,reviewTokens:REVIEW_TOKENS});
 fs.mkdirSync(runDir,{recursive:true});const lock=stateFile+'.lock';let handle;
 try{
  handle=fs.openSync(lock,'wx');fs.writeFileSync(handle,JSON.stringify({pid:process.pid,at:now()}));
  const existed=fs.existsSync(stateFile);if(existed&&!options.resume)throw new Error('运行状态已存在，需使用 --resume');
  const originalBytes=existed?fs.readFileSync(stateFile):null;
  const state=existed?JSON.parse(originalBytes.toString('utf8')):{schema:1,kind:'compact-openai-vocabulary',mode,model:OPENAI_VOCABULARY_PRICING.model,fingerprint,protocolHash:pipelineHash,...options.protocolAdapter&&{candidateBankKind:options.protocolAdapter.kind??'custom',requiresClosure:options.protocolAdapter.requiresClosure===true},createdAt:now(),records:{},accepted:[],rejected:[],requestsDispatched:0,humanReviewed:false,publicationApproved:false};
  if(state.kind!=='compact-openai-vocabulary'||state.fingerprint!==fingerprint||state.mode!==mode||state.model!==OPENAI_VOCABULARY_PRICING.model)throw new Error('输入、批次大小、模型、词库或协议已改变，不能复用该状态');
  const transportMigration=archiveForTransport({state,existed,stateFile,originalBytes,transport,options,root});
  const budgetOptions={...OPENAI_VOCABULARY_PRICING,ledgerFile,...options.unlimited?{unlimited:true}:{maxUsd:options.maxUsd??.10},...options.requestBytesLimit!==undefined&&{full,requestBytesLimit:options.requestBytesLimit},boundState:existed?state:undefined,reconcileApprovedCap:options.reconcileApprovedCap===true};
  const useBudget=shared?async(config,work)=>{assertUsdBudgetContinuation(shared.guard,config);return work(shared.guard);}:withUsdBudget;
  return await useBudget(budgetOptions,async guard=>{
   const segment=shared?.transportSegment??transportSegment(transport,guard,now);
   const save=()=>{state.updatedAt=now();state.costBudget=guard.snapshot().budgetBinding;state.costEstimate=guard.snapshot();if(state.transportBinding?.profile==='xigong-us')state.costEstimate={...state.costEstimate,estimateBasis:'official-price-reference-estimate-not-gateway-bill',providerActualBill:false,referenceIsProviderUpperBound:false};write(stateFile,state);};
   const checkPause=()=>{for(const callback of pauseCallbacks){let paused;try{paused=callback();}catch{paused=true;}if(typeof paused!=='boolean'||paused){const error=sessionError('运行已暂停：用户暂停标记或暂停检查不可用');shared?.stop(error);throw error;}}};
   let stopped=null;const requests=shared??{reservedTokens:0,admission:Promise.resolve()};
   state.concurrency=concurrency;
   async function request(messages,phase,record,schema){
    const body={model:OPENAI_VOCABULARY_PRICING.model,messages,reasoning_effort:REASONING,max_completion_tokens:phase==='generate'?GENERATE_TOKENS:REVIEW_TOKENS,service_tier:'default',response_format:{type:'json_schema',json_schema:{name:phase==='generate'?'vocabulary_batch':'vocabulary_review',strict:true,schema}}};
    const encoded=JSON.stringify(body),reservation=guard.estimateRequest(encoded),tokenReservation=reservation.inputUpperBound+reservation.outputUpperBound;
    let release,pending,admitted=false;const previous=requests.admission;requests.admission=new Promise(resolve=>{release=resolve;});
    await previous;
    try{
     checkPause();
     if(stopped)throw new Error('运行已暂停：'+stopped);
     if(shared?.stopped)throw shared.stopped;
     await guard.waitForCapacity(encoded);
     checkPause();
     if(stopped)throw new Error('运行已暂停：'+stopped);
     if(shared?.stopped)throw shared.stopped;
     const usage=guard.snapshot().usage;
     if(Math.max(state.requestsDispatched,usage?.requests||0)>=maxRequests)throw new Error('累计请求次数上限已达到');
     if(Number(usage?.promptTokens||0)+Number(usage?.completionTokens||0)+Number(usage?.unknownTokens||0)+requests.reservedTokens+tokenReservation>maxTokens)throw new Error('Token上限不足以预留本次请求');
     state.requestsDispatched++;requests.reservedTokens+=tokenReservation;admitted=true;record.phase=phase;save();
     const guardedTransport=guard.wrapFetch((url,init)=>{
      // Only a new dispatch receives provenance. Cached generation/review
      // responses retain their original (possibly legacy) origin.
      if(!state.transportBinding||hash(state.transportBinding)!==hash(transport)){
       state.transportBinding=structuredClone(transport);
       if(transportMigration)state.transportHistory=[...(state.transportHistory??[]),{...transportMigration,at:now()}];
      }
      if(!state.transportSegments?.some(item=>item.id===segment.id))state.transportSegments=[...(state.transportSegments??[]),structuredClone(segment)];
      record.phaseTransports={...(record.phaseTransports??{}),[phase]:{...structuredClone(transport),segmentId:segment.id,dispatchedAt:now()}};save();
      return fetch(url,init);
     },{onRequest:event=>{save();log({...event,phase,batchIds:record.ids,transportBinding:structuredClone(transport),transportSegmentId:segment.id,estimateBasis:transport.estimateBasis,providerActualBill:false});}});
     // wrapFetch reserves synchronously before its first await. Release only
     // the admission gate here; the HTTP request can run alongside four peers.
     pending=guardedTransport(transport.endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+key},body:encoded,redirect:'error',signal:AbortSignal.timeout(options.timeoutMs??90000)});
    }catch(error){if(admitted){requests.reservedTokens-=tokenReservation;admitted=false;}throw error;}finally{release();}
    try{
     const response=await pending;if(!response.ok)throw new Error('OpenAI HTTP '+response.status);
     const data=await response.json(),choice=data.choices?.[0];
     record[phase+'RawResponse']={model:data.model,usage:data.usage,finishReason:choice?.finish_reason,content:choice?.message?.content,refusal:choice?.message?.refusal};state.consecutiveTransportFailures=0;save();
     if(choice?.finish_reason!=='stop'||choice.message?.refusal||typeof choice?.message?.content!=='string')throw new Error('模型响应未完整结束或拒绝生成');
     const value=JSON.parse(choice.message.content);record[phase+'Response']=value;save();return value;
    }finally{if(admitted)requests.reservedTokens-=tokenReservation;}
   }
   save();let cursor=0;
   const worker=async()=>{while(!stopped&&cursor<selected.length){
    let releaseBatch;
    try{
    // Claim before yielding: queued workers already own their batch, so a fast
    // worker never waits for an extra slot after this chunk is exhausted.
    const offset=cursor;cursor+=batchSize;
    const batch=selected.slice(offset,offset+batchSize),batchId=String(offset/batchSize+1),prior=state.records[batchId];
    if(prior&&hash(prior.ids)!==hash(batch.map(item=>item.id??item.word))){stopped='断点批次词条身份不一致';break;}
    if(prior?.status==='complete')continue;
    if(prior?.status==='failed'){if(full)continue;stopped=prior.error;break;}
    if(shared)releaseBatch=await shared.acquire();
    if(stopped)break;
    const record=prior||{ids:batch.map(item=>item.id??item.word),status:'pending'};state.records[batchId]=record;
    try{
     if(prior&&!prior.generateResponse&&prior.phase==='generate')throw new Error('上次生成中断，未自动重发付费请求');
     const bank=mode!=='review'?buildCandidateBank(batch,{publishedWords,seed:hash(record.ids)}):null;
     let entries;
     if(mode==='review')entries=batch;
     else{
      const messages=compactGenerationMessages(batch,{publishedWords,candidateBank:bank});
      if(mode==='repair'){
       const payload=JSON.parse(messages[1].content);
       payload.repairs=batch.map(item=>({id:item.id,existing:{phonetic:item.existingEntry.phonetic,forms:item.existingEntry.forms||[],sense:item.existingEntry.senses[0]},issues:item.repairIssues||[]}));
       messages[0].content+='\nRepair the supplied draft content. Retain correct text where possible; replace invalid distractors with supplied bank IDs and fix every stated issue. Return the same compact entry format.';
       messages[1].content=JSON.stringify(payload);record.originalHashes=batch.map(item=>({entryId:item.id,entryHash:entryHash(item.existingEntry)}));
      }
      const raw=record.generateResponse||await request(messages,'generate',record,compactGenerationSchema(batch,{publishedWords,candidateBank:bank}));
      entries=normalizeBatch(raw,batch,{publishedWords,candidateBank:bank});
      if(mode==='repair')for(const entry of entries)preserveRepairIdentity(entry,batch.find(item=>item.id===entry.id).existingEntry);
     }
     record.normalizedEntries=entries;record.localChecks=entries.map(entry=>({entryId:entry.id,entryHash:entryHash(entry),...checkReadyDraft(entry,{publishedWords,batchEntries:full?entries:[...state.accepted.map(row=>row.entry),...entries],candidateBank:bank,books,basicWords})}));save();
     const valid=entries.filter(entry=>!record.localChecks.find(check=>check.entryId===entry.id)?.errors.length);
     let verdict={ok:false,issues:[],judgements:[],humanReviewed:false};
     if(valid.length){
      // Keep the exact opaque manifest and response for crash-safe review reuse.
      record.preparedReview??=prepareCompactReview(valid,{publishedWords,seed:hash(record.ids)});save();
      if(prior?.phase==='review'&&!record.reviewResponse)throw new Error('上次复核中断，未自动重发付费请求');
      const raw=record.reviewResponse||await request(record.preparedReview.messages,'review',record,compactReviewSchema());
      verdict=parseCompactReview(raw,record.preparedReview.manifest);
     }
     record.verdict=verdict;record.status='complete';
     for(const entry of entries){
      const local=checkReadyDraft(entry,{publishedWords,batchEntries:full?entries:[...state.accepted.map(row=>row.entry),...entries],candidateBank:bank,books,basicWords}),issues=verdict.issues.filter(issue=>issue.entryId===entry.id);
      if(full){const seen=new Map([...Object.values(publishedWords).flatMap(w=>w.contexts||[]),...state.accepted.flatMap(row=>row.entry.senses.flatMap(s=>s.contexts))].map(ctx=>[String(ctx.cloze).toLowerCase().replace(/[^a-z_' ]/g,' ').replace(/\s+/g,' ').trim(),true]));for(const sense of entry.senses)for(const ctx of sense.contexts)if(seen.has(ctx.cloze.toLowerCase().replace(/[^a-z_' ]/g,' ').replace(/\s+/g,' ').trim()))local.errors.push('与已保存的语境重复');}
      if(state.accepted.some(row=>row.entry.id===entry.id)||state.rejected.some(row=>row.entry.id===entry.id))throw new Error('结果ID已经保存，拒绝重复追加：'+entry.id);
      const accepted=valid.includes(entry)&&!local.errors.length&&!issues.length&&verdict.judgements?.some(row=>row.entryId===entry.id);
      if(accepted)state.accepted.push({entry,entryHash:entryHash(entry),sourceRefs:batch.find(item=>(item.id??item.word)===entry.id)?.sourceRefs||[],humanReviewed:false});
      else state.rejected.push({entry,entryHash:entryHash(entry),errors:local.errors,issues:issues.length?issues:valid.includes(entry)?['复核没有该词条的完整有效结论']:[],humanReviewed:false});
     }
     save();write(path.join(runDir,'accepted.json'),state.accepted.map(item=>item.entry));write(path.join(runDir,'rejected.json'),state.rejected);
     log({event:'compact_batch_complete',mode,entries:entries.length,accepted:state.accepted.length,rejected:state.rejected.length,cost:guard.snapshot()});
     // Poor yield is a reason to repair the protocol offline, not buy more retries.
     if(!full&&state.accepted.length+state.rejected.length>=10&&state.accepted.length/(state.accepted.length+state.rejected.length)<.5){stopped='前十词通过率不足50%，已停止新增调用';break;}
    }catch(error){record.status=error.code==='USD_BUDGET_EXHAUSTED'||/请求次数上限|Token上限|运行已暂停/.test(error.message)?'paused':'failed';record.error=safeError(error);if(error.code==='OPENAI_TRANSPORT_ERROR')state.consecutiveTransportFailures=(state.consecutiveTransportFailures||0)+1;if(!full||error.fatal||error.budget||(state.consecutiveTransportFailures||0)>=3||/OpenAI HTTP|OpenAI request|运行已暂停|上限/.test(error.message)){stopped??=record.error;if(shared&&(error.fatal||error.budget||(state.consecutiveTransportFailures||0)>=3||/上限|OpenAI HTTP/.test(error.message)))shared.stop(error);save();break;}save();log({event:'compact_batch_needs_repair',ids:record.ids,error:record.error});}
    }catch(error){if(!shared)throw error;stopped??=safeError(error);shared.stop(error);save();break;}finally{releaseBatch?.();}
   }};
   const workers=await Promise.allSettled(Array.from({length:Math.min(concurrency,Math.ceil(selected.length/batchSize))},worker));
   const failed=workers.find(result=>result.status==='rejected');if(failed)throw failed.reason;
   write(path.join(runDir,'accepted.json'),state.accepted.map(item=>item.entry));write(path.join(runDir,'rejected.json'),state.rejected);
   state.lastRun={at:now(),stopped,accepted:state.accepted.length,rejected:state.rejected.length,pending:selected.filter(item=>!state.accepted.some(row=>row.entry.id===(item.id??item.word))&&!state.rejected.some(row=>row.entry.id===(item.id??item.word))).length};save();return state;
  });
 }catch(error){if(error.code==='EEXIST')throw new Error('运行状态锁已存在，需先人工核对进程');throw error;}
 finally{if(handle!==undefined){fs.closeSync(handle);fs.unlinkSync(lock);}}
}

export function parseOpenaiArgs(argv){
 const args={limit:20,batchSize:5,concurrency:5,maxRequests:8,maxTokens:40000,maxUsd:.10,mode:'generate',resume:false,full:false,unlimited:false,reconcileApprovedCap:false},explicit=new Set();
 const names={'--input':'input','--run-dir':'runDir','--ledger':'ledgerFile','--limit':'limit','--batch-size':'batchSize','--concurrency':'concurrency','--max-requests':'maxRequests','--max-tokens':'maxTokens','--max-usd':'maxUsd','--request-bytes-limit':'requestBytesLimit','--mode':'mode'};
 const flags={'--resume':'resume','--full':'full','--no-cost-cap':'unlimited','--reconcile-approved-cap':'reconcileApprovedCap'};
 for(let i=0;i<argv.length;i++){
  const name=argv[i];if(flags[name])args[flags[name]]=true;
  else if(names[name]&&argv[i+1]&&!argv[i+1].startsWith('--')){args[names[name]]=argv[++i];explicit.add(names[name]);}
  else throw new Error('未知或缺值参数：'+name);
 }
 if(!args.input)throw new Error('需要 --input；默认处理20词小样本，完整输入需显式 --full');
 if(args.unlimited){if(explicit.has('maxUsd'))throw new Error('--no-cost-cap 不能与 --max-usd 同时使用');delete args.maxUsd;}
 if(args.full)for(const [name,value] of Object.entries({limit:20000,maxRequests:50000,maxTokens:200000000}))if(!explicit.has(name))args[name]=value;
 for(const [name,max] of Object.entries({limit:args.full?20000:100,batchSize:5,maxRequests:args.full?50000:100,maxTokens:args.full?200000000:1000000}))args[name]=positive(args[name],name,max);
 args.concurrency=runConcurrency(args);
 if(args.requestBytesLimit!==undefined)args.requestBytesLimit=positive(args.requestBytesLimit,'requestBytesLimit',128000);
 resolveUsdRequestBytesLimit(args);
 return args;
}
export async function main(argv=process.argv.slice(2),env=process.env){
 const args=parseOpenaiArgs(argv);if(env.WORDTRAIL_AI_PROVIDER!=='openai'||!env.WORDTRAIL_AI_KEY)throw new Error('需要OpenAI专用本机配置');
 if(env.WORDTRAIL_AI_MODEL&&env.WORDTRAIL_AI_MODEL!==OPENAI_VOCABULARY_PRICING.model)throw new Error('未校定的模型，拒绝自动切换费用');
 if(env.WORDTRAIL_AI_URL&&env.WORDTRAIL_AI_URL!==ENDPOINT)throw new Error('只允许OpenAI官方API端点');
 const input=read(args.input),items=Array.isArray(input)?input:input.items;
 const c=catalog(),reservedIds=[...readEntries(),...readDraftFiles(path.join(ROOT,'content/drafts')).flat()].map(entry=>entry.id);
 const state=await runOpenaiVocabulary(items,{...args,key:env.WORDTRAIL_AI_KEY,publishedWords:c.words,books:c.books,basicWords:readBasicWords(),reservedIds,log:event=>console.log(JSON.stringify(event))});
 console.log(JSON.stringify({event:'compact_run_complete',...state.lastRun,cost:state.costEstimate,humanReviewed:false}));return state.lastRun.stopped?1:0;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(safeError(error));process.exitCode=1;});
