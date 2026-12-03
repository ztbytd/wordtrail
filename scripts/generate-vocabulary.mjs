// Build an auditable queue, then generate draft-only batches. No course or
// publication state is changed. The default CLI is bounded; --queue-only uses
// no model calls. Secrets stay in the environment, never in saved state/logs.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {normalize,entriesToWords,validateEntries} from '../shared/core.mjs';
import {normalizeHeadword,stableEntryId} from './import-dictionary.mjs';
import {draftItem,draftEntries,createRequest,createReview,checkDraft,readDraftFiles,readTemperature,readTimeout,DEFAULT_URL} from './draft-content.mjs';
import {catalog,readEntries,readBasicWords} from './validate-content.mjs';
import {withCostLedger,costCapMicros,validateCostBinding} from './vocabulary-cost.mjs';
export {withCostLedger,FLASH_COST_PRICING,costCapMicros,validateCostBinding} from './vocabulary-cost.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const itemId=item=>item.id??stableEntryId(item.word);
const unique=values=>[...new Set(values)];
const refKey=ref=>JSON.stringify([ref.scopeId,ref.entryId]);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive=(value,name,max=Number.MAX_SAFE_INTEGER)=>{const n=Number(value);if(!Number.isSafeInteger(n)||n<1||n>max)throw new Error(name+' 必须为1至'+max+'的整数');return n;};
function atomicJSON(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,file);}
function safeMessage(error,key){return String(error?.message||error).replaceAll(key||'\u0000','[redacted]').replace(/Bearer\s+\S+/gi,'Bearer [redacted]').slice(0,500);}

