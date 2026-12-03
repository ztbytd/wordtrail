// Caller-supplied, verified prices. This ledger records a conservative USD
// estimate, never an invoice, provider balance, or a cached-input discount.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const SCALE=1000000n;
const KIND='estimated-upper-bound-not-actual-bill';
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
 const ledgerFile=canonicalUsdLedger(options.ledgerFile),capMicros=decimal(options.maxUsd,'maxUsd').units;
 return {schema:1,currency:'USD',ledgerFile,ledgerPath:ledgerFile,model,
  pricing:{inputUsdPerMillion:input.text,outputUsdPerMillion:output.text,inputRateUnits:input.units,outputRateUnits:output.units,cacheDiscountApplied:false},
  rates:{inputUsdPerMillion:input.units/1000000,outputUsdPerMillion:output.units/1000000},
  capMicros,maxUsd:capMicros/1000000,allowedReportedModels:[...new Set([model,...allowedReportedModels])].sort()};
}
const sameTerms=(a,b)=>a?.schema===b.schema&&a.currency===b.currency&&a.ledgerFile===b.ledgerFile&&a.ledgerPath===b.ledgerPath&&a.maxUsd===a.capMicros/1000000&&a.model===b.model&&JSON.stringify(a.pricing)===JSON.stringify(b.pricing)&&JSON.stringify(a.rates)===JSON.stringify(b.rates)&&JSON.stringify(a.allowedReportedModels)===JSON.stringify(b.allowedReportedModels);
// Pass the saved snapshot (or its budgetBinding) when resuming a caller's run.
// This prevents replacing a bound ledger with a new zero-cost file.
export function validateUsdBudgetBinding(boundState,options){
 const binding=boundState?.costBudget??boundState?.budgetBinding??boundState;
 if(binding===undefined||binding===null)return;
 const next=configuration(options);
 if(!sameTerms(binding,next)||!integer(binding.capMicros)||binding.capMicros===0)throw fail('USD run binding changed (ledger, model, rates, or model allowlist)');
 if(next.capMicros>binding.capMicros)throw fail('Cannot raise the bound USD cap');
 if(!fs.existsSync(next.ledgerFile))throw fail('Bound USD ledger is missing; refusing to recreate it');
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
function validateLedger(ledger,binding){
 if(ledger?.schema!==1||ledger.kind!==KIND||!sameTerms(ledger.budgetBinding,binding)||!integer(ledger.budgetBinding.capMicros)||ledger.budgetBinding.capMicros===0||!integer(ledger.estimatedUpperBoundMicros))throw fail('USD ledger format, path, or pricing binding does not match');
 for(const key of ['requests','promptTokens','completionTokens','unknownTokens'])if(!integer(ledger.usage?.[key]))throw fail('Invalid USD ledger usage');
 if(!ledger.pending||typeof ledger.pending!=='object'||Array.isArray(ledger.pending))throw fail('Invalid USD pending reservations');
 for(const item of Object.values(ledger.pending))if(!integer(item.inputUpperBound)||!integer(item.outputUpperBound)||item.outputUpperBound===0||!integer(item.reservedMicros)||item.reservedMicros!==price(item.inputUpperBound,item.outputUpperBound,binding.pricing))throw fail('Invalid USD reservation');
}

export async function withUsdBudget(options={},work){
 if(typeof work!=='function')throw new Error('USD budget callback is required');
 const binding=configuration(options);validateUsdBudgetBinding(options.boundState,options);
 const file=binding.ledgerFile,unlock=lock(file);
 try{
  const ledger=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:1,kind:KIND,budgetBinding:binding,estimatedUpperBoundMicros:0,usage:{requests:0,promptTokens:0,completionTokens:0,unknownTokens:0},pending:{},createdAt:Date.now()};
  validateLedger(ledger,binding);
  if(binding.capMicros>ledger.budgetBinding.capMicros)throw fail('Cannot raise an existing USD ledger cap');
  ledger.budgetBinding=binding;
  // A crashed request may already have been billed. Charge its full persisted
  // reservation once; do not restore the funds on the next run.
  for(const item of Object.values(ledger.pending)){
   ledger.estimatedUpperBoundMicros=add(ledger.estimatedUpperBoundMicros,item.reservedMicros);
   ledger.usage.unknownTokens=add(ledger.usage.unknownTokens,add(item.inputUpperBound,item.outputUpperBound));
  }
  // A same-path backup can satisfy every pricing binding yet be older than
  // the run state. Check after crash recovery, before writing any ledger bytes.
  const savedEstimate=options.boundState?.costEstimate;
  const savedUsd=savedEstimate&&Object.hasOwn(savedEstimate,'estimatedUpperBoundUsd')?savedEstimate.estimatedUpperBoundUsd:options.boundState?.estimatedUpperBoundUsd;
  if(savedUsd!==undefined&&ledger.estimatedUpperBoundMicros<decimal(savedUsd,'Saved USD cost estimate',true).units)throw fail('USD ledger cost is behind the saved run estimate; refusing cost rollback');
  ledger.pending={};let accepting=true,stopped=null;const inFlight=new Map();
  const save=()=>{ledger.updatedAt=Date.now();try{write(file,ledger);}catch{stopped=fail('Cannot persist USD accounting; no further requests admitted');throw stopped;}};
  const reserved=()=>Object.values(ledger.pending).reduce((total,item)=>add(total,item.reservedMicros),0);
  const snapshot=()=>({kind:KIND,currency:'USD',ledgerFile:file,model:binding.model,maxUsd:binding.capMicros/1000000,
   estimatedUpperBoundUsd:ledger.estimatedUpperBoundMicros/1000000,reservedUpperBoundUsd:reserved()/1000000,
   remainingUpperBoundUsd:Math.max(0,binding.capMicros-ledger.estimatedUpperBoundMicros-reserved())/1000000,
   usage:{...ledger.usage},budgetBinding:structuredClone(binding),stopped:stopped?.code??null});
  const estimateRequest=bodyString=>{
    // Deliberately do not inspect credentials, headers, URLs, or provider error
    // text. Only JSON request data needed for the reservation is inspected.
    if(typeof bodyString!=='string')throw fail('USD wrapper requires a JSON string body');
    const requestBytes=Buffer.byteLength(bodyString,'utf8');
    if(requestBytes>60000)throw fail('USD wrapper limits request JSON to 60000 UTF-8 bytes');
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
    if(add(add(ledger.estimatedUpperBoundMicros,reserved()),reservedMicros)>binding.capMicros)throw fail('USD budget cannot reserve this request');
    const id=randomUUID(),request=add(ledger.usage.requests,1),startedAt=Date.now();
    ledger.pending[id]={inputUpperBound,outputUpperBound,reservedMicros,at:startedAt};ledger.usage.requests=request;save();
    const completion=Promise.withResolvers();inFlight.set(id,completion);
    let response,payload,transportFailed=false,cost=reservedMicros,usage=null,requestError=null;
    try{
     try{response=await fetchImplementation(input,init);}catch{transportFailed=true;}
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
     else if([400,401,402,429].includes(response?.status))requestError=stopped=fail('OpenAI request stopped with HTTP '+response.status,'OPENAI_HTTP_'+response.status);
     else if(transportFailed)requestError=Object.assign(new Error('OpenAI transport failed; full USD reservation retained'),{code:'OPENAI_TRANSPORT_ERROR'});
     if(onRequest)await onRequest({event:'model_request',request,model:binding.model,reportedModel:reportedModel&&binding.allowedReportedModels.includes(reportedModel)?reportedModel:null,status:response?.status??null,durationMs:Date.now()-startedAt,usage,costEstimate:snapshot()});
     if(requestError)throw requestError;
     return response;
    }catch(error){if(Object.hasOwn(ledger.pending,id))stopped=fail('USD request settlement failed; pending reservation retained');throw error;}
    finally{inFlight.delete(id);completion.resolve();}
   };
  }};
  save();try{return await work(guard);}finally{accepting=false;await Promise.allSettled([...inFlight.values()].map(item=>item.promise));}
 }finally{unlock();}
}
