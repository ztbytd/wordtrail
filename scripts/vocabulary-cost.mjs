// Conservative accounting for an explicitly enabled, shared CNY cap. This is
// an estimated upper bound, never a provider invoice or account-balance query.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const SCALE=1000000;
export const FLASH_COST_PRICING=Object.freeze({model:'deepseek-flash',currency:'CNY',inputCnyPerMillion:2,outputCnyPerMillion:8,unknownCnyPerMillion:8,cacheDiscountApplied:false,verifiedAt:'2026-12-03',source:'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'});
const integer=value=>Number.isSafeInteger(value)&&value>=0;
const tokens=value=>value!==null&&value!==undefined&&value!==''&&integer(Number(value))?Number(value):null;
const atomic=(file,value)=>{const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2)+'\n');fs.renameSync(tmp,file);};
const budgetError=message=>Object.assign(new Error(message),{budget:true,fatal:true});
export function canonicalCostLedger(file){
 const absolute=path.resolve(file);let ancestor=absolute;
 while(!fs.existsSync(ancestor)){const parent=path.dirname(ancestor);if(parent===ancestor)throw new Error('费用账本路径无效');ancestor=parent;}
 return path.join(fs.realpathSync(ancestor),path.relative(ancestor,absolute));
}
export function validateCostBinding(state,{costLedger,maxCostCny}={}){
 const binding=state?.costBudget??(state?.costEstimate?.ledger?{ledger:state.costEstimate.ledger,approvedCapCny:state.costEstimate.capCny}:null);
 if(!binding)return;
 if(typeof binding.ledger!=='string'||binding.approvedCapCny===undefined)throw new Error('已绑定费用预算的状态格式无效');
 if(!costLedger||maxCostCny===undefined)throw new Error('该状态已绑定费用预算，续跑必须显式提供原--cost-ledger和--max-cost-cny');
 if(canonicalCostLedger(costLedger)!==canonicalCostLedger(binding.ledger))throw new Error('不能更换该状态绑定的费用账本');
 if(costCapMicros(maxCostCny)>costCapMicros(binding.approvedCapCny))throw new Error('不能提高该状态已批准的费用上限');
 if(!fs.existsSync(binding.ledger))throw new Error('绑定的费用账本缺失，拒绝从零重建');
}
export function costCapMicros(value){
 const text=String(value??'');if(!/^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(text))throw new Error('maxCostCny 必须为正数，最多6位小数');
 const [whole,fraction='']=text.split('.'),amount=Number(BigInt(whole)*BigInt(SCALE)+BigInt(fraction.padEnd(6,'0')));
 if(!Number.isSafeInteger(amount)||amount<=0)throw new Error('maxCostCny 超出有效金额范围');return amount;
}
function lockLedger(file){
 const lock=file+'.lock';fs.mkdirSync(path.dirname(file),{recursive:true});
 let descriptor;
 try{descriptor=fs.openSync(lock,'wx');fs.writeFileSync(descriptor,JSON.stringify({pid:process.pid,at:Date.now()}));}
 catch(error){if(descriptor!==undefined){fs.closeSync(descriptor);fs.unlinkSync(lock);}if(error.code==='EEXIST')throw new Error('费用账本已有运行中的任务，拒绝并发使用：'+file);throw error;}
 return ()=>{fs.closeSync(descriptor);fs.unlinkSync(lock);};
}
function validateLedger(ledger){
 if(ledger?.schema!==1||ledger.kind!=='estimated-upper-bound-not-actual-bill'||!integer(ledger.capMicros)||ledger.capMicros===0||!integer(ledger.estimatedUpperBoundMicros)||JSON.stringify(ledger.pricing)!==JSON.stringify(FLASH_COST_PRICING))throw new Error('费用账本格式或价格模型不匹配');
 for(const field of ['requests','promptTokens','completionTokens','unknownTokens'])if(!integer(ledger.usage?.[field]))throw new Error('费用账本用量无效');
 if(!ledger.pending||typeof ledger.pending!=='object'||Array.isArray(ledger.pending))throw new Error('费用账本预留无效');
 for(const pending of Object.values(ledger.pending))if(!integer(pending.inputUpperBound)||!integer(pending.outputUpperBound)||!integer(pending.reservedMicros)||pending.reservedMicros!==(pending.inputUpperBound+pending.outputUpperBound)*8)throw new Error('费用账本预留金额无效');
}