export function buildGenerationQueue({scopes=[],reference={entries:[]},existing=[],drafts=[]}={}){
 const taken=new Set([...existing,...drafts].map(entry=>entry.id)),byRef=new Map(),byWord=new Map(),groups=new Map(),needsSenseReview=[],excluded=[];
 for(const entry of reference.entries||[]){
  const key=normalizeHeadword(entry.word);if(!byWord.has(key))byWord.set(key,[]);byWord.get(key).push(entry);
  for(const ref of entry.scopeRefs||[]){if(ref.relationship==='related-candidate')continue;const key=refKey(ref);if(!byRef.has(key))byRef.set(key,[]);byRef.get(key).push(entry);}
 }
 for(const scope of scopes){
  for(const entry of scope.entries||[]){
   const key=normalizeHeadword(entry.headword??entry.word);if(!key)throw new Error('范围条目缺少词目：'+entry.id);
   const ref={scopeId:scope.id,sourceId:scope.sourceId,entryId:entry.id,bookId:scope.bookId,raw:entry.raw??entry.headword,homograph:entry.homograph??null,page:entry.page,pdfPage:entry.pdfPage,grade:entry.grade,...entry.editorialCorrection&&{editorialCorrection:entry.editorialCorrection}};
   if(!groups.has(key))groups.set(key,[]);groups.get(key).push({scope,entry,ref});
  }
 }
 const items=[];
 for(const [key,rows] of groups){
  const sourceRefs=[...new Map(rows.map(row=>[refKey(row.ref),row.ref])).values()],sourceNumbers=new Map();
  for(const ref of sourceRefs){const source=ref.sourceId||ref.scopeId;if(!sourceNumbers.has(source))sourceNumbers.set(source,new Set());sourceNumbers.get(source).add(ref.entryId);}
  const candidates=[...new Map(rows.flatMap(row=>byRef.get(refKey(row.ref))||[]).map(entry=>[entry.id,entry])).values()];
  const references=candidates.length?candidates:byWord.get(key)||[],spelling=rows[0].entry.headword??rows[0].entry.word;
  const editorialHint=spelling==='I'?'第一人称单数主格代词“我”，不是缩写，不采用电流、中断等专业释义':/^(?:A\.?D\.?)$/.test(spelling)?'纪年缩写AD/Anno Domini，表示“公元”，不是小写ad“广告”':null;
  const risks=[...rows.some(row=>row.entry.homograph!=null)?['homograph']:[],...rows.some(row=>row.entry.variants?.length)?['variant-relation-unreviewed']:[],...rows.some(row=>row.entry.editorialCorrection?.status==='needs-review')?['editorial-correction']:[],...[...sourceNumbers.values()].some(ids=>ids.size>1)?['multiple-source-numbers']:[],...references.length>1?['multiple-reference-matches']:[],...references.some(ref=>ref.word!==spelling&&(/[A-Z]/.test(spelling)||/[A-Z]/.test(ref.word)))?['case-sensitive-reference-mismatch']:[],...editorialHint?['functional-or-abbreviation-ambiguity']:[]];
  if(risks.length){needsSenseReview.push({word:spelling,reason:'词目、大小写或义项映射需要人工确认',risks,...editorialHint&&{editorialHint},sourceRefs,referenceIds:references.map(entry=>entry.id)});continue;}
  const reference=references[0],id=reference?.id??stableEntryId(spelling);
  if(taken.has(id)){excluded.push({id,word:spelling,reason:'existing-entry-or-draft',sourceRefs});continue;}
  const kind=/\s/.test(spelling)?'phrase':/^(?:[A-Za-z]\.){2,}$/.test(spelling)||/^[A-Z\d.]{2,}$/.test(spelling)?'abbreviation':reference?.kind||'word';
  const hint=[reference?.referencePos,...reference?.referenceMeanings||[],rows.map(row=>row.entry.hint).filter(Boolean).join('；')].filter(Boolean).join('；');
  try{
   const item=draftItem({id,word:spelling,kind,...kind==='abbreviation'&&/^[A-Z]/.test(spelling)&&{caseSensitive:true},variants:unique(rows.flatMap(row=>row.entry.variants||[])).filter(variant=>normalize(variant)!==normalize(spelling)),hint,bookIds:unique(rows.map(row=>row.scope.bookId).filter(Boolean)),sourceRefs});
   items.push({...item,id,reference:reference?{source:reference.source,pronunciation:reference.pronunciation,forms:reference.forms||[],referenceMeanings:reference.referenceMeanings||[]}:null});
  }catch(error){needsSenseReview.push({word:spelling,reason:error.message,sourceRefs});}
 }
 // A lossy slug, or a reference ID reused for different spellings, must never
 // silently discard the second source item.
 const ids=new Map();for(const item of items){if(!ids.has(item.id))ids.set(item.id,[]);ids.get(item.id).push(item);}
 const collisions=new Set();for(const [id,list] of ids)if(list.length>1){collisions.add(id);needsSenseReview.push({id,word:list.map(item=>item.word).join(' / '),reason:'不同词目映射到相同稳定ID',sourceRefs:list.flatMap(item=>item.sourceRefs)});}
 return {schema:1,items:items.filter(item=>!collisions.has(item.id)),needsSenseReview,excluded,sources:scopes.map(scope=>({scopeId:scope.id,sourceId:scope.sourceId,bookId:scope.bookId,status:scope.status,counts:scope.counts,entries:scope.entries?.length||0,provisional:!!scope.provisional})),reference:{sourceId:reference.sourceId,sha256:reference.sha256,commit:reference.commit},counts:{sourceEntries:scopes.reduce((n,scope)=>n+(scope.entries?.length||0),0),queued:items.filter(item=>!collisions.has(item.id)).length,needsSenseReview:needsSenseReview.length,excluded:excluded.length}};
}

export function parseGenerationInput(value){
 const list=Array.isArray(value)?value:value?.items;if(!Array.isArray(list))throw new Error('生成输入必须为JSON数组或含items数组的对象');
 const seen=new Map();
 for(const raw of list){const item={...draftItem(raw),id:itemId(raw),...raw.reference&&{reference:raw.reference}},old=seen.get(item.id);
  if(old){if(normalizeHeadword(old.word)!==normalizeHeadword(item.word)||old.hint!==item.hint)throw new Error('输入中同ID包含不同词目或义项提示：'+item.id);old.sourceRefs=[...new Map([...(old.sourceRefs||[]),...(item.sourceRefs||[])].map(ref=>[refKey(ref),ref])).values()];old.bookIds=unique([...(old.bookIds||[]),...(item.bookIds||[])]);}
  else seen.set(item.id,item);
 }
 return {...(!Array.isArray(value)&&value),schema:1,items:[...seen.values()]};
}

