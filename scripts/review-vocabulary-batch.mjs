// Review existing draft files without rewriting them or creating human evidence.
// node --env-file=.local/content.env scripts/review-vocabulary-batch.mjs \
//   --input content/drafts/batch.json --limit 10 --state .local/review/state.json
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries,entriesToWords} from '../shared/core.mjs';
import {createRequest,createReview,readTemperature,readTimeout,DEFAULT_URL,REVIEW_PROMPT,BLIND_CONTEXT_PROMPT} from './draft-content.mjs';
import * as budgets from './generate-vocabulary.mjs';
import {entryHash} from './content-workbench.mjs';
import {catalog} from './validate-content.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
export const REVIEW_MODEL='deepseek-flash';
export const REVIEW_PROTOCOL_VERSION='metadata-blind-evidence-v1';
const helperSourceSha256=createHash('sha256').update(fs.readFileSync(new URL('./draft-content.mjs',import.meta.url))).digest('hex');
export const REVIEW_PROTOCOL_HASH=createHash('sha256').update([REVIEW_PROTOCOL_VERSION,REVIEW_PROMPT,BLIND_CONTEXT_PROMPT,helperSourceSha256].join('\0')).digest('hex');
const KIND='model-batch-review-v1';
const positive=(value,label,max=Number.MAX_SAFE_INTEGER)=>{const number=Number(value);if(!Number.isSafeInteger(number)||number<1||number>max)throw new Error(label+' 必须为1至'+max+'的整数');return number;};
const normalized=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
function canonicalPath(file){let current=path.resolve(file);const tail=[];while(!fs.existsSync(current)){tail.unshift(path.basename(current));const parent=path.dirname(current);if(parent===current)throw new Error('无法解析成本账本路径');current=parent;}return path.join(fs.realpathSync(current),...tail);}
function redactText(value,key){
 let text=String(value);if(key)text=text.replaceAll(key,'[redacted]');
 return text.replace(/Bearer\s+[^\s"'<>]+/gi,'Bearer [redacted]').replace(/([?&](?:api[_-]?key|access_token|token)=)[^&\s"']+/gi,'$1[redacted]').replace(/(https?:\/\/)[^/\s@]+@/gi,'$1[redacted]@');
}
function redact(value,key){return typeof value==='string'?redactText(value,key):Array.isArray(value)?value.map(item=>redact(item,key)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([name,item])=>[name,redact(item,key)])):value;}
function errorInfo(error,key){
 const raw=String(error?.message||error),match=/模型接口返回\s+(\d{3})/.exec(raw),status=match?Number(match[1]):null;
 // Provider errors can echo credentials or account data; retain their status,
 // rather than copying arbitrary HTTP response bodies into the review archive.
 return {message:status?'模型接口返回 '+status+'（响应详情已省略）':redactText(raw,key).slice(0,1000),...status&&{status}};
}
function localState(file,root,inputFile){
 const base=path.resolve(root,'.local'),absolute=path.resolve(file),relative=path.relative(base,absolute);
 if(!relative||relative.startsWith('..'+path.sep)||relative==='..'||path.isAbsolute(relative)||!absolute.endsWith('.json')||normalized(absolute)===normalized(inputFile))throw new Error('复核状态必须是项目 .local 目录内的独立 JSON 文件');
 let current=base;
 if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('复核状态目录不能使用链接');
 for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('复核状态路径不能使用链接');}
 return absolute;
}
function atomicJSON(file,value,key){
 fs.mkdirSync(path.dirname(file),{recursive:true});const temporary=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{fs.writeFileSync(temporary,JSON.stringify(redact(value,key),null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
function usageOf(requests){
 return requests.reduce((result,request)=>{result.requests++;if(request.usage){result.promptTokens+=request.usage.promptTokens||0;result.completionTokens+=request.usage.completionTokens||0;result.totalTokens+=request.usage.totalTokens||0;}else result.unknownRequests++;return result;},{requests:0,promptTokens:0,completionTokens:0,totalTokens:0,unknownRequests:0});
}
function inputEntries(value){
 if(!Array.isArray(value)||!value.length)throw new Error('输入必须是非空 draft 词条数组');
 const ids=new Set();
 for(const entry of value){if(!entry||typeof entry.id!=='string'||!entry.id||ids.has(entry.id))throw new Error('输入词条 ID 缺失或重复');ids.add(entry.id);if(entry.status!=='draft')throw new Error('批次复核只接受 draft 词条：'+entry.id);}
 return value;
}
class ReviewHalted extends Error{constructor(message){super(message);this.halted=true;}}

export async function runBatchReview(input,options={}){
 const entries=inputEntries(input),root=options.root||ROOT,inputFile=path.resolve(options.inputFile||path.join(root,'content/drafts/batch.json'));
 if(!options.stateFile)throw new Error('必须指定 --state，复核结果只能写入 .local');
 const stateFile=localState(options.stateFile,root,inputFile),concurrency=positive(options.concurrency??3,'concurrency',12),limit=positive(options.limit??(options.ids?.length||10),'limit');
 const maxRequests=positive(options.maxRequests??100,'max-requests'),maxTokens=positive(options.maxTokens??500000,'max-tokens');
 if(options.ids&&(!Array.isArray(options.ids)||!options.ids.length||new Set(options.ids).size!==options.ids.length||options.ids.some(id=>!entries.some(entry=>entry.id===id))))throw new Error('--ids 包含未知或重复词条');
 const selected=options.ids?options.ids.map(id=>entries.find(entry=>entry.id===id)):entries;
 const costEnabled=options.maxCostCny!==undefined||options.costLedger!==undefined;
 if(costEnabled&&(!Number.isFinite(Number(options.maxCostCny))||!(Number(options.maxCostCny)>0)||!options.costLedger))throw new Error('--max-cost-cny 与 --cost-ledger 必须一起提供');
 const costLedger=costEnabled?canonicalPath(localState(options.costLedger,root,inputFile)):undefined;
 if(costLedger&&normalized(costLedger)===normalized(stateFile))throw new Error('成本账本与复核状态必须使用不同文件');
 fs.mkdirSync(path.dirname(stateFile),{recursive:true});const lock=stateFile+'.lock';
 // Fail closed, including apparently dead PIDs. Checking then unlinking an old
 // lock can remove another process's newly acquired lock during recovery.
 if(fs.existsSync(lock))throw new Error('复核锁已存在；请人工确认没有运行中的复核后，再恢复状态目录');
 let descriptor;
 try{
  descriptor=fs.openSync(lock,'wx');fs.writeFileSync(descriptor,JSON.stringify({pid:process.pid}));
  let prior=null;
  if(fs.existsSync(stateFile)){
   if(!options.resume)throw new Error('状态文件已存在，请使用 --resume 或指定新 --state');
   prior=JSON.parse(fs.readFileSync(stateFile,'utf8'));
   if(prior.schema!==1||prior.kind!==KIND||normalized(prior.inputFile)!==normalized(inputFile))throw new Error('断点文件不是当前输入的复核状态');
  }
  const boundState=prior?{...prior,costBudget:prior.costBudget||prior.costBinding,costEstimate:prior.costEstimate||prior.cost}:null;
  if(prior&&typeof budgets.validateCostBinding==='function')budgets.validateCostBinding(boundState,{costLedger,maxCostCny:options.maxCostCny});
  const priorBinding=prior?.costBudget||prior?.costBinding||(prior?.cost?.ledger?{ledger:prior.cost.ledger,approvedCapCny:prior.cost.capCny}:null);
  if(priorBinding){
   if(!costEnabled)throw new Error('此状态已绑定CNY账本；--resume必须显式提供相同 --cost-ledger 和 --max-cost-cny');
   if(normalized(canonicalPath(priorBinding.ledger))!==normalized(costLedger))throw new Error('不能更换已绑定的成本账本');
   if(!fs.existsSync(costLedger))throw new Error('已绑定的成本账本不存在，拒绝从零重建');
   if(!Number.isFinite(Number(priorBinding.approvedCapCny))||Number(options.maxCostCny)>Number(priorBinding.approvedCapCny))throw new Error('不能提高此复核状态已批准的人民币上限');
  }else if(costEnabled&&prior?.usage?.requests>0)throw new Error('已有请求的旧状态缺少成本绑定，不能另建零费用账本继续');
  const costBinding=costEnabled?{ledger:costLedger,approvedCapCny:Number(options.maxCostCny)}:null;
  const execute=costGuard=>executeReview(selected,entries,{...options,root,inputFile,stateFile,concurrency,limit,maxRequests,maxTokens,costGuard,costBinding});
  if(costEnabled){if(typeof budgets.withCostLedger!=='function')throw new Error('当前预算模块尚未支持成本账本');return await budgets.withCostLedger({costLedger,maxCostCny:Number(options.maxCostCny),model:REVIEW_MODEL,reviewModel:REVIEW_MODEL,boundState},execute);}
  return await execute(null);
 }finally{if(descriptor!==undefined){fs.closeSync(descriptor);fs.unlinkSync(lock);}}
}

async function executeReview(selected,entries,{inputFile,stateFile,resume=false,retryFailed=false,concurrency,limit,maxRequests,maxTokens,costGuard,costBinding,words={},requestConfig={},fetch=globalThis.fetch,log=()=>{},now=Date.now}={}){
 const existed=fs.existsSync(stateFile);if(existed&&!resume)throw new Error('状态文件已存在，请使用 --resume 或指定新 --state');
 const state=existed?JSON.parse(fs.readFileSync(stateFile,'utf8')):{schema:1,kind:KIND,inputFile,model:REVIEW_MODEL,reviewMode:'metadata-and-blind',humanReviewed:false,createdAt:now(),records:{},usage:{requests:0,promptTokens:0,completionTokens:0,totalTokens:0,unknownTokens:0,reservedTokens:0}};
 if(state.schema!==1||state.kind!==KIND||normalized(state.inputFile)!==normalized(inputFile)||state.model!==REVIEW_MODEL||state.reviewMode!=='metadata-and-blind')throw new Error('断点文件不是当前输入与复核模式的状态');
 if(costGuard){if(state.cost&&costGuard.snapshot().estimatedUpperBoundCny<state.cost.estimatedUpperBoundCny)throw new Error('成本账本费用低于该状态已记录值，拒绝费用回滚');state.costBinding=costBinding;state.costBudget=costBinding;}
 state.reviewProtocolHash=REVIEW_PROTOCOL_HASH;
 state.reviewProtocol={version:REVIEW_PROTOCOL_VERSION,hash:REVIEW_PROTOCOL_HASH,helperSourceSha256,metadataPromptSource:REVIEW_PROMPT,blindPrompt:BLIND_CONTEXT_PROMPT,requireEvidence:true,model:REVIEW_MODEL};
 state.usage.unknownTokens+=state.usage.reservedTokens||0;state.usage.reservedTokens=0;
 const key=requestConfig.key,known={...words,...entriesToWords(entries.filter(entry=>!validateEntries([entry]).length),{statuses:['draft']})};
 const safeLog=value=>log(redact(value,key)),save=()=>{state.updatedAt=now();if(costGuard)state.cost=costGuard.snapshot();atomicJSON(stateFile,state,key);};
 let cursor=0,started=0,stopped=null;
 const worker=async()=>{
  while(!stopped&&started<limit&&cursor<selected.length){
   const entry=selected[cursor++],contentHash=entryHash(entry),previous=state.records[entry.id],same=previous?.entryHash===contentHash&&previous.reviewProtocolHash===REVIEW_PROTOCOL_HASH;
   if(same&&(['passed','issues'].includes(previous.status)||!retryFailed&&['error','invalid-review','invalid-entry'].includes(previous.status)))continue;
   started++;
   const history=previous?[...(previous.history||[]),Object.fromEntries(Object.entries(previous).filter(([name])=>name!=='history'))]:[];
   const record={entryId:entry.id,entryHash:contentHash,reviewProtocolHash:REVIEW_PROTOCOL_HASH,status:'running',model:REVIEW_MODEL,reviewMode:'metadata-and-blind',humanReviewed:false,startedAt:now(),issues:[],invalidReviews:[],evidence:[],responses:[],requests:[],costSnapshots:[],usage:usageOf([]),history};
   Object.defineProperty(state.records,entry.id,{value:record,enumerable:true,writable:true,configurable:true});save();
   const structure=validateEntries([entry]);
   if(structure.length){record.status='invalid-entry';record.error={message:structure.join('；')};record.finishedAt=now();save();continue;}
   const transport=budgets.createBudgetedFetch({state,maxRequests,maxTokens,maxOutputTokens:requestConfig.maxTokens||4000,costGuard,fetch,now,onChange:save,log:event=>{const clean=redact(event,key);if(event.event==='model_request')record.requests.push(clean);else if(event.event==='cost_estimate')record.costSnapshots.push(clean);record.usage=usageOf(record.requests);safeLog({...event,entryId:entry.id});save();}});
   const trackedFetch=async(url,options)=>{
    const before=state.usage.requests,promise=transport(url,options),ordinal=state.usage.requests;
    try{return await promise;}catch(error){
     if(ordinal>before&&!record.requests.some(event=>event.request===ordinal)){record.requests.push({event:'model_request',request:ordinal,model:REVIEW_MODEL,status:null,phase:String(JSON.parse(options.body).messages[0]?.content).startsWith('BLIND_CONTEXT_REVIEW')?'blind-context':'metadata-review',usage:null,error:errorInfo(error,key)});record.usage=usageOf(record.requests);save();}
     throw error;
    }
   };
   const request=createRequest({...requestConfig,url:requestConfig.url||DEFAULT_URL,model:REVIEW_MODEL,reasoningEffort:'none',maxTokens:requestConfig.maxTokens||4000,fetch:trackedFetch});
   const capture=async messages=>{
    if(stopped)throw new ReviewHalted(stopped);
    const text=await request(messages);record.responses.push({phase:messages[0].content.startsWith('BLIND_CONTEXT_REVIEW')?'blind-context':'metadata-review',at:now(),text:redactText(text,key)});save();return text;
   };
   const review=createReview(capture,{requireEvidence:true,words:known,onEvidence:evidence=>{const clean=redact(evidence,key);record.evidence.push(clean);if(clean.status==='invalid-review')record.invalidReviews.push(clean);save();}});
   try{record.issues=redact(await review(entry),key);record.status=record.issues.length?'issues':'passed';}
   catch(error){
    record.error=errorInfo(error,key);
    if(error.budget||error.halted){record.status='pending';if(error.budget)stopped=record.error.message;}
    else if(/invalid-review|盲审输出无法解析|复核输出无法解析/.test(String(error.message)))record.status='invalid-review';
    else record.status='error';
    if(error.fatal||[401,402].includes(record.error.status))stopped=record.error.message;
   }finally{record.finishedAt=now();record.usage=usageOf(record.requests);save();safeLog({event:'entry_review',entryId:entry.id,entryHash:contentHash,result:record.status,issues:record.issues.length,usage:record.usage,humanReviewed:false});}
  }
 };
 save();const results=await Promise.allSettled(Array.from({length:concurrency},()=>worker().catch(error=>{stopped=errorInfo(error,key).message;throw error;})));
 const counts={passed:0,issues:0,'invalid-review':0,error:0,'invalid-entry':0,pending:0};
 for(const entry of selected){const record=state.records[entry.id],status=record?.entryHash===entryHash(entry)&&record.reviewProtocolHash===REVIEW_PROTOCOL_HASH?record.status:'pending';counts[Object.hasOwn(counts,status)?status:'pending']++;}
 state.lastRun={at:now(),started,selected:selected.map(entry=>entry.id),stopped,counts,humanReviewed:false};save();safeLog({event:'batch_review_complete',...state.lastRun,model:REVIEW_MODEL,usage:state.usage,...state.cost&&{cost:state.cost}});return state;
}

export function parseReviewBatchArgs(argv){
 const result={limit:10,concurrency:3,maxRequests:100,maxTokens:500000,resume:false,retryFailed:false};let explicitLimit=false;
 const options={'--input':'inputFile','--state':'stateFile','--limit':'limit','--concurrency':'concurrency','--max-requests':'maxRequests','--max-tokens':'maxTokens','--max-cost-cny':'maxCostCny','--cost-ledger':'costLedger'};
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];if(arg==='--resume')result.resume=true;else if(arg==='--retry-failed')result.retryFailed=true;
  else if(arg==='--ids'){if(result.ids||!argv[i+1]||argv[i+1].startsWith('--'))throw new Error('--ids 需要逗号分隔的词条 ID');result.ids=argv[++i].split(',').map(value=>value.trim());}
  else if(options[arg]){if(!argv[i+1]||argv[i+1].startsWith('--'))throw new Error('参数缺少值：'+arg);result[options[arg]]=argv[++i];if(arg==='--limit')explicitLimit=true;}
  else throw new Error('未知参数：'+arg);
 }
 if(!result.inputFile||!result.stateFile)throw new Error('必须提供 --input <draft-batch.json> 和 --state .local/...json');
 if(result.ids){if(explicitLimit||result.ids.some(id=>!id)||new Set(result.ids).size!==result.ids.length)throw new Error('--ids 不能包含空值、重复项或与 --limit 同用');result.limit=result.ids.length;}
 for(const name of ['limit','concurrency','maxRequests','maxTokens'])result[name]=positive(result[name],name,name==='concurrency'?12:Number.MAX_SAFE_INTEGER);
 if((result.maxCostCny!==undefined)!==(result.costLedger!==undefined)||result.maxCostCny!==undefined&&(!Number.isFinite(Number(result.maxCostCny))||!(Number(result.maxCostCny)>0)))throw new Error('--max-cost-cny 与 --cost-ledger 必须一起提供正数额度');
 for(const name of ['inputFile','stateFile','costLedger'])if(result[name])result[name]=path.resolve(result[name]);return result;
}
export async function main(argv=process.argv.slice(2),env=process.env,{fetch=globalThis.fetch,log=value=>console.log(JSON.stringify(value))}={}){
 if(env.WORDTRAIL_AI_PROVIDER==='openai')throw new Error('OpenAI配置请使用generate-vocabulary-openai.mjs；旧逐词矩阵复核已禁用');
 const args=parseReviewBatchArgs(argv);if(!env.WORDTRAIL_AI_KEY)throw new Error('需要 WORDTRAIL_AI_KEY；使用 node --env-file=.local/content.env 加载本机接口配置');
 if(fs.statSync(args.inputFile).size>16*1024*1024)throw new Error('草稿批次超过16 MiB');
 const entries=inputEntries(JSON.parse(fs.readFileSync(args.inputFile,'utf8'))),c=catalog();
 const state=await runBatchReview(entries,{...args,fetch,log,words:c.words,requestConfig:{key:env.WORDTRAIL_AI_KEY,url:env.WORDTRAIL_AI_URL||DEFAULT_URL,temperature:readTemperature(env.WORDTRAIL_AI_TEMPERATURE),timeoutMs:readTimeout(env.WORDTRAIL_AI_TIMEOUT),maxTokens:positive(env.WORDTRAIL_AI_REVIEW_MAX_TOKENS||4000,'WORDTRAIL_AI_REVIEW_MAX_TOKENS',32000)}});
 return state.lastRun.stopped||state.lastRun.counts.error||state.lastRun.counts['invalid-review']||state.lastRun.counts['invalid-entry']?1:0;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().then(code=>{process.exitCode=code;}).catch(error=>{console.error(errorInfo(error,process.env.WORDTRAIL_AI_KEY).message);process.exitCode=1;});