export async function withCostLedger({costLedger,maxCostCny,model='deepseek-flash',reviewModel=model,boundState}={},work){
 if(!costLedger||maxCostCny===undefined)throw new Error('CNY预算需同时显式提供--max-cost-cny和--cost-ledger');
 if(model!=='deepseek-flash'||reviewModel!=='deepseek-flash')throw new Error('CNY预算价格模型仅支持draft/review均为deepseek-flash');
 validateCostBinding(boundState,{costLedger,maxCostCny});
 const capMicros=costCapMicros(maxCostCny),file=canonicalCostLedger(costLedger),unlock=lockLedger(file);
 try{
  const ledger=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{schema:1,kind:'estimated-upper-bound-not-actual-bill',capMicros,pricing:{...FLASH_COST_PRICING},estimatedUpperBoundMicros:0,usage:{requests:0,promptTokens:0,completionTokens:0,unknownTokens:0},pending:{},createdAt:Date.now()};
  validateLedger(ledger);
  if(capMicros>ledger.capMicros)throw new Error('不能提高已有费用账本上限：当前为'+ledger.capMicros/SCALE+'元');
  ledger.capMicros=capMicros;
  // A request can have been billed after the process died but before usage
  // reached disk. Keep its entire reservation as unknown, at the high rate.
  for(const pending of Object.values(ledger.pending)){ledger.estimatedUpperBoundMicros+=pending.reservedMicros;ledger.usage.unknownTokens+=pending.inputUpperBound+pending.outputUpperBound;}
  ledger.pending={};
  const inFlight=new Map(),save=()=>{ledger.updatedAt=Date.now();atomic(file,ledger);};
  const finish=id=>{const task=inFlight.get(id);inFlight.delete(id);task?.resolve();};
  const snapshot=()=>{const reserved=Object.values(ledger.pending).reduce((sum,item)=>sum+item.reservedMicros,0);return {kind:ledger.kind,ledger:file,model:FLASH_COST_PRICING.model,capCny:ledger.capMicros/SCALE,estimatedUpperBoundCny:ledger.estimatedUpperBoundMicros/SCALE,reservedUpperBoundCny:reserved/SCALE,remainingUpperBoundCny:Math.max(0,ledger.capMicros-ledger.estimatedUpperBoundMicros-reserved)/SCALE,pricing:{...FLASH_COST_PRICING}};};
  const guard={snapshot,
   reserve({model,inputUpperBound,outputUpperBound}){
    if(model!=='deepseek-flash')throw budgetError('费用预算价格模型仅支持deepseek-flash');
    if(!integer(inputUpperBound)||!integer(outputUpperBound)||outputUpperBound<1)throw new Error('费用预算请求预留无效');
    // Reserve the worst unknown-usage outcome too, so a lost usage response
    // cannot push a request admitted at 2/8 above the approved ceiling.
    const reservedMicros=(inputUpperBound+outputUpperBound)*8;if(!integer(reservedMicros))throw new Error('费用预算请求预留超出范围');
    const pending=Object.values(ledger.pending).reduce((sum,item)=>sum+item.reservedMicros,0);
    if(ledger.estimatedUpperBoundMicros+pending+reservedMicros>ledger.capMicros)throw budgetError('人民币费用预算不足：剩余估计上界'+snapshot().remainingUpperBoundCny+'元');
    const id=randomUUID();ledger.pending[id]={inputUpperBound,outputUpperBound,reservedMicros,at:Date.now()};ledger.usage.requests++;save();inFlight.set(id,Promise.withResolvers());return id;
   },
   cancel(id){try{if(!Object.hasOwn(ledger.pending,id))throw new Error('费用账本预留不存在');delete ledger.pending[id];save();}finally{finish(id);}},
   settle(id,usage,reportedModel){
    try{const pending=ledger.pending[id];if(!pending)throw new Error('费用账本预留不存在');
    const prompt=tokens(usage?.prompt_tokens),completion=tokens(usage?.completion_tokens),total=tokens(usage?.total_tokens);
    let cost,unknown=0;
    if(reportedModel&&reportedModel!=='deepseek-flash'){unknown=pending.inputUpperBound+pending.outputUpperBound;cost=pending.reservedMicros;}
    else if(prompt!==null&&completion!==null){unknown=Math.max(0,(total??0)-prompt-completion);cost=prompt*2+completion*8+unknown*8;ledger.usage.promptTokens+=prompt;ledger.usage.completionTokens+=completion;}
    else{unknown=total??pending.inputUpperBound+pending.outputUpperBound;cost=unknown*8;}
    ledger.usage.unknownTokens+=unknown;ledger.estimatedUpperBoundMicros+=cost;delete ledger.pending[id];save();
    if(reportedModel&&reportedModel!=='deepseek-flash')throw budgetError('费用预算收到不同模型的usage，已停止：'+reportedModel);
    if(cost>pending.reservedMicros)throw budgetError('费用预算usage超过预留上界，已停止后续请求');
    return snapshot();}finally{finish(id);}
   }
  };
  save();try{return await work(guard);}finally{await Promise.allSettled([...inFlight.values()].map(task=>task.promise));}
 }finally{unlock();}
}