export class BudgetExceeded extends Error{constructor(message){super(message);this.budget=true;this.fatal=true;}}
export function createBudgetedFetch({state,maxRequests,maxTokens,maxOutputTokens=2400,costGuard=null,fetch=globalThis.fetch,onChange=()=>{},log=()=>{},now=Date.now}){
 if(state.costBudget||state.costEstimate?.ledger){if(!costGuard)throw new Error('该状态已绑定费用预算，不能退回无费用账本模式');const bound=costGuard.snapshot();validateCostBinding(state,{costLedger:bound.ledger,maxCostCny:bound.capCny});}
 state.usage??={requests:0,promptTokens:0,completionTokens:0,totalTokens:0,unknownTokens:0,reservedTokens:0};
 const usage=state.usage;
 return async(url,options)=>{
  const body=JSON.parse(options.body),inputUpperBound=Buffer.byteLength(JSON.stringify(body.messages||[]),'utf8')+1024,outputUpperBound=Number(body.max_tokens||maxOutputTokens),reserve=inputUpperBound+outputUpperBound;
  if(usage.requests>=maxRequests)throw new BudgetExceeded('请求预算已用完');
  if(usage.totalTokens+usage.unknownTokens+usage.reservedTokens+reserve>maxTokens)throw new BudgetExceeded('Token预算不足以预留本次请求');
  const costReservation=costGuard?.reserve({model:body.model,inputUpperBound,outputUpperBound});
  usage.requests++;usage.reservedTokens+=reserve;const ordinal=usage.requests,started=now();let accounted=false,dispatched=false,reportedUsage,reportedModel;
  try{
   if(costGuard)state.costEstimate=costGuard.snapshot();onChange();dispatched=true;
   const response=await fetch(url,options);let data;try{data=await response.clone().json();}catch{}reportedUsage=data?.usage;reportedModel=data?.model;
   const actual=data?.usage,prompt=Number(actual?.prompt_tokens),completion=Number(actual?.completion_tokens),total=Number(actual?.total_tokens??(Number.isFinite(prompt)&&Number.isFinite(completion)?prompt+completion:NaN));
   if(Number.isSafeInteger(total)&&total>=0){usage.promptTokens+=Number.isSafeInteger(prompt)&&prompt>=0?prompt:0;usage.completionTokens+=Number.isSafeInteger(completion)&&completion>=0?completion:0;usage.totalTokens+=total;accounted=true;}
   log({event:'model_request',request:ordinal,phase:String(body.messages?.[0]?.content||'').startsWith('BLIND_CONTEXT_REVIEW')?'blind-context':/审校员/.test(body.messages?.[0]?.content||'')?'review':'draft',model:body.model,reportedModel:typeof data?.model==='string'?data.model:undefined,status:response.status,durationMs:Math.max(0,now()-started),usage:accounted?{promptTokens:Number.isFinite(prompt)?prompt:undefined,completionTokens:Number.isFinite(completion)?completion:undefined,totalTokens:total}:null});
   return response;
  }finally{
   usage.reservedTokens-=reserve;if(!accounted)usage.unknownTokens+=reserve;
   try{if(costGuard){if(dispatched)costGuard.settle(costReservation,reportedUsage,reportedModel);else costGuard.cancel(costReservation);}}
   finally{if(costGuard){state.costEstimate=costGuard.snapshot();log({event:'cost_estimate',request:ordinal,...state.costEstimate});}onChange();}
  }
 };
}

