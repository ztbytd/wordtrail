// Caller-supplied, verified prices. This ledger records a conservative USD
// estimate, never an invoice, provider balance, or a cached-input discount.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const SCALE=1000000n;
const KIND='estimated-upper-bound-not-actual-bill';
const continuations=new WeakMap();
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const fail=(message,code='USD_BUDGET_STOPPED')=>Object.assign(new Error(message),{budget:true,fatal:true,code});
const safe=value=>{if(value<0n||value>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('USD budget integer overflow');return Number(value);};
function decimal(value,label,allowZero=false){
 const text=String(value??'');
 if(!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(text))throw new Error(label+' must be positive, with at most six decimal places');
 const [whole,fraction='']=text.split('.'),units=safe(BigInt(whole)*SCALE+BigInt(fraction.padEnd(6,'0')));
 if(units===0&&!allowZero)throw new Error(label+' must be positive');
 return {units,text:String(units/1000000)};
}
function price(input,output,pricing){
 return safe((BigInt(input)*BigInt(pricing.inputRateUnits)+BigInt(output)*BigInt(pricing.outputRateUnits)+SCALE-1n)/SCALE);
}
const add=(a,b)=>safe(BigInt(a)+BigInt(b));
const token=value=>integer(value)?value:null;
// Runtime admission setting only; never part of historical ledger terms.
export function resolveUsdRequestBytesLimit(options={}){
 if(options.requestBytesLimit===undefined)return 60000;
 if(options.full!==true||options.unlimited!==true)throw fail('Explicit requestBytesLimit requires full + unlimited');
 if(!Number.isSafeInteger(options.requestBytesLimit)||options.requestBytesLimit<1||options.requestBytesLimit>128000)throw fail('requestBytesLimit must be an integer from 1 to 128000');
 return options.requestBytesLimit;
}
export function canonicalUsdLedger(file){
 if(typeof file!=='string'||!file)throw new Error('USD ledgerFile is required');
 const absolute=path.resolve(file);let ancestor=absolute;
 while(!fs.existsSync(ancestor)){const parent=path.dirname(ancestor);if(parent===ancestor)throw new Error('Invalid USD ledger path');ancestor=parent;}
 return path.join(fs.realpathSync(ancestor),path.relative(ancestor,absolute));
}
function configuration(options){
 const {model,allowedReportedModels=[]}=options;
 if(typeof model!=='string'||!model.trim()||model!==model.trim())throw new Error('An explicit USD price model is required');
 if(!Array.isArray(allowedReportedModels)||allowedReportedModels.some(x=>typeof x!=='string'||!x.trim()||x!==x.trim()))throw new Error('allowedReportedModels must be explicit model names');
 const input=decimal(options.inputUsdPerMillion,'inputUsdPerMillion'),output=decimal(options.outputUsdPerMillion,'outputUsdPerMillion');
 if(options.unlimited!==undefined&&typeof options.unlimited!=='boolean')throw new Error('unlimited must be an explicit boolean');
 const unlimited=options.unlimited===true;
 if(unlimited&&options.maxUsd!==undefined&&options.maxUsd!==null)throw new Error('unlimited and maxUsd cannot be combined');
 const ledgerFile=canonicalUsdLedger(options.ledgerFile),capMicros=unlimited?null:decimal(options.maxUsd,'maxUsd').units;
 return {schema:1,currency:'USD',ledgerFile,ledgerPath:ledgerFile,model,
  pricing:{inputUsdPerMillion:input.text,outputUsdPerMillion:output.text,inputRateUnits:input.units,outputRateUnits:output.units,cacheDiscountApplied:false},
  rates:{inputUsdPerMillion:input.units/1000000,outputUsdPerMillion:output.units/1000000},
  unlimited,capMicros,maxUsd:unlimited?null:capMicros/1000000,allowedReportedModels:[...new Set([model,...allowedReportedModels])].sort()};
}
const validCap=b=>b?.unlimited===true?b.capMicros===null&&b.maxUsd===null:integer(b?.capMicros)&&b.capMicros>0&&b.maxUsd===b.capMicros/1000000;
const elevated=(next,prior)=>next.unlimited===true?prior.unlimited!==true:prior.unlimited!==true&&next.capMicros>prior.capMicros;
const sameTerms=(a,b)=>a?.schema===b.schema&&a.currency===b.currency&&a.ledgerFile===b.ledgerFile&&a.ledgerPath===b.ledgerPath&&validCap(a)&&a.model===b.model&&JSON.stringify(a.pricing)===JSON.stringify(b.pricing)&&JSON.stringify(a.rates)===JSON.stringify(b.rates)&&JSON.stringify(a.allowedReportedModels)===JSON.stringify(b.allowedReportedModels);
// Pass the saved snapshot (or its budgetBinding) when resuming a caller's run.
// This prevents replacing a bound ledger with a new zero-cost file.
export function validateUsdBudgetBinding(boundState,options,lockedLedger){
 const binding=boundState?.costBudget??boundState?.budgetBinding??boundState;
 if(binding===undefined||binding===null)return;
 const next=configuration(options);
 if(!sameTerms(binding,next))throw fail('USD run binding changed (ledger, model, rates, or model allowlist)');
 if(!fs.existsSync(next.ledgerFile))throw fail('Bound USD ledger is missing; refusing to recreate it');
 if(elevated(next,binding)){
  if(options.reconcileApprovedCap!==true)throw fail('Cannot raise the bound USD cap without explicit approval reconciliation');
  const ledger=lockedLedger??JSON.parse(fs.readFileSync(next.ledgerFile,'utf8'));validateLedger(ledger,next);
  if(elevated(next,ledger.budgetBinding)||!approvedPath(ledger.approvalHistory??[],binding,next))throw fail('USD cap increase has no matching approval history');
 }
}
function validateSavedCost(boundState,ledger){
 const savedEstimate=boundState?.costEstimate;
 const savedUsd=savedEstimate&&Object.hasOwn(savedEstimate,'estimatedUpperBoundUsd')?savedEstimate.estimatedUpperBoundUsd:boundState?.estimatedUpperBoundUsd;
 if(savedUsd!==undefined&&ledger.estimatedUpperBoundMicros<decimal(savedUsd,'Saved USD cost estimate',true).units)throw fail('USD ledger cost is behind the saved run estimate; refusing cost rollback');
}
// A live guard is an unforgeable capability. Continuation shares its real lock
// and ledger, while applying the same saved-state checks as a new budget scope.
export function assertUsdBudgetContinuation(guard,options){
 const assert=continuations.get(guard);if(!assert)throw fail('Invalid USD continuation capability');assert(options);
}
function write(file,value){
 const temporary=file+'.'+randomUUID()+'.tmp';let descriptor;
 try{descriptor=fs.openSync(temporary,'wx');fs.writeFileSync(descriptor,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(descriptor);fs.closeSync(descriptor);descriptor=undefined;fs.renameSync(temporary,file);}
 finally{if(descriptor!==undefined)fs.closeSync(descriptor);if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
function lock(file){
 fs.mkdirSync(path.dirname(file),{recursive:true});const name=file+'.lock',owner=randomUUID();let descriptor;
 try{descriptor=fs.openSync(name,'wx');fs.writeFileSync(descriptor,JSON.stringify({pid:process.pid,owner,at:Date.now()}));}
 catch(error){if(descriptor!==undefined){fs.closeSync(descriptor);fs.unlinkSync(name);}if(error.code==='EEXIST')throw fail('USD ledger is locked; existing locks require manual investigation');throw error;}
 return ()=>{fs.closeSync(descriptor);let current;try{current=JSON.parse(fs.readFileSync(name,'utf8'));}catch{return;}if(current.owner===owner)fs.unlinkSync(name);};
}
function validApproval(item){
 return item?.kind==='explicit-usd-cap-approval'&&typeof item.unlimited==='boolean'&&integer(item.oldCapMicros)&&item.oldCapMicros>0&&item.oldMaxUsd===item.oldCapMicros/1000000&&
  (item.unlimited===true?item.newCapMicros===null&&item.newMaxUsd===null:integer(item.newCapMicros)&&item.newCapMicros>item.oldCapMicros&&item.newMaxUsd===item.newCapMicros/1000000)&&
  typeof item.approvalNote==='string'&&!!item.approvalNote.trim()&&integer(item.approvedAt)&&/^[a-f0-9]{64}$/.test(item.previousLedgerSha256);
}
function approvedPath(history,from,to){
 let current=from.capMicros;
 for(const approval of history){
  if(approval.oldCapMicros!==current)continue;
  if(approval.unlimited===true)return true;
  current=approval.newCapMicros;
  if(!to.unlimited&&current>=to.capMicros)return true;
 }
 return false;
}
function validateLedger(ledger,binding){
 if(ledger?.schema!==1||ledger.kind!==KIND||!sameTerms(ledger.budgetBinding,binding)||!integer(ledger.estimatedUpperBoundMicros))throw fail('USD ledger format, path, or pricing binding does not match');
 for(const key of ['requests','promptTokens','completionTokens','unknownTokens'])if(!integer(ledger.usage?.[key]))throw fail('Invalid USD ledger usage');
 if(!ledger.pending||typeof ledger.pending!=='object'||Array.isArray(ledger.pending))throw fail('Invalid USD pending reservations');
 for(const item of Object.values(ledger.pending))if(!integer(item.inputUpperBound)||!integer(item.outputUpperBound)||item.outputUpperBound===0||!integer(item.reservedMicros)||item.reservedMicros!==price(item.inputUpperBound,item.outputUpperBound,binding.pricing))throw fail('Invalid USD reservation');
 if(ledger.approvalHistory!==undefined&&(!Array.isArray(ledger.approvalHistory)||ledger.approvalHistory.some(item=>!validApproval(item))))throw fail('Invalid USD approval history');
}

// Offline only: this function never contacts a provider or creates a ledger.
// The caller must supply the user's explicit approval, including the old cap.
export function approveUsdBudgetCap({ledgerFile,approveCapFrom,approveCapTo,approvalNote,now=Date.now}={}){
 const from=decimal(approveCapFrom,'approveCapFrom').units,unlimited=approveCapTo==='unlimited',to=unlimited?null:decimal(approveCapTo,'approveCapTo').units;
 if(!unlimited&&to<=from)throw fail('An approved USD cap must strictly increase');
 if(typeof approvalNote!=='string'||!approvalNote.trim()||Buffer.byteLength(approvalNote,'utf8')>4096)throw fail('An explicit approvalNote of at most 4096 UTF-8 bytes is required');
 const file=canonicalUsdLedger(ledgerFile);if(!fs.existsSync(file))throw fail('Cannot approve a missing USD ledger or recreate it from zero');
 const unlock=lock(file);
 try{
  const bytes=fs.readFileSync(file),ledger=JSON.parse(bytes.toString('utf8')),old=ledger.budgetBinding;
  const binding=configuration({ledgerFile:file,model:old?.model,inputUsdPerMillion:old?.pricing?.inputUsdPerMillion,outputUsdPerMillion:old?.pricing?.outputUsdPerMillion,allowedReportedModels:old?.allowedReportedModels,unlimited:old?.unlimited===true,...old?.unlimited!==true&&{maxUsd:old?.maxUsd}});
  validateLedger(ledger,binding);
  if(binding.unlimited||binding.capMicros!==from)throw fail('approveCapFrom does not match the current USD ledger cap');
  if(Object.keys(ledger.pending).length)throw fail('Cannot approve a USD ledger with pending requests');
  const approvedAt=typeof now==='function'?now():now;if(!integer(approvedAt))throw new Error('Invalid approval time');
  const approval={kind:'explicit-usd-cap-approval',oldCapMicros:from,newCapMicros:to,oldMaxUsd:from/1000000,newMaxUsd:unlimited?null:to/1000000,unlimited,approvalNote,approvedAt,previousLedgerSha256:createHash('sha256').update(bytes).digest('hex')};
  ledger.budgetBinding={...binding,unlimited,capMicros:to,maxUsd:unlimited?null:to/1000000};
  ledger.approvalHistory=[...(ledger.approvalHistory??[]),approval];ledger.updatedAt=approvedAt;write(file,ledger);
  return {budgetBinding:structuredClone(ledger.budgetBinding),approval:structuredClone(approval),estimatedUpperBoundUsd:ledger.estimatedUpperBoundMicros/1000000,usage:{...ledger.usage}};
 }finally{unlock();}
}

export function parseUsdApprovalArgs(argv){
 const names={'--ledger':'ledgerFile','--approve-cap-from':'approveCapFrom','--approve-cap-to':'approveCapTo','--approval-note':'approvalNote'},options={};
 for(let index=0;index<argv.length;index++){
  const name=argv[index];if(!names[name]||Object.hasOwn(options,names[name])||!argv[index+1]||argv[index+1].startsWith('--'))throw new Error('Unknown, duplicate, or missing USD approval argument: '+name);
  options[names[name]]=argv[++index];
 }
 for(const name of Object.values(names))if(!Object.hasOwn(options,name))throw new Error('All USD approval arguments are required');
 return options;
}

export async function withUsdBudget(options={},work){
 if(typeof work!=='function')throw new Error('USD budget callback is required');
 const requestBytesLimit=resolveUsdRequestBytesLimit(options);
 const binding=configuration(options);validateUsdBudgetBinding(options.boundState,options);
 const file=binding.ledgerFile,unlock=lock(file);
 try{
  if(options.requireExistingLedger===true&&!fs.existsSync(file))throw fail('Existing USD ledger is required; refusing to recreate it');
  const ledger=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:1,kind:KIND,budgetBinding:binding,estimatedUpperBoundMicros:0,usage:{requests:0,promptTokens:0,completionTokens:0,unknownTokens:0},pending:{},createdAt:Date.now()};
  validateLedger(ledger,binding);
  if(options.requireExactCap===true&&(binding.unlimited!==ledger.budgetBinding.unlimited||binding.capMicros!==ledger.budgetBinding.capMicros))throw fail('USD shared scope cap binding does not match the existing ledger');
  validateUsdBudgetBinding(options.boundState,options,ledger);
  if(elevated(binding,ledger.budgetBinding))throw fail('Cannot raise an existing USD ledger cap');
  ledger.budgetBinding=binding;
  // A crashed request may already have been billed. Charge its full persisted
  // reservation once; do not restore the funds on the next run.
  for(const item of Object.values(ledger.pending)){
   ledger.estimatedUpperBoundMicros=add(ledger.estimatedUpperBoundMicros,item.reservedMicros);
   ledger.usage.unknownTokens=add(ledger.usage.unknownTokens,add(item.inputUpperBound,item.outputUpperBound));
  }
  // A same-path backup can satisfy every pricing binding yet be older than
  // the run state. Check after crash recovery, before writing any ledger bytes.
  validateSavedCost(options.boundState,ledger);
  ledger.pending={};let accepting=true,stopped=null;const inFlight=new Map();
  const save=()=>{ledger.updatedAt=Date.now();try{write(file,ledger);}catch{stopped=fail('Cannot persist USD accounting; no further requests admitted');throw stopped;}};
  const reserved=()=>Object.values(ledger.pending).reduce((total,item)=>add(total,item.reservedMicros),0);
  const snapshot=()=>({kind:KIND,currency:'USD',ledgerFile:file,model:binding.model,unlimited:binding.unlimited===true,maxUsd:binding.maxUsd,requestBytesLimit,
   estimatedUpperBoundUsd:ledger.estimatedUpperBoundMicros/1000000,reservedUpperBoundUsd:reserved()/1000000,
   remainingUpperBoundUsd:binding.unlimited?null:Math.max(0,binding.capMicros-ledger.estimatedUpperBoundMicros-reserved())/1000000,
   usage:{...ledger.usage},budgetBinding:structuredClone(binding),stopped:stopped?.code??null});
  const estimateRequest=bodyString=>{
    // Deliberately do not inspect credentials, headers, URLs, or provider error
    // text. Only JSON request data needed for the reservation is inspected.
    if(typeof bodyString!=='string')throw fail('USD wrapper requires a JSON string body');
    const requestBytes=Buffer.byteLength(bodyString,'utf8');
    if(requestBytes>requestBytesLimit)throw fail('USD wrapper limits request JSON to '+requestBytesLimit+' UTF-8 bytes');
    let body;try{body=JSON.parse(bodyString);}catch{throw fail('USD wrapper requires valid JSON');}
    if(body?.model!==binding.model)throw fail('Request model differs from the bound USD price model');
    if(body.stream||!Array.isArray(body.messages)||body.messages.length===0)throw fail('USD wrapper requires non-streaming chat messages');
    if(Object.hasOwn(body,'service_tier')&&body.service_tier!=='default')throw fail('USD wrapper permits only the default service_tier');
    if(Object.hasOwn(body,'prompt_cache_retention')||Object.hasOwn(body,'cache_retention'))throw fail('USD wrapper does not permit cache retention overrides');
    if(!integer(body.max_completion_tokens)||body.max_completion_tokens<1||Object.hasOwn(body,'max_tokens'))throw fail('A positive max_completion_tokens, without max_tokens, is required');
    const inputUpperBound=add(requestBytes,add(1024,body.messages.length*32)),outputUpperBound=body.max_completion_tokens;
    const reservedMicros=price(inputUpperBound,outputUpperBound,binding.pricing);
    return {inputUpperBound,outputUpperBound,reservedUpperBoundUsd:reservedMicros/1000000};
  };
  const guard={snapshot,estimateRequest,
   async waitForCapacity(bodyString){
    const estimate=estimateRequest(bodyString),required=price(estimate.inputUpperBound,estimate.outputUpperBound,binding.pricing);
    while(true){
     if(!accepting)throw fail('USD budget scope is closed');if(stopped)throw stopped;
     if(binding.unlimited)return estimate;
     // Settled cost cannot decrease. Only pending reservations may release
     // capacity; never wait if the request already exceeds the total remainder.
     if(add(ledger.estimatedUpperBoundMicros,required)>binding.capMicros)throw fail('USD budget cannot reserve this request','USD_BUDGET_EXHAUSTED');
     if(add(add(ledger.estimatedUpperBoundMicros,reserved()),required)<=binding.capMicros)return estimate;
     const pending=[...inFlight.values()].map(item=>item.promise);
     if(pending.length===0)throw fail('USD budget cannot reserve this request','USD_BUDGET_EXHAUSTED');
     await Promise.race(pending);
    }
   },
   wrapFetch(fetchImplementation,{onRequest}={}){
   if(typeof fetchImplementation!=='function'||(onRequest!==undefined&&typeof onRequest!=='function'))throw new Error('Invalid USD fetch wrapper');
   return async(input,init={})=>{
    if(!accepting)throw fail('USD budget scope is closed');if(stopped)throw stopped;
    const {inputUpperBound,outputUpperBound}=estimateRequest(init.body),reservedMicros=price(inputUpperBound,outputUpperBound,binding.pricing);
    if(!binding.unlimited&&add(add(ledger.estimatedUpperBoundMicros,reserved()),reservedMicros)>binding.capMicros)throw fail('USD budget cannot reserve this request');
    const id=randomUUID(),request=add(ledger.usage.requests,1),startedAt=Date.now();
    ledger.pending[id]={inputUpperBound,outputUpperBound,reservedMicros,at:startedAt};ledger.usage.requests=request;save();
    const completion=Promise.withResolvers();inFlight.set(id,completion);
    let response,payload,transportFailed=false,transportCode=null,cost=reservedMicros,usage=null,requestError=null;
    try{
     try{response=await fetchImplementation(input,init);}catch(error){transportFailed=true;const known=new Set(['ECONNRESET','ETIMEDOUT','ENETUNREACH','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','TimeoutError','AbortError']);const candidate=error?.cause?.code??error?.code??error?.name;if(known.has(candidate))transportCode=candidate;}
     if(response){try{payload=await response.clone().json();}catch{/* Unknown usage retains the complete reservation. */}}
     const reportedModel=typeof payload?.model==='string'?payload.model:null;
     const modelMismatch=response?.ok&&!binding.allowedReportedModels.includes(reportedModel);
     const prompt=token(payload?.usage?.prompt_tokens),output=token(payload?.usage?.completion_tokens),total=token(payload?.usage?.total_tokens);
     let unknown=add(inputUpperBound,outputUpperBound);
     if(!modelMismatch&&prompt!==null&&output!==null&&(total===null||total>=add(prompt,output))){
      unknown=total===null?0:total-prompt-output;
      cost=price(prompt,output,binding.pricing);
      if(unknown)cost=add(cost,price(unknown,0,{inputRateUnits:Math.max(binding.pricing.inputRateUnits,binding.pricing.outputRateUnits),outputRateUnits:0}));
      usage={promptTokens:prompt,completionTokens:output,totalTokens:total??add(prompt,output)};
      ledger.usage.promptTokens=add(ledger.usage.promptTokens,prompt);ledger.usage.completionTokens=add(ledger.usage.completionTokens,output);
     }
     ledger.usage.unknownTokens=add(ledger.usage.unknownTokens,unknown);
     ledger.estimatedUpperBoundMicros=add(ledger.estimatedUpperBoundMicros,cost);delete ledger.pending[id];save();
     if(modelMismatch)requestError=stopped=fail('Unexpected reported model; full USD reservation retained','OPENAI_MODEL_MISMATCH');
     else if(cost>reservedMicros)requestError=stopped=fail('Reported usage exceeded the USD reservation; no further requests admitted','OPENAI_USAGE_EXCEEDED');
     else if([400,401,402,429].includes(response?.status)){const reported=payload?.error?.code,knownCode=typeof reported==='string'&&new Set(['insufficient_quota','rate_limit_exceeded','invalid_api_key','invalid_json_schema','model_not_found','context_length_exceeded']).has(reported)?reported:null;requestError=stopped=Object.assign(fail('OpenAI request stopped with HTTP '+response.status+(knownCode?' ('+knownCode+')':''),'OPENAI_HTTP_'+response.status),{providerErrorCode:knownCode});}
     else if(transportFailed)requestError=Object.assign(new Error('OpenAI transport failed; full USD reservation retained'+(transportCode?' ('+transportCode+')':'')),{code:'OPENAI_TRANSPORT_ERROR',transportCode});
     if(onRequest)await onRequest({event:'model_request',request,model:binding.model,reportedModel:reportedModel&&binding.allowedReportedModels.includes(reportedModel)?reportedModel:null,status:response?.status??null,providerErrorCode:requestError?.providerErrorCode??null,transportCode,durationMs:Date.now()-startedAt,usage,costEstimate:snapshot()});
     if(requestError)throw requestError;
     return response;
    }catch(error){if(Object.hasOwn(ledger.pending,id))stopped=fail('USD request settlement failed; pending reservation retained');throw error;}
    finally{inFlight.delete(id);completion.resolve();}
   };
  }};
  continuations.set(guard,nextOptions=>{
   if(!accepting)throw fail('USD budget scope is closed');if(stopped)throw stopped;
   if(resolveUsdRequestBytesLimit(nextOptions)!==requestBytesLimit)throw fail('USD continuation request byte limit changed');
   const next=configuration(nextOptions);
   if(!sameTerms(binding,next)||binding.unlimited!==next.unlimited||binding.capMicros!==next.capMicros)throw fail('USD continuation scope changed (ledger, model, rates, allowlist, or cap)');
   validateUsdBudgetBinding(nextOptions.boundState,nextOptions,ledger);validateSavedCost(nextOptions.boundState,ledger);
  });
  save();try{return await work(guard);}finally{accepting=false;await Promise.allSettled([...inFlight.values()].map(item=>item.promise));}
 }finally{unlock();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(approveUsdBudgetCap(parseUsdApprovalArgs(process.argv.slice(2)))));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