export async function runGeneration(input,options={}){
 if(!options.outDir)throw new Error('必须提供outDir');
 const costEnabled=options.maxCostCny!==undefined||options.costLedger!==undefined;
 if(costEnabled&&(options.maxCostCny===undefined||!options.costLedger))throw new Error('CNY预算需同时显式提供--max-cost-cny和--cost-ledger');
 const boundState=options.stateFile&&fs.existsSync(options.stateFile)?JSON.parse(fs.readFileSync(options.stateFile,'utf8')):null;
 validateCostBinding(boundState,options);
 fs.mkdirSync(options.outDir,{recursive:true});const lock=path.join(options.outDir,'.generation.lock');
 let handle;try{handle=fs.openSync(lock,'wx');fs.writeFileSync(handle,JSON.stringify({pid:process.pid,at:Date.now()}));return costEnabled?await withCostLedger({...options,boundState},costGuard=>executeGeneration(input,{...options,costGuard})):await executeGeneration(input,options);}
 catch(error){if(error.code==='EEXIST')throw new Error('生成目录已有运行中或待人工核对的锁，拒绝并发使用');throw error;}
 finally{if(handle!==undefined){fs.closeSync(handle);fs.unlinkSync(lock);}}
}
async function executeGeneration(input,{stateFile,outDir,words={},books=[],basicWords=null,reserved=[],limit=100,concurrency=6,batchSize=100,resume=false,retryFailed=false,maxRequests=1000,maxTokens=2000000,costGuard=null,model='deepseek-flash',reviewModel=model,maxOutputTokens=2400,maxReviewTokens=4000,reasoningEffort='none',requestConfig={},fetch=globalThis.fetch,produce,log=()=>{},now=Date.now}={}){
 concurrency=positive(concurrency,'concurrency',24);limit=positive(limit,'limit');batchSize=positive(batchSize,'batchSize',1000);maxRequests=positive(maxRequests,'maxRequests');maxTokens=positive(maxTokens,'maxTokens');
 if(!stateFile||!outDir)throw new Error('必须提供stateFile和outDir');
 const queue=parseGenerationInput(input),fingerprint=hash(queue.items),exists=fs.existsSync(stateFile),safeLog=entry=>log(JSON.parse(JSON.stringify(entry).replaceAll(requestConfig.key||'\u0000','[redacted]')));
 if(exists&&!resume)throw new Error('状态文件已存在，请使用--resume或指定新--state');
 let state=exists?JSON.parse(fs.readFileSync(stateFile,'utf8')):{schema:1,fingerprint,records:{},model,reviewModel,createdAt:now(),outDir:path.resolve(outDir),batches:[],usage:{requests:0,promptTokens:0,completionTokens:0,totalTokens:0,unknownTokens:0,reservedTokens:0}};
 delete state.items;
 if(state.schema!==1||state.fingerprint!==fingerprint||state.outDir!==path.resolve(outDir))throw new Error('断点的队列或草稿目录不一致');
 state.usage.unknownTokens+=state.usage.reservedTokens||0;state.usage.reservedTokens=0;
 const known={...words},taken=new Set(reserved),save=()=>{state.updatedAt=now();atomicJSON(stateFile,state);},prefix='generated-'+hash(path.resolve(stateFile)).slice(0,12);
 fs.mkdirSync(outDir,{recursive:true});
 for(const list of readDraftFiles(outDir))for(const entry of list){taken.add(entry.id);if(!validateEntries([entry]).length)Object.assign(known,entriesToWords([entry],{statuses:['draft','reviewed','published']}));}
 // Reconcile a crash after a batch write but before the state write.
 for(const name of fs.readdirSync(outDir).filter(name=>name.startsWith(prefix+'-')&&name.endsWith('.json')).sort()){
  const file=path.join(outDir,name),list=JSON.parse(fs.readFileSync(file,'utf8'));if(!Array.isArray(list)||validateEntries(list).length||list.some(entry=>entry.status!=='draft'))throw new Error('生成批次格式或状态无效：'+name);
  if(!state.batches.includes(name))state.batches.push(name);
  for(const entry of list){Object.assign(known,entriesToWords([entry],{statuses:['draft']}));taken.add(entry.id);state.records[entry.id]={...state.records[entry.id],status:'accepted',file:name};}
 }
 for(const record of Object.values(state.records))if(record.status==='running'||retryFailed&&record.status==='failed')record.status='pending';
 atomicJSON(path.join(path.dirname(stateFile),'queue.json'),queue);
 atomicJSON(path.join(path.dirname(stateFile),'manifest.json'),{schema:1,fingerprint,sources:queue.sources||[],reference:queue.reference||null,needsSenseReview:queue.needsSenseReview||[],items:queue.items.map(({reference,...item})=>({...item,referenceSource:reference?.source||null}))});
 if(costGuard){state.costEstimate=costGuard.snapshot();state.costBudget={ledger:state.costEstimate.ledger,approvedCapCny:state.costEstimate.capCny};}
 const transport=createBudgetedFetch({state,maxRequests,maxTokens,maxOutputTokens,costGuard,fetch,onChange:save,log:safeLog,now});
 const draftRequest=createRequest({...requestConfig,model,maxTokens:maxOutputTokens,reasoningEffort,fetch:transport}),reviewRequest=createRequest({...requestConfig,model:reviewModel,maxTokens:maxReviewTokens,reasoningEffort,fetch:transport});
 const auditLine=value=>JSON.stringify(value).replaceAll(requestConfig.key||'\u0000','[redacted]')+'\n';
 const review=createReview(reviewRequest,{requireEvidence:true,words:known,onEvidence:evidence=>{fs.appendFileSync(path.join(path.dirname(stateFile),'model-qa.jsonl'),auditLine({at:now(),model:reviewModel,...evidence}));}});let stopped=null,started=0,cursor=0;
 const saveCandidate=candidate=>{fs.appendFileSync(path.join(path.dirname(stateFile),'candidates.jsonl'),auditLine({at:now(),model,reviewModel,...candidate,humanReviewed:false}));};
 const generate=produce||(async item=>{const result=await draftEntries([item],{request:draftRequest,review,attempts:3,words:known,books,reserved:[...taken],basicWords,onCandidate:saveCandidate});if(result.accepted[0])return result.accepted[0];if(result.aborted){const error=new Error(result.aborted);error.fatal=true;if(/预算/.test(result.aborted))error.budget=true;throw error;}throw new Error(result.failed[0]?.errors.join('；')||'没有生成词条');});
 const commit=(item,result)=>{
  const entry=result.entry;if(!entry||entry.id!==item.id||entry.status!=='draft')throw new Error('生成结果的ID或draft状态不一致');
  if(taken.has(entry.id)||Object.hasOwn(known,entry.id))throw new Error('并行结果重复ID：'+entry.id);
  const checked=checkDraft(entry,{words:known,books,basicWords});if(checked.errors.length)throw new Error('并行提交复核：'+checked.errors.join('；'));
  let name=state.batches.at(-1),list=name?JSON.parse(fs.readFileSync(path.join(outDir,name),'utf8')):[];
  if(!name||list.length>=batchSize){name=prefix+'-'+String(state.batches.length+1).padStart(5,'0')+'.json';state.batches.push(name);list=[];}
  list.push(entry);atomicJSON(path.join(outDir,name),list);Object.assign(known,entriesToWords([entry],{statuses:['draft']}));taken.add(entry.id);
  state.records[item.id]={status:'accepted',file:name,attempts:result.attempts||1,warnings:unique([...(result.warnings||[]),...checked.warnings]),at:now()};save();safeLog({event:'entry_result',id:item.id,result:'accepted',file:name,attempts:result.attempts||1});
 };
 const worker=async()=>{
  while(!stopped&&started<limit&&cursor<queue.items.length){
   const item=queue.items[cursor++],record=state.records[item.id];
   if(record&&['accepted','failed','skipped'].includes(record.status))continue;
   if(taken.has(item.id)||Object.hasOwn(known,item.id)){state.records[item.id]={status:'skipped',reason:'existing-entry-or-draft'};save();continue;}
   started++;state.records[item.id]={status:'running',at:now()};save();
   let produced;
   try{produced=await generate(item);commit(item,produced);}
   catch(error){const message=safeMessage(error,requestConfig.key);if(produced?.entry)saveCandidate({entryId:item.id,entry:produced.entry,attempt:produced.attempts||1,qaOutcome:'parallel-commit-rejected',errors:[message]});state.records[item.id]={status:error.budget?'pending':'failed',errors:[message],at:now()};
    if(error.budget||error.fatal){stopped=message;}save();safeLog({event:'entry_result',id:item.id,result:state.records[item.id].status,error:message});}
  }
 };
 save();const jobs=await Promise.allSettled(Array.from({length:concurrency},worker));const rejected=jobs.find(job=>job.status==='rejected');if(rejected)throw rejected.reason;
 const failures=queue.items.filter(item=>state.records[item.id]?.status==='failed').map(item=>({...item,errors:state.records[item.id].errors}));
 atomicJSON(path.join(path.dirname(stateFile),'failures.json'),{schema:1,items:failures});
 const counts={accepted:0,failed:0,skipped:0,pending:0};for(const item of queue.items){const status=state.records[item.id]?.status;counts[Object.hasOwn(counts,status)?status:'pending']++;}
 if(costGuard)state.costEstimate=costGuard.snapshot();state.lastRun={at:now(),started,stopped,counts};save();safeLog({event:'generation_complete',...state.lastRun,usage:state.usage,...costGuard&&{costEstimate:state.costEstimate},model,reviewModel,humanReviewed:false});return state;
}

export function parseGenerationArgs(argv){
 const result={limit:100,concurrency:6,batchSize:100,maxRequests:1000,maxTokens:2000000,resume:false,retryFailed:false,queueOnly:false,scopes:path.join(ROOT,'content/scopes'),reference:path.join(ROOT,'content/reference/ecdict.json'),drafts:path.join(ROOT,'content/drafts'),state:path.join(ROOT,'.local/vocabulary-generation/state.json')};
 const values={'--input':'input','--scopes':'scopes','--reference':'reference','--drafts':'drafts','--state':'state','--limit':'limit','--concurrency':'concurrency','--batch-size':'batchSize','--max-requests':'maxRequests','--max-tokens':'maxTokens','--max-cost-cny':'maxCostCny','--cost-ledger':'costLedger'};
 for(let i=0;i<argv.length;i++){const arg=argv[i];if(arg==='--resume')result.resume=true;else if(arg==='--retry-failed')result.retryFailed=true;else if(arg==='--queue-only')result.queueOnly=true;else if(values[arg]){const value=argv[++i];if(!value||value.startsWith('--'))throw new Error('参数缺少值：'+arg);result[values[arg]]=value;}else throw new Error('未知参数：'+arg);}
 for(const field of ['limit','concurrency','batchSize','maxRequests','maxTokens'])result[field]=positive(result[field],field,field==='concurrency'?24:field==='batchSize'?1000:Number.MAX_SAFE_INTEGER);
 if(result.maxCostCny!==undefined||result.costLedger!==undefined){if(result.maxCostCny===undefined||!result.costLedger)throw new Error('CNY预算需同时显式提供--max-cost-cny和--cost-ledger');costCapMicros(result.maxCostCny);}
 for(const field of ['input','scopes','reference','drafts','state','costLedger'])if(result[field])result[field]=path.resolve(result[field]);
 return result;
}

export async function main(argv=process.argv.slice(2),env=process.env,{fetch=globalThis.fetch,print=value=>console.log(JSON.stringify(value))}={}){
 if(env.WORDTRAIL_AI_PROVIDER==='openai'&&!argv.includes('--queue-only'))throw new Error('OpenAI配置请使用generate-vocabulary-openai.mjs；旧逐词多轮任务已禁用');
 const args=parseGenerationArgs(argv),entries=readEntries(),drafts=readDraftFiles(args.drafts).flat();
 let queue;
 if(args.resume&&fs.existsSync(args.state)&&!args.input)queue=JSON.parse(fs.readFileSync(path.join(path.dirname(args.state),'queue.json'),'utf8'));
 else if(args.input)queue=parseGenerationInput(JSON.parse(fs.readFileSync(args.input,'utf8')));
 else{const scopes=fs.readdirSync(args.scopes).filter(name=>name.endsWith('.json')).sort().map(name=>JSON.parse(fs.readFileSync(path.join(args.scopes,name),'utf8')));queue=buildGenerationQueue({scopes,reference:JSON.parse(fs.readFileSync(args.reference,'utf8')),existing:entries,drafts});}
 if(args.queueOnly){atomicJSON(path.join(path.dirname(args.state),'queue.json'),queue);atomicJSON(path.join(path.dirname(args.state),'manifest.json'),{...queue,items:queue.items.map(({reference,...item})=>item)});print({event:'queue_built',counts:queue.counts||{queued:queue.items.length},queue:path.join(path.dirname(args.state),'queue.json'),needsSenseReview:queue.needsSenseReview?.length||0});return 0;}
 if(!env.WORDTRAIL_AI_KEY)throw new Error('需要WORDTRAIL_AI_KEY；可先用--queue-only构建队列');
 const c=catalog(),known={...c.words,...entriesToWords(drafts,{statuses:['draft','reviewed','published']})};
 const state=await runGeneration(queue,{stateFile:args.state,outDir:args.drafts,words:known,books:c.books,basicWords:readBasicWords(),reserved:entries.map(entry=>entry.id),...args,model:env.WORDTRAIL_AI_MODEL||'deepseek-flash',reviewModel:env.WORDTRAIL_AI_REVIEW_MODEL||env.WORDTRAIL_AI_MODEL||'deepseek-flash',maxOutputTokens:positive(env.WORDTRAIL_AI_MAX_TOKENS||2400,'WORDTRAIL_AI_MAX_TOKENS',32000),maxReviewTokens:positive(env.WORDTRAIL_AI_REVIEW_MAX_TOKENS||4000,'WORDTRAIL_AI_REVIEW_MAX_TOKENS',32000),reasoningEffort:env.WORDTRAIL_AI_REASONING_EFFORT||'none',requestConfig:{url:env.WORDTRAIL_AI_URL||DEFAULT_URL,key:env.WORDTRAIL_AI_KEY,temperature:readTemperature(env.WORDTRAIL_AI_TEMPERATURE),timeoutMs:readTimeout(env.WORDTRAIL_AI_TIMEOUT)},fetch,log:print});
 return state.lastRun.counts.failed||state.lastRun.stopped?1:0;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(safeMessage(error,process.env.WORDTRAIL_AI_KEY));process.exitCode=1;});
