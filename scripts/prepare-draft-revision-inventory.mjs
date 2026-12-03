// Offline inventory and draft merge planning only. Never applies or publishes.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';
import {planDraftRevisions} from './merge-vocabulary-draft-revisions.mjs';
import {prepareSecondaryCloseout,secondaryFingerprint,metadataPipelineHash} from './prepare-secondary-closeout.mjs';
import {savedGenerationEntries} from './prepare-vocabulary-closeout.mjs';
import {createQualityAdapter} from './vocabulary-quality-protocol.mjs';
import {createReferenceQualityAdapter} from './generate-vocabulary-reference-quality.mjs';

const PROJECT=fileURLToPath(new URL('../',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const objectHash=value=>sha(JSON.stringify(value));
const clone=value=>structuredClone(value),list=value=>Array.isArray(value)?value:[];
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const identity=['id','word','version','kind','caseSensitive','variants'];
const allowed={entry:['id','word','status','version','kind','caseSensitive','variants','phonetic','forms','retired','senses'],sense:['id','pos','meaning','contexts','distractors','collocations','phonetic'],context:['cloze','translation','level']};
const only=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
function draftErrors(entry){
 const errors=validateEntries([entry]);if(entry?.status!=='draft')errors.push('not-draft');
 if(!only(entry,allowed.entry)||entry.senses?.some(s=>!only(s,allowed.sense)||s.contexts?.some(c=>!only(c,allowed.context))))errors.push('non-content-metadata');
 return errors;
}
function identityErrors(before,after){
 if(!before)return ['missing-original-entry'];
 return [...identity.filter(key=>!equal(before[key],after[key])).map(key=>'identity-change:'+key),...(!equal(list(before.senses).map(s=>s.id),list(after.senses).map(s=>s.id))?['identity-change:sense-ids']:[])];
}
const priority={generic:1,manual:2,common:3};
const selectable=c=>['accepted','manual-proposal'].includes(c.acceptance)&&!list(c.targetErrors).length;
const commonMatch=(entry,target,equivalences=[],candidate)=>{
 if(entry.word!==target.word||entry.senses?.length!==1||entry.senses[0].pos!==target.pos)return false;
 if(entry.senses[0].meaning===target.meaning)return true;
 return equivalences.some(row=>row.verified===true&&row.id===target.id&&row.targetHash===objectHash(target)&&row.entryHash===entryHash(entry)&&row.expected?.pos===target.pos&&row.expected?.meaning===target.meaning&&row.actual?.pos===entry.senses[0].pos&&row.actual?.meaning===entry.senses[0].meaning&&row.sourceState?.sha256===candidate?.evidence?.state?.sha256&&row.sourceState?.file===candidate?.evidence?.state?.file);
};

/** Pure planner. Evidence is verified by main; callers of this pure API must supply evidenceErrors. */
export function planRevisionInventory({canonicalEntries=[],protectedIds=[],candidates=[],commonTargets=[],commonMeaningEquivalences=[]}={}){
 const protectedSet=new Set(protectedIds),owners=new Map(),targets=new Map(commonTargets.map(t=>[t.id,t]));
 for(const row of canonicalEntries){const id=row.entry?.id;if(!owners.has(id))owners.set(id,[]);owners.get(id).push(row);}
 const grouped=new Map();for(const [index,raw]of candidates.entries()){
  const c={...clone(raw),candidateKey:raw.candidateKey??'candidate:'+index,entryHash:entryHash(raw.entry),evidenceErrors:[...list(raw.evidenceErrors)],targetErrors:[]};
  c.evidenceErrors.push(...draftErrors(c.entry));
  if(raw.entryHash!==undefined&&raw.entryHash!==c.entryHash)c.evidenceErrors.push('candidate-entry-hash-mismatch');
  if(!Object.hasOwn(priority,c.priority))c.evidenceErrors.push('unknown-priority');
  if(c.parentHash!==null&&!hex(c.parentHash))c.evidenceErrors.push('missing-parent-hash');
  if(c.parentHash!==null){if(!c.originalEntry||entryHash(c.originalEntry)!==c.parentHash)c.evidenceErrors.push('original-entry-hash-mismatch');c.evidenceErrors.push(...identityErrors(c.originalEntry,c.entry));}
  if(c.parentHash===null&&(!c.sourceEvidence||!hex(c.sourceEvidence.sha256)||c.sourceEvidence.entryHash!==c.entryHash))c.evidenceErrors.push('missing-independent-insertion-evidence');
  // Target labels constrain endpoint eligibility and priority, not a proven
  // originalHash -> entryHash edge. A later correct accepted repair may need it.
  if(c.priority==='common'&&(!targets.has(c.entry.id)||!commonMatch(c.entry,targets.get(c.entry.id),commonMeaningEquivalences,c))){c.targetErrors.push('common-target-mismatch');c.declaredPriority=c.priority;c.priority='generic';}
  if(!grouped.has(c.entry.id))grouped.set(c.entry.id,[]);grouped.get(c.entry.id).push(c);
 }
 const rows=[],selections=[];
 for(const [id,all]of [...grouped].sort(([a],[b])=>a.localeCompare(b))){
  const owner=owners.get(id)||[],current=owner[0]?.entry,rootHash=current?entryHash(current):null;
  const row={id,canonical:owner.map(o=>({file:o.file,fileSha256:o.fileSha256,entryHash:entryHash(o.entry)})),commonTarget:targets.has(id)?{pos:targets.get(id).pos,meaning:targets.get(id).meaning}:null,candidates:all.map(c=>({candidateKey:c.candidateKey,entryHash:c.entryHash,parentHash:c.parentHash,priority:c.priority,...c.declaredPriority&&{declaredPriority:c.declaredPriority},acceptance:c.acceptance,evidenceErrors:c.evidenceErrors,targetErrors:c.targetErrors,evidence:c.evidence,sourceEvidence:c.sourceEvidence??null})),status:null};
  const protect=[id,...list(current?.senses).map(s=>s.id),...all.flatMap(c=>list(c.entry.senses).map(s=>s.id))].filter(value=>protectedSet.has(value));
  if(protect.length){row.status='protected';row.protectedIds=[...new Set(protect)];rows.push(row);continue;}
  if(owner.length>1){row.status='conflict';row.reason='multiple-canonical-owners';rows.push(row);continue;}
  if(current&&draftErrors(current).length){row.status='conflict';row.reason='canonical-not-valid-draft';rows.push(row);continue;}
  // Failed or unreviewed B may prove lineage A->B->D; only accepted/manual D can be selected.
  const eligible=all.filter(c=>['accepted','manual-proposal','rejected','reviewIncomplete'].includes(c.acceptance)&&!c.evidenceErrors.length);
  const currentCommon=targets.has(id)&&current?eligible.filter(c=>c.priority==='common'&&c.acceptance==='accepted'&&c.entryHash===rootHash&&commonMatch(current,targets.get(id),commonMeaningEquivalences,c)):[];
  if(current&&eligible.some(c=>selectable(c)&&c.parentHash===null&&c.entryHash!==rootHash)){row.status='conflict';row.reason='generated-candidate-has-existing-canonical-without-revision-edge';rows.push(row);continue;}
  // Edges are hash-bound, never ordered by file name or timestamp. Record all strongest paths.
  const reached=new Map([[rootHash,{rank:0,paths:[[]]}]]);let changed=true;
  for(let pass=0;changed&&pass<=eligible.length;pass++){
   changed=false;for(const c of eligible){
    const parent=reached.get(c.parentHash);if(!parent||c.entryHash===c.parentHash||c.entryHash===rootHash)continue;
    if(current&&identityErrors(current,c.entry).length)continue;
    const rank=Math.max(parent.rank,priority[c.priority]),paths=parent.paths.filter(p=>!p.some(edge=>edge.entryHash===c.entryHash)).map(p=>[...p,c]);if(!paths.length)continue;
    const prior=reached.get(c.entryHash);if(!prior||rank>prior.rank){reached.set(c.entryHash,{rank,paths});changed=true;}
    else if(rank===prior.rank)for(const candidatePath of paths)if(!prior.paths.some(p=>equal(p.map(x=>x.candidateKey),candidatePath.map(x=>x.candidateKey))))prior.paths.push(candidatePath);
   }
  }
  const reachable=[...reached].filter(([hash,value])=>hash!==rootHash&&value.paths.some(p=>p.length));
  row.unreachable=eligible.filter(c=>!reached.has(c.entryHash)).map(c=>({candidateKey:c.candidateKey,parentHash:c.parentHash,entryHash:c.entryHash}));
  // A later accepted review B->B validates exactly the already-reachable B.
  // It adds acceptance evidence only; it cannot create reachability or rank.
  let possible=reachable.map(([hash,v])=>{
   const acceptedPaths=v.paths.filter(p=>selectable(p.at(-1))),acceptanceEvidence=eligible.filter(c=>c.acceptance==='accepted'&&selectable(c)&&c.parentHash===hash&&c.entryHash===hash);
   return [hash,{...v,paths:acceptedPaths.length?acceptedPaths:acceptanceEvidence.length?v.paths:[],acceptanceEvidence}];
  }).filter(([,v])=>v.paths.length);
  if(targets.has(id))possible=possible.filter(([,v])=>v.rank===priority.common&&commonMatch(v.paths[0].at(-1).entry,targets.get(id),commonMeaningEquivalences,v.paths[0].at(-1)));
  if(!possible.length&&currentCommon.length){row.status='already-current-common';row.selectedHash=rootHash;row.priority='common';row.acceptanceEvidence=currentCommon.map(c=>({candidateKey:c.candidateKey,entryHash:c.entryHash,evidence:c.evidence}));rows.push(row);continue;}
  if(!possible.length){row.status=targets.has(id)?'awaiting-common-revision':all.some(c=>c.evidenceErrors.length)?'evidence-unassessed':'no-accepted-revision';rows.push(row);continue;}
  const maxRank=Math.max(...possible.map(([,v])=>v.rank));possible=possible.filter(([,v])=>v.rank===maxRank);
  if(maxRank<priority.manual&&all.some(c=>c.priority==='manual'&&c.evidenceErrors.length)){row.status='awaiting-manual-evidence';rows.push(row);continue;}
  // An ancestor is superseded only by an actual, equally preferred descendant chain.
  const leaves=possible.filter(([hash])=>!possible.some(([other,v])=>other!==hash&&v.paths.some(p=>p.slice(0,-1).some(c=>c.entryHash===hash))));
  if(leaves.length!==1){row.status='conflict';row.reason='competing-hash-branches';row.competingHashes=leaves.map(([hash])=>hash);rows.push(row);continue;}
  const [hash,node]=leaves[0],chain=node.paths[0],selected=chain.at(-1);
  row.status='proposed-draft-change';row.selectedHash=hash;row.priority=Object.keys(priority).find(k=>priority[k]===node.rank);
  row.chain=chain.map(c=>({candidateKey:c.candidateKey,from:c.parentHash,to:c.entryHash,acceptance:c.acceptance,evidence:c.evidence}));
  if(node.acceptanceEvidence.length)row.acceptanceEvidence=node.acceptanceEvidence.map(c=>({candidateKey:c.candidateKey,entryHash:c.entryHash,evidence:c.evidence}));
  row.alternativeEquivalentChains=node.paths.length;row.supersededHashes=reachable.map(([h])=>h).filter(h=>h!==hash);
  selections.push({id,entry:clone(selected.entry),originalEntryHash:rootHash,newEntryHash:hash,expectedAbsent:!current,targetFile:owner[0]?.file,sourceEvidence:!current?chain[0].sourceEvidence:null,chain:row.chain});rows.push(row);
 }
 const count=key=>rows.filter(r=>r.status===key).length;
 return {schema:1,kind:'offline-draft-revision-inventory',humanReviewed:false,publicationApproved:false,applied:false,policy:{selection:'explicit common targets > frozen manual proposals > generic revisions; descendants require exact hash edges; equal-priority branches conflict',acceptance:'Only accepted or frozen-manual endpoints; rejected/reviewIncomplete intermediate versions prove lineage only. Machine acceptance and agent proposals are never human review.',noTimestampSelection:true},counts:{entries:rows.length,candidates:candidates.length,accepted:candidates.filter(c=>c.acceptance==='accepted').length,rejected:candidates.filter(c=>c.acceptance==='rejected').length,reviewIncomplete:candidates.filter(c=>c.acceptance==='reviewIncomplete').length,manualProposals:candidates.filter(c=>c.acceptance==='manual-proposal').length,proposedChanges:selections.length,conflicts:count('conflict'),protected:count('protected'),alreadyCurrentCommon:count('already-current-common'),awaitingCommon:count('awaiting-common-revision'),awaitingManual:count('awaiting-manual-evidence'),evidenceUnassessed:count('evidence-unassessed')},entries:rows,selections};
}

export const SECONDARY_QUEUE_FILES={
 'editorial-nva':'.local/vocabulary-openai/editorial-nva-20261203.json','legacy-repair':'.local/vocabulary-openai/full-20261203/plan/repair.json','numbered-common':'.local/vocabulary-openai/editorial-numbered-common-20261203.json','functional':'.local/vocabulary-openai/reference-stage-plan.json','dictionary-gaps':'.local/vocabulary-openai/dictionary-gap-stage.json','source-anomaly':'.local/vocabulary-openai/source-anomaly-stage.json','x-ray':'.local/vocabulary-openai/xray-stage.json','printed-extra':'.local/vocabulary-openai/printed-extra-stage.json','primary-generation-gaps':'.local/vocabulary-openai/primary-closeout-final/generationMissing.json','primary-review-gaps':'.local/vocabulary-openai/primary-closeout-final/reviewExisting.json','primary-qa-repair':'.local/vocabulary-openai/primary-closeout-final/repairExisting.json','common-nva-generate':'.local/vocabulary-openai/common-priority-final/nvaGenerate.json','common-nva-repair':'.local/vocabulary-openai/common-priority-final/nvaRepair.json','common-reference-generate':'.local/vocabulary-openai/common-priority-final/referenceGenerate.json','common-reference-repair':'.local/vocabulary-openai/common-priority-final/referenceRepair.json','family-nva':'.local/vocabulary-openai/family-final/nvaGenerate.json','family-reference':'.local/vocabulary-openai/family-final/referenceGenerate.json'
};
const MANUAL_FILES=new Set(['openai-full-blind-sample-repairs-20261203.json','openai-v2-uncertain-repairs-20261203.json','openai-foundation-dependency-repairs-20261203.json','openai-final-primary-blind-sample-repairs-20261203.json','openai-final-primary-blind-repairs-20261203.json']);
const json=value=>JSON.stringify(value,null,2)+'\n';
function projectPath(root,name){
 if(typeof name!=='string'||!name||path.isAbsolute(name)||name.includes('\\')||name.split('/').some(p=>!p||p==='.'||p==='..'))throw new Error('需要项目相对路径：'+name);
 const file=path.resolve(root,name);if(!file.startsWith(root+path.sep))throw new Error('路径越界');let current=root;
 for(const part of name.split('/')){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('不允许链接路径：'+name);}return file;
}
function files(root,relative){
 const dir=projectPath(root,relative);if(!fs.existsSync(dir))return [];
 return fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name)).flatMap(item=>{if(item.isSymbolicLink())throw new Error('不允许链接目录');const name=relative+'/'+item.name;return item.isDirectory()?files(root,name):item.isFile()&&name.endsWith('.json')?[name]:[];});
}
function entryLocations(value){
 if(Array.isArray(value))return value.flatMap((v,i)=>v?.senses?[{entry:v,pointer:'/'+i}]:v?.entry?[{entry:v.entry,pointer:'/'+i+'/entry'}]:[]);
 return [...list(value?.items).flatMap((item,i)=>item.existingEntry?[{entry:item.existingEntry,pointer:'/items/'+i+'/existingEntry'}]:[]),...['accepted','rejected'].flatMap(k=>list(value?.[k]).map((row,i)=>({entry:row.entry,pointer:'/'+k+'/'+i+'/entry'}))),...Object.entries(value?.records||{}).flatMap(([id,r])=>list(r.normalizedEntries).map((entry,i)=>({entry,pointer:'/records/'+id+'/normalizedEntries/'+i})))];
}
function expectedItems(stage,queue,common,commonFile,manifest){
 const targets=new Map(list(common.items).map(t=>[t.id,t]));let items=list(queue.items).flatMap(item=>{
  const t=targets.get(item.id??item.word);if(!t||!stage.startsWith('primary-'))return [item];
  if(stage==='primary-generation-gaps'&&['n.','v.','adj.'].includes(t.pos))return [{...item,pos:t.pos,meaning:t.meaning,hint:t.hint,reference:t.reference,commonSenseCorrectionSource:commonFile}];
  return [];
 }).filter(item=>item.runnable!==false);
 if(stage==='primary-review-gaps'||manifest?.reviewProjection===true)items=items.map(item=>item.existingEntry);return items;
}

// An approved common request may have failed before producing B. Preserve its
// priority on a later A->C repair only after replaying the original provenance.
export function verifyInheritedCommonPriority({root,jobDir,wrapper,commonTargets,commonTargetsFile,queueFiles={},read,evidence}={}){
 const origin=wrapper?.stage;if(typeof origin!=='string'||!origin.startsWith('common-'))return null;
 const modes={'common-nva-generate':'generate','common-nva-repair':'repair','common-reference-generate':'generate','common-reference-repair':'repair'},need=(ok,message)=>{if(!ok)throw Error(message);};
 need(Object.hasOwn(modes,origin),'unknown-common-origin-stage');
 const targets=list(commonTargets.items).filter(target=>target.id===(wrapper.id??wrapper.word)),target=targets[0];need(targets.length===1&&wrapper.word===target.word&&wrapper.pos===target.pos&&wrapper.meaning===target.meaning,'current-common-target-label-mismatch');
 need(wrapper.commonSenseCorrectionSource===commonTargetsFile&&wrapper.commonSenseSourceHash===objectHash(commonTargets),'common-target-source-hash-mismatch');
 const chunk=wrapper.chunk,recordId=wrapper.recordId,claim=wrapper.evidence;need(/^\d{4}$/.test(chunk??'')&&/^[1-9]\d*$/.test(recordId??'')&&claim,'missing-original-common-record-binding');
 const dir=jobDir+'/secondary/'+origin,manifestFile=dir+'/manifest.json',stateFile=dir+'/'+chunk+'/state.json',summaryFile=dir+'/summary.json',queueFile=queueFiles[origin]??SECONDARY_QUEUE_FILES[origin];
 need(claim.manifestPath===manifestFile&&claim.statePath===stateFile&&claim.recordPath===stateFile+'#/records/'+recordId&&hex(claim.manifestSHA)&&hex(claim.stateSHA)&&wrapper.originalStateSHA===claim.stateSHA,'original-common-path-or-SHA-claim-mismatch');
 const manifest=read(manifestFile),state=read(stateFile),summary=read(summaryFile),queue=read(queueFile),bankFile=jobDir+'/published-bank.json',bank=read(bankFile);
 need(evidence(manifestFile).sha256===claim.manifestSHA&&evidence(stateFile).sha256===claim.stateSHA,'original-common-source-SHA-mismatch');
 need(manifest.stage===origin&&manifest.mode===modes[origin]&&Number.isInteger(manifest.batchSize)&&manifest.batchSize>=1&&manifest.batchSize<=5&&manifest.inputHash===objectHash(queue)&&equal(manifest.items,expectedItems(origin,queue,commonTargets,commonTargetsFile,manifest)),'original-common-queue-or-manifest-mismatch');
 need(summary.stage===origin&&summary.manifestHash===objectHash(manifest)&&summary.chunks?.[chunk]?.status==='complete','original-common-chunk-not-bound-complete');
 const offset=(Number(chunk)-1)*manifest.batchSize*5,batch=list(manifest.items).slice(offset,offset+manifest.batchSize*5),sources=batch.filter(item=>(item.id??item.word)===target.id),original=sources[0];
 need(sources.length===1&&equal(original,wrapper.input)&&original.word===target.word&&original.pos===target.pos&&original.meaning===target.meaning&&equal(original.sourceRefs,target.sourceRefs)&&equal(wrapper.sourceRefs,target.sourceRefs),'original-common-target-payload-mismatch');
 need(original.commonSenseCorrectionSource===commonTargetsFile&&original.commonSenseSourceHash===objectHash(commonTargets),'original-common-target-source-mismatch');
 const metadataFile='.local/common-metadata-adapter.mjs',metadataSHA=sha(fs.readFileSync(projectPath(root,metadataFile))),reference=Array.isArray(manifest.references),base=reference?createReferenceQualityAdapter(batch,{references:manifest.references}):createQualityAdapter(),protocolHash=metadataPipelineHash(base.hash,batch,metadataSHA);
 if(reference)need(equal(manifest.references,queue.references),'original-common-reference-bank-mismatch');
 need(manifest.publishedBankHash===objectHash(bank)&&state.kind==='compact-openai-vocabulary'&&state.mode===manifest.mode&&state.model==='gpt-6.1-sol'&&state.protocolHash===protocolHash&&(!wrapper.originalAdapterHash||wrapper.originalAdapterHash===protocolHash),'original-common-adapter-or-published-bank-mismatch');
 need(state.fingerprint===secondaryFingerprint(batch,{mode:manifest.mode,batchSize:manifest.batchSize,protocolHash,publishedWords:bank.words}),'original-common-input-fingerprint-mismatch');
 const record=state.records?.[recordId],recordItems=batch.slice((Number(recordId)-1)*manifest.batchSize,Number(recordId)*manifest.batchSize);need(record&&equal(record.ids,recordItems.map(item=>item.id??item.word))&&record.ids.includes(target.id),'original-common-record-identity-mismatch');
 if(manifest.mode==='repair'){const originalHash=entryHash(original.existingEntry),hashes=list(record.originalHashes).filter(row=>row.entryId===target.id);need(original.existingEntry?.id===target.id&&original.existingEntry.word===target.word&&original.existingEntry.status==='draft'&&!validateEntries([original.existingEntry]).length&&original.originalEntryHash===originalHash&&hashes.length===1&&hashes[0].entryHash===originalHash,'original-common-repair-original-hash-mismatch');}
 return {kind:'verified-original-common-request',sourceStage:origin,chunk,recordId,target:{...evidence(commonTargetsFile),targetHash:objectHash(target),pos:target.pos,meaning:target.meaning},sourceQueue:{...evidence(queueFile),inputHash:manifest.inputHash},manifest:evidence(manifestFile),state:evidence(stateFile),summary:evidence(summaryFile),metadataAdapter:{file:metadataFile,sha256:metadataSHA},protocolHash,inputFingerprint:state.fingerprint,originalTargetHash:objectHash(original),grantsAcceptance:false,grantsReachability:false,humanReviewed:false,publicationApproved:false};
}

/** Strictly reconstructed repair raw is a non-accepting edge, not an export or QA result. */
export function replayRepairRawBridges({phase,publishedBank,metadataSourceHash=null}={}){
 if(phase?.manifest?.mode!=='repair')return {bridges:[],issues:[]};
 const collected=prepareSecondaryCloseout({phases:[phase],publishedBank,metadataSourceHash,priorities:{items:[]}}),recovered=collected.recoveredEntries,bridges=[],issues=[],rawOrigins=new Set(['generateResponse','generateRawResponse.complete-json','generateRawResponse.closed-object-prefix']);
 for(const id of [...new Set(recovered.filter(row=>rawOrigins.has(row.origin)).map(row=>row.entry.id))]){
  const rows=recovered.filter(row=>row.entry.id===id&&rawOrigins.has(row.origin));
  try{
   if(new Set(rows.map(row=>row.entryHash)).size!==1)throw Error('repair-raw-version-fork');const recovery=rows[0];if(!recovery.rawReplayMethods?.includes('adapter.normalizeBatch'))throw Error('repair-raw-needs-nonstrict-fallback');
   const source=phase.states?.[recovery.chunk],state=source?.state,m=phase.manifest,offset=(Number(recovery.chunk)-1)*m.batchSize*5,batch=m.items.slice(offset,offset+m.batchSize*5),items=batch.filter(item=>(item.id??item.word)===id),records=Object.entries(state?.records??{}).filter(([,r])=>list(r.ids).includes(id));
   if(items.length!==1||records.length!==1)throw Error('repair-raw-source-target-or-record-not-unique');const input=items[0],[recordId,record]=records[0],original=input.existingEntry,parentHash=original?entryHash(original):null;
   if(!original||draftErrors(original).length||draftErrors(recovery.entry).length||identityErrors(original,recovery.entry).length||input.originalEntryHash!==undefined&&input.originalEntryHash!==parentHash)throw Error('repair-raw-original-or-identity-mismatch');
   const originalHashes=list(record.originalHashes).filter(row=>row.entryId===id);if(originalHashes.length!==1||originalHashes[0].entryHash!==parentHash)throw Error('repair-raw-record-original-hash-mismatch');
   if([...list(state.accepted).map(row=>row.entry),...list(state.rejected).map(row=>row.entry),...Object.values(state.records??{}).flatMap(r=>list(r.normalizedEntries))].some(entry=>entry?.id===id))continue;
   const parsed=savedGenerationEntries(record),objects=parsed.entries.map((value,index)=>({value,index})).filter(row=>row.value?.id===id);if(objects.length!==1)throw Error('repair-raw-object-not-unique');const object=objects[0],objectHashValue=objectHash(object.value),rawEvidence=list(recovery.rawEntryEvidence);
   if(!rawEvidence.some(row=>row.parsedEntriesIndex===object.index&&row.jsonHash===objectHashValue))throw Error('repair-raw-object-hash-unbound');
   const content=record.generateRawResponse?.content,wire=typeof content==='string'?savedGenerationEntries({generateRawResponse:record.generateRawResponse}):null;
   if(wire){const wireObjects=wire.entries.filter(value=>value?.id===id);if(wireObjects.length!==1||objectHash(wireObjects[0])!==objectHashValue)throw Error('repair-raw-wire-and-parsed-response-conflict');}
   const rawRecovery={kind:'strict-secondary-repair-raw-bridge',entry:clone(recovery.entry),entryHash:recovery.entryHash,originalEntryHash:parentHash,sourceState:{file:source.path,sha256:source.sha256},sourceManifest:{file:phase.manifestPath,sha256:phase.manifestSHA},stage:phase.name,chunk:recovery.chunk,recordId,sourceMode:'repair',stateProtocolHash:state.protocolHash,inputFingerprint:state.fingerprint,recomputedInputFingerprint:secondaryFingerprint(batch,{mode:'repair',batchSize:m.batchSize,protocolHash:state.protocolHash,publishedWords:publishedBank.words}),metadataSourceHash,referenceBankHash:Array.isArray(m.references)?objectHash(m.references):null,rawOrigin:parsed.origin,rawContentSHA256:typeof content==='string'?sha(content):null,generateResponseJsonHash:record.generateResponse?objectHash(record.generateResponse):null,rawObjectJsonHash:objectHashValue,parsedEntriesIndex:object.index,strictReplayMethod:'adapter.normalizeBatch',originalHashes:clone(record.originalHashes),wholeBatchProtocolErrors:clone(recovery.protocolErrors??[]),originalRecordError:record.error??null,grantsAcceptance:false,humanReviewed:false,publicationApproved:false};
   bridges.push({entry:clone(recovery.entry),entryHash:recovery.entryHash,parentHash,originalEntry:clone(original),recordId,rawRecovery});
  }catch(error){issues.push({id,reason:error.message});}
 }
 for(const source of Object.values(phase.states??{})){const state=source.state;if(!state)continue;const saved=new Set([...list(state.accepted).map(row=>row.entry?.id),...list(state.rejected).map(row=>row.entry?.id),...Object.values(state.records??{}).flatMap(record=>list(record.normalizedEntries).map(entry=>entry?.id))]);for(const record of Object.values(state.records??{}))for(const value of savedGenerationEntries(record).entries)if(record.ids?.includes(value?.id)&&!saved.has(value.id)&&!bridges.some(row=>row.entry.id===value.id)&&!issues.some(row=>row.id===value.id))issues.push({id:value.id,reason:'strict-repair-raw-not-verified',collectorIssues:collected.conflicts.filter(row=>row.id===value.id).flatMap(row=>row.issues??[])});}
 return {bridges,issues};
}

/** Snapshot completed chunks; writes a new .local planning directory, never any input. */
export function main({root=PROJECT,jobDir='.local/vocabulary-openai/full-20261203',outDir,commonTargetsFile='.local/vocabulary-openai/common-sense-production-targets.json',additionalCommonTargetsFile,commonMeaningEquivalencesFile,additionalCommonMeaningEquivalencesFile,queueFiles={},insertionTargetFile='content/drafts/openai-final-revision-insertions-20261203.json'}={}){
 root=fs.realpathSync(root);outDir??='.local/vocabulary-openai/draft-revision-inventory-'+new Date().toISOString().replace(/[:.]/g,'-');
 if(!outDir.startsWith('.local/'))throw new Error('规划输出仅允许新的.local目录');const output=projectPath(root,outDir);if(fs.existsSync(output))throw new Error('输出目录已存在，拒绝覆盖');
 if(!insertionTargetFile.startsWith('content/drafts/')||!insertionTargetFile.endsWith('.json'))throw new Error('插入目标必须在content/drafts');projectPath(root,insertionTargetFile);
 const snapshots=new Map(),mutableSummaries=[],skipped=[],issues=[],chunkInventory=[],coveredProposals=new Set(),inheritedCommonCodeSources=new Map(),rawBridgeCodeSources=new Map();
 const read=(name,{mutable=false}={})=>{if(snapshots.has(name))return snapshots.get(name).value;const file=projectPath(root,name),bytes=fs.readFileSync(file);if(bytes.length>64*1024*1024)throw new Error('JSON超过64MiB：'+name);const value=JSON.parse(bytes.toString('utf8'));snapshots.set(name,{file,sha256:sha(bytes),value,mutable});return value;};
 const evidence=name=>({file:name,sha256:snapshots.get(name).sha256});
 const bound=(ref,errors)=>{const name=ref?.path??ref?.file;if(!name||!hex(ref?.sha256)){errors.push('missing-source-file-binding');return null;}try{const value=read(name);if(snapshots.get(name).sha256!==ref.sha256){errors.push('stale-source-file:'+name);return null;}return {name,value};}catch(error){errors.push('unreadable-source-file:'+name);return null;}};
 const canonicalFiles=files(root,'content/drafts'),wordFiles=files(root,'content/words'),proposalFiles=files(root,'content/proposals'),canonicalEntries=[],protectedIds=[];
 for(const file of canonicalFiles){const entries=read(file);if(!Array.isArray(entries))throw new Error('canonical草稿必须为数组');for(const entry of entries)canonicalEntries.push({entry,file,fileSha256:snapshots.get(file).sha256});}
 for(const file of wordFiles)for(const entry of read(file))protectedIds.push(entry.id,...list(entry.senses).map(s=>s.id));
 if(fs.existsSync(projectPath(root,'content/published-ids.json')))protectedIds.push(...read('content/published-ids.json'));
 const common=fs.existsSync(projectPath(root,commonTargetsFile))?read(commonTargetsFile):{items:[]},candidates=[];
 // Additional editorial targets affect selection only. Historical queue projections,
 // fingerprints and common-origin proofs continue to use the original document.
 const selectionCommonTargets=[...list(common.items)];let additionalCommonEvidence=null;
 if(additionalCommonTargetsFile){
  const document=read(additionalCommonTargetsFile),require=(ok,message)=>{if(!ok)throw new Error('Additional common targets: '+message);};
  require(document.frozen===true&&document.humanReviewed===false&&document.publicationApproved===false&&Array.isArray(document.items)&&document.items.length>0,'unfrozen or invalid target document');
  const claim=document.sourceReview;require(typeof claim?.file==='string'&&hex(claim.sha256),'missing source-review binding');
  const review=read(claim.file);require(snapshots.get(claim.file).sha256===claim.sha256,'source-review SHA mismatch');
  require(review.frozen===true&&review.humanReviewed===false&&review.publicationApproved===false&&Array.isArray(review.items),'unfrozen or invalid source review');
  const sourceClaims=review.sourceEvidence===undefined?[]:Array.isArray(review.sourceEvidence)?review.sourceEvidence:[review.sourceEvidence];
  const sources=sourceClaims.map(source=>{require(typeof source?.file==='string'&&hex(source.sha256),'missing source-evidence binding');read(source.file);require(snapshots.get(source.file).sha256===source.sha256,'source-evidence SHA mismatch');return evidence(source.file);});
  const ids=new Set(selectionCommonTargets.map(target=>target.id)),verifiedTargets=[];
  for(const target of document.items){
   require(typeof target?.id==='string'&&target.id&&typeof target.word==='string'&&target.word&&typeof target.pos==='string'&&target.pos&&typeof target.meaning==='string'&&target.meaning,'invalid target labels');
   require(!ids.has(target.id),'duplicate or original target ID');ids.add(target.id);
   const rows=review.items.filter(row=>row.id===target.id),row=rows[0];require(rows.length===1&&row.targetHash===objectHash(target)&&row.word===target.word&&row.pos===target.pos&&row.meaning===target.meaning,'review target hash or labels mismatch');
   require(sources.length>0||Array.isArray(row.sources)&&row.sources.length>0&&row.sources.every(source=>typeof source==='string'&&/^https:\/\//.test(source)),'missing row source evidence');
   selectionCommonTargets.push(target);verifiedTargets.push({id:target.id,targetHash:objectHash(target),word:target.word,pos:target.pos,meaning:target.meaning});
  }
  require(review.items.length===verifiedTargets.length,'unmatched or duplicate source-review rows');
  additionalCommonEvidence={source:evidence(additionalCommonTargetsFile),sourceReview:evidence(claim.file),sourceEvidence:sources,verifiedTargets,scope:'Selection target matching only; original common-source projections, priority and acceptance checks are unchanged.'};
 }
 const commonMeaningEquivalences=[];
 for(const spec of [{file:commonMeaningEquivalencesFile,targetFile:commonTargetsFile,targets:list(common.items),scope:'original'},{file:additionalCommonMeaningEquivalencesFile,targetFile:additionalCommonTargetsFile,targets:selectionCommonTargets.slice(list(common.items).length),scope:'additional'}].filter(spec=>spec.file)){
  const document=read(spec.file),require=(ok,message)=>{if(!ok)throw new Error('Common meaning equivalence: '+message);};
  require(typeof spec.targetFile==='string','missing target-source file');
  require(document.kind==='agent-editorial-common-meaning-equivalences'&&document.frozen===true&&document.humanReviewed===false&&document.publicationApproved===false&&Array.isArray(document.items),'unfrozen or invalid editorial document');
  require(document.targetSource?.file===spec.targetFile&&document.targetSource.sha256===snapshots.get(spec.targetFile)?.sha256,'target source SHA/path mismatch');
  let primaryReview=null;
  if(spec.scope==='additional'){const claim=document.sourceReview;require(typeof claim?.file==='string'&&hex(claim.sha256),'missing independent primary-source review');primaryReview=read(claim.file);require(snapshots.get(claim.file).sha256===claim.sha256&&primaryReview.frozen===true&&primaryReview.humanReviewed===false&&primaryReview.publicationApproved===false&&Array.isArray(primaryReview.items),'invalid or stale primary-source review');require(primaryReview.items.length===document.items.length,'primary-source review row count mismatch');}
  const seen=new Set();
  for(const row of document.items){
   require(!seen.has(row.id),'duplicate target ID');seen.add(row.id);
   const targets=spec.targets.filter(t=>t.id===row.id),target=targets[0];require(targets.length===1&&objectHash(target)===row.targetHash,'target hash mismatch');
   require(row.agentEditorialDecision==='same-selected-common-sense'&&row.humanReviewed===false&&row.publicationApproved===false,'unapproved editorial row');
   require(row.expected?.pos===target.pos&&row.expected?.meaning===target.meaning&&row.actual?.pos===target.pos&&typeof row.actual.meaning==='string','POS or expected meaning mismatch');
   const source=row.sourceState;require(typeof source?.file==='string'&&hex(source.sha256)&&typeof source.recordId==='string','missing accepted-state binding');
   const statePath=projectPath(root,source.file);require(!fs.existsSync(statePath+'.lock')&&!fs.existsSync(path.join(path.dirname(statePath),'state.lock')),'source state is locked');
   const state=read(source.file);require(snapshots.get(source.file).sha256===source.sha256,'source state SHA mismatch');
   require(state.kind==='compact-openai-vocabulary'&&state.lastRun?.stopped===null&&state.humanReviewed===false&&state.publicationApproved===false,'source state not completed');
   const accepted=list(state.accepted).filter(r=>r.entry?.id===row.id),record=state.records?.[source.recordId],entry=accepted[0]?.entry;
   require(accepted.length===1&&!list(state.rejected).some(r=>r.entry?.id===row.id)&&accepted[0].entryHash===row.entryHash&&entryHash(entry)===row.entryHash,'accepted entry hash mismatch');
   require(record?.status==='complete'&&list(record.ids).filter(id=>id===row.id).length===1&&list(record.normalizedEntries).filter(e=>e.id===row.id&&entryHash(e)===row.entryHash).length===1,'accepted record binding mismatch');
   require(!draftErrors(entry).length&&entry.word===target.word&&entry.senses.length===1&&entry.senses[0].pos===row.actual.pos&&entry.senses[0].meaning===row.actual.meaning,'actual accepted meaning mismatch');
   if(primaryReview){const proofs=primaryReview.items.filter(item=>item.id===row.id),proof=proofs[0];require(proofs.length===1&&proof.word===target.word&&proof.targetHash===row.targetHash&&proof.entryHash===row.entryHash&&equal(proof.expected,row.expected)&&equal(proof.actual,row.actual)&&proof.agentEditorialDecision==='same-selected-common-sense'&&proof.humanReviewed===false&&proof.publicationApproved===false&&Array.isArray(proof.sources)&&proof.sources.length>0&&proof.sources.every(source=>typeof source==='string'&&/^https:\/\//.test(source)),'primary-source review target or accepted-label mismatch');}
   commonMeaningEquivalences.push({...clone(row),verified:true,targetSet:spec.scope,proof:evidence(spec.file),...primaryReview&&{primarySourceReview:evidence(document.sourceReview.file)}});
  }
 }
 // Known frozen manual proposals have independent per-entry original/new hashes and bound sources.
 for(const file of proposalFiles.filter(name=>MANUAL_FILES.has(path.posix.basename(name)))){
  coveredProposals.add(file);const entries=read(file),auditFile='content/quality/'+path.posix.basename(file),baseErrors=[];let audit;
  try{audit=read(auditFile);}catch{audit={};baseErrors.push('missing-manual-audit');}
  if(audit.humanReviewed!==false||audit.publicationApproved!==false)baseErrors.push('manual-audit-flags');
  if(Object.hasOwn(audit,'frozen')&&audit.frozen!==true)baseErrors.push('manual-proposal-not-frozen');
  if(audit.proposalFileSha256&&audit.proposalFileSha256!==snapshots.get(file).sha256)baseErrors.push('manual-proposal-file-sha-mismatch');
  if(audit.proposal?.sha256&&audit.proposal.sha256!==snapshots.get(file).sha256)baseErrors.push('manual-proposal-file-sha-mismatch');
  const sources=[];for(const ref of [audit.sourceQueue,audit.sourceManifest,audit.sourcePlan,audit.sourceSample,...list(audit.sources),...list(audit.sourceStates)].filter(Boolean)){const errors=[],source=bound(ref,errors);if(source)sources.push(source);else if(!list(audit.sources).includes(ref))baseErrors.push(...errors);}
  for(const [index,entry]of list(entries).entries()){
   const errors=[...baseErrors],matches=list(audit.entries??audit.repairs).filter(e=>e.entryId===entry.id),row=matches[0]??{};
   if(matches.length!==1)errors.push('manual-audit-entry-not-unique');const parentHash=row.originalEntryHash??row.originalHash,newHash=row.proposedEntryHash??row.newHash;
   if(newHash!==entryHash(entry))errors.push('manual-audit-proposed-hash-mismatch');
   const entrySources=[...sources];
   for(const ref of [row.sourceState?typeof row.sourceState==='string'?{path:row.sourceState,sha256:row.sourceStateSha256}:row.sourceState:null,row.sourceDraft?{path:row.sourceDraft,sha256:row.sourceDraftSha256}:null].filter(Boolean)){const source=bound(ref,errors);if(source)entrySources.push(source);}
   const originals=entrySources.flatMap(source=>entryLocations(source.value).filter(loc=>loc.entry?.id===entry.id&&entryHash(loc.entry)===parentHash).map(loc=>({source,...loc})));
   if(!originals.length)errors.push('manual-original-source-not-found');const original=originals[0];
   candidates.push({candidateKey:file+'#'+index,entry,entryHash:newHash,parentHash,originalEntry:original?.entry,priority:'manual',acceptance:'manual-proposal',evidenceErrors:errors,evidence:{kind:'frozen-manual-proposal',proposal:evidence(file),audit:snapshots.has(auditFile)?evidence(auditFile):null,original:original?{...evidence(original.source.name),entryPointer:original.pointer,entryHash:parentHash}:null,sourceQueue:audit.sourceQueue??audit.sourcePlan??audit.sourceManifest??null}});
  }
 }
 const secondary=jobDir+'/secondary',phaseDirs=fs.existsSync(projectPath(root,secondary))?fs.readdirSync(projectPath(root,secondary),{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort():[];
 for(const stage of phaseDirs){
  const dir=secondary+'/'+stage,summaryFile=dir+'/summary.json',manifestFile=dir+'/manifest.json';
  if(!fs.existsSync(projectPath(root,summaryFile))){skipped.push({stage,reason:'no-completed-chunk-summary'});continue;}
  let summary,manifest,queue,queueFile=queueFiles[stage]??SECONDARY_QUEUE_FILES[stage];
  try{summary=read(summaryFile,{mutable:true});manifest=read(manifestFile);queue=read(queueFile);}catch(error){issues.push({stage,reason:'missing-phase-binding',detail:error.message});continue;}
  const phaseErrors=[];if(summary.stage!==stage||manifest.stage!==stage||summary.manifestHash!==objectHash(manifest))phaseErrors.push('phase-manifest-mismatch');
  if(manifest.reviewProjection===true&&(manifest.mode!=='review'||!Array.isArray(manifest.adapterItems)))phaseErrors.push('review-projection-mode-or-wrapper-mismatch');
  if(manifest.inputHash!==objectHash(queue))phaseErrors.push('source-queue-hash-mismatch');
  if(!equal(manifest.items,expectedItems(stage,queue,common,commonTargetsFile,manifest)))phaseErrors.push('source-queue-projection-mismatch');
  if(manifest.reviewProjection===true&&manifest.adapterItems&&!equal(manifest.adapterItems,list(queue.items).filter(item=>item.runnable!==false)))phaseErrors.push('source-queue-adapter-items-mismatch');
  for(const [chunk,completed]of Object.entries(summary.chunks??{})){
   if(completed.status!=='complete'){skipped.push({stage,chunk,reason:'chunk-not-complete'});continue;}
   const stateFile=dir+'/'+chunk+'/state.json',locks=[stateFile+'.lock',dir+'/'+chunk+'/state.lock'];
   if(locks.some(name=>fs.existsSync(projectPath(root,name)))){skipped.push({stage,chunk,reason:'state-locked'});continue;}
   const errors=[...phaseErrors];let state;try{state=read(stateFile);}catch(error){issues.push({stage,chunk,reason:'unreadable-state',detail:error.message});continue;}
   mutableSummaries.push({summaryFile,chunk,completed:clone(completed)});
   if(state.kind!=='compact-openai-vocabulary'||state.mode!==manifest.mode||state.lastRun?.stopped!==null||state.humanReviewed!==false||state.publicationApproved!==false)errors.push('invalid-completed-state');
   const offset=(Number(chunk)-1)*manifest.batchSize*5,batch=list(manifest.items).slice(offset,offset+manifest.batchSize*5),items=new Map(batch.map(item=>[item.id??item.word,item]));
   if(!/^\d{4}$/.test(chunk)||!Number.isSafeInteger(offset)||offset<0||completed.input!==batch.length)errors.push('chunk-manifest-slice-mismatch');
   const stateErrors=[...errors],outputFile=completed.output,qualityFile='content/quality/openai-full-'+stage+'-'+chunk+'.json';let output=[],quality={};
   try{output=read(outputFile);coveredProposals.add(outputFile);quality=read(qualityFile);if(quality.stateHash!==objectHash(state)||quality.manifestHash!==objectHash(manifest))errors.push('quality-state-binding-mismatch');}catch{errors.push('missing-output-or-quality-binding');}
   const accepted=list(state.accepted),rejected=list(state.rejected),records=Object.entries(state.records??{}),all=new Map();
   for(const [recordKey,record]of records)for(const [i,entry]of list(record.normalizedEntries).entries())all.set(entry.id,{entry,record,recordKey,pointer:'/records/'+recordKey+'/normalizedEntries/'+i});
   for(const [key,rows]of [['rejected',rejected],['accepted',accepted]])for(const [i,row]of rows.entries())all.set(row.entry.id,{...(all.get(row.entry.id)??{}),entry:row.entry,reportedHash:row.entryHash,pointer:'/'+key+'/'+i+'/entry'});
   const rawBridgeById=new Map();
   if(manifest.mode==='repair'&&!stateErrors.length&&batch.some(item=>!all.has(item.id??item.word))&&records.some(([,record])=>savedGenerationEntries(record).entries.length)){
    const bank=read(jobDir+'/published-bank.json'),metadataFile='.local/common-metadata-adapter.mjs',needsMetadata=manifest.metadata===true||/^(common-|family-)/.test(stage),metadataSourceHash=needsMetadata?sha(fs.readFileSync(projectPath(root,metadataFile))):null;
    if(needsMetadata)rawBridgeCodeSources.set(metadataFile,{file:metadataFile,sha256:metadataSourceHash});
    const replay=replayRepairRawBridges({phase:{name:stage,manifest,manifestPath:manifestFile,manifestSHA:evidence(manifestFile).sha256,summary:{...summary,chunks:{[chunk]:completed}},states:{[chunk]:{state,path:stateFile,sha256:evidence(stateFile).sha256}}},publishedBank:bank,metadataSourceHash});
    for(const bridge of replay.bridges)if(!all.has(bridge.entry.id)){all.set(bridge.entry.id,{entry:bridge.entry,record:state.records[bridge.recordId],recordKey:bridge.recordId,rawBridge:bridge});rawBridgeById.set(bridge.entry.id,bridge);}
    for(const issue of replay.issues)issues.push({stage,chunk,...issue,reason:'repair-raw-bridge-unverified',detail:issue.reason});
   }
   chunkInventory.push({stage,chunk,state:evidence(stateFile),summary:evidence(summaryFile),input:batch.length,accepted:accepted.length,rejected:rejected.length,reviewIncomplete:[...all.keys()].filter(id=>!accepted.some(r=>r.entry?.id===id)&&!rejected.some(r=>r.entry?.id===id)).length,missingGeneratedIds:[...items.keys()].filter(id=>!all.has(id))});
   for(const [id,data]of all){
    const rawBridge=rawBridgeById.get(id),item=items.get(id),ownErrors=[...(rawBridge?stateErrors:errors)],hash=entryHash(data.entry),a=accepted.filter(row=>row.entry?.id===id),r=rejected.filter(row=>row.entry?.id===id);
    const acceptance=a.length===1&&!r.length?'accepted':r.length===1&&!a.length?'rejected':'reviewIncomplete';
    if(acceptance==='accepted'&&data.record?.status!=='complete')ownErrors.push('accepted-record-not-complete');
    if(a.length+r.length>1)ownErrors.push('duplicate-state-result');if(a.length+r.length&&data.reportedHash!==hash)ownErrors.push('state-entry-hash-mismatch');
    if(!item||!data.record||!list(data.record.ids).includes(id))ownErrors.push('entry-not-bound-to-record-and-input');
    const outputs=list(output).filter(e=>e.id===id);if(!rawBridge&&(outputs.length!==1||entryHash(outputs[0])!==hash))ownErrors.push('output-entry-mismatch');
    const qs=list(quality.entries).filter(e=>e.entryId===id),expectedStatus=acceptance==='accepted'?'machine-accepted':acceptance==='rejected'?'needs-repair':'review-incomplete';if(!rawBridge&&(qs.length!==1||qs[0].entryHash!==hash||qs[0].status!==expectedStatus))ownErrors.push('quality-entry-status-mismatch');
    let originalEntry=null,parentHash=null;
    if(manifest.mode==='repair'){
     originalEntry=item?.existingEntry;parentHash=originalEntry?entryHash(originalEntry):undefined;
     const originals=list(data.record?.originalHashes).filter(row=>row.entryId===id);if(originals.length!==1||originals[0].entryHash!==parentHash||item?.originalEntryHash&&item.originalEntryHash!==parentHash)ownErrors.push('repair-original-hash-mismatch');
    }else if(manifest.mode==='review'){originalEntry=item;parentHash=item?entryHash(item):undefined;if(parentHash!==hash)ownErrors.push('readonly-review-changed-content');}
    const directCommon=stage.startsWith('common-')||stage==='primary-generation-gaps'&&item?.commonSenseCorrectionSource===commonTargetsFile;let inheritedCommon=null;
    if(!directCommon){const wrapper=manifest.reviewProjection===true?list(manifest.adapterItems).find(value=>(value.id??value.word)===id):item;try{inheritedCommon=verifyInheritedCommonPriority({root,jobDir,wrapper,commonTargets:common,commonTargetsFile,queueFiles,read,evidence});if(inheritedCommon){const source=inheritedCommon.metadataAdapter,old=inheritedCommonCodeSources.get(source.file);if(old&&old.sha256!==source.sha256)throw Error('common-metadata-source-changed');inheritedCommonCodeSources.set(source.file,source);}}catch(error){inheritedCommon=null;ownErrors.push('unverified-inherited-common-priority:'+error.message);}}
    const isCommon=directCommon||inheritedCommon!==null;
    const sourceEvidence=rawBridge?null:{...evidence(stateFile),entryPointer:data.pointer,entryHash:hash};
    candidates.push({candidateKey:stateFile+'#'+id,entry:data.entry,entryHash:hash,parentHash,originalEntry,acceptance,priority:isCommon?'common':'generic',sourceEvidence,evidenceErrors:ownErrors,evidence:{kind:'secondary-state',stage,chunk,mode:manifest.mode,state:evidence(stateFile),manifest:evidence(manifestFile),sourceQueue:evidence(queueFile),sourceQueueInputHash:manifest.inputHash,...inheritedCommon&&{commonPriorityProvenance:inheritedCommon},...rawBridge&&{rawRecovery:rawBridge.rawRecovery},output:snapshots.has(outputFile)?evidence(outputFile):null,quality:snapshots.has(qualityFile)?evidence(qualityFile):null,originalHashes:list(data.record?.originalHashes),existingEntryHash:originalEntry?entryHash(originalEntry):null,recordStatus:data.record?.status??null,issues:r[0]?.issues??[],errors:r[0]?.errors??[]}});
   }
  }
 }
 for(const file of proposalFiles.filter(file=>!coveredProposals.has(file)))for(const [i,entry]of list(read(file)).entries())candidates.push({candidateKey:file+'#'+i,entry,parentHash:null,priority:'generic',acceptance:'reviewIncomplete',evidenceErrors:['proposal-has-no-completed-state-or-frozen-audit'],evidence:{proposal:evidence(file)}});
 const report=planRevisionInventory({canonicalEntries,protectedIds,candidates,commonTargets:selectionCommonTargets,commonMeaningEquivalences}),selections=report.selections;delete report.selections;
 if(additionalCommonEvidence)report.additionalCommonTargets=additionalCommonEvidence;
 if(commonMeaningEquivalencesFile)report.commonMeaningEquivalences={source:evidence(commonMeaningEquivalencesFile),verifiedMappings:commonMeaningEquivalences.filter(row=>row.targetSet==='original').map(row=>({id:row.id,targetHash:row.targetHash,entryHash:row.entryHash,sourceState:row.sourceState})),scope:'Target matching only; acceptance, priority and source content are unchanged.'};
 if(additionalCommonMeaningEquivalencesFile)report.additionalCommonMeaningEquivalences={source:evidence(additionalCommonMeaningEquivalencesFile),verifiedMappings:commonMeaningEquivalences.filter(row=>row.targetSet==='additional').map(row=>({id:row.id,targetHash:row.targetHash,entryHash:row.entryHash,sourceState:row.sourceState,primarySourceReview:row.primarySourceReview})),scope:'Exact additional-target accepted hashes only; original common targets, priority and acceptance are unchanged.'};
 report.snapshot={createdAt:new Date().toISOString(),jobDir,dispatchMayBeActive:true,onlyCompletedUnlockedChunks:true,commonTargets:snapshots.has(commonTargetsFile)?evidence(commonTargetsFile):null,...additionalCommonEvidence&&{additionalCommonTargets:additionalCommonEvidence.source},inputFiles:[...snapshots].map(([file,s])=>({file,sha256:s.sha256,mutableSummary:s.mutable})),inheritedCommonCodeSources:[...inheritedCommonCodeSources.values()],rawBridgeCodeSources:[...rawBridgeCodeSources.values()]};report.chunks=chunkInventory;report.skipped=skipped;report.sourceIssues=issues;
 const proposalFile=outDir+'/selected-proposals.json',manifest={schema:1,kind:'draft-revision-change-draft',humanReviewed:false,publicationApproved:false,applied:false,changes:selections.map(s=>({id:s.id,targetFile:s.targetFile??insertionTargetFile,proposalFile,originalEntryHash:s.originalEntryHash,newEntryHash:s.newEntryHash,expectedAbsent:s.expectedAbsent,...s.expectedAbsent&&{sourceEvidence:s.sourceEvidence}}))};
 const verify=()=>{
  for(const [name,s]of snapshots)if(!s.mutable&&(!fs.existsSync(s.file)||sha(fs.readFileSync(s.file))!==s.sha256))throw new Error('快照输入已改变，请重建规划：'+name);
  for(const source of inheritedCommonCodeSources.values())if(sha(fs.readFileSync(projectPath(root,source.file)))!==source.sha256)throw new Error('Common metadata source changed during inventory');
  for(const source of rawBridgeCodeSources.values())if(sha(fs.readFileSync(projectPath(root,source.file)))!==source.sha256)throw new Error('Raw bridge metadata source changed during inventory');
  if(!equal(files(root,'content/drafts'),canonicalFiles)||!equal(files(root,'content/words'),wordFiles)||!equal(files(root,'content/proposals'),proposalFiles))throw new Error('内容文件清单已改变，请重建规划');
  for(const p of mutableSummaries){const latest=JSON.parse(fs.readFileSync(projectPath(root,p.summaryFile),'utf8'));if(!equal(latest.chunks?.[p.chunk],p.completed))throw new Error('已完成chunk证据已改变');const dir=path.posix.dirname(p.summaryFile)+'/'+p.chunk;if(['state.json.lock','state.lock'].some(name=>fs.existsSync(projectPath(root,dir+'/'+name))))throw new Error('已完成chunk意外获得锁');}
 };verify();
 fs.mkdirSync(path.dirname(output),{recursive:true});const temp=output+'.'+randomBytes(6).toString('hex')+'.tmp';fs.mkdirSync(temp);let published=false;
 try{
  for(const [name,value]of [['report.json',report],['selected-proposals.json',selections.map(s=>s.entry)],['manifest.json',manifest]])fs.writeFileSync(path.join(temp,name),json(value),{flag:'wx'});
  // Validate with the existing merge implementation without writing its target files.
  let dryRun={dryRun:true,counts:{requested:0},humanReviewed:false,publicationApproved:false};
  if(manifest.changes.length){const stagedManifest=clone(manifest),tempProposal=path.relative(root,path.join(temp,'selected-proposals.json')).split(path.sep).join('/');for(const change of stagedManifest.changes)change.proposalFile=tempProposal;dryRun=planDraftRevisions({root,manifest:stagedManifest});for(const change of dryRun.changes)change.proposalFile=proposalFile;}
  fs.writeFileSync(path.join(temp,'merge-dry-run.json'),json(dryRun),{flag:'wx'});verify();if(fs.existsSync(output))throw new Error('输出目录已出现');fs.renameSync(temp,output);published=true;
  // Recheck the real final manifest so its raw-byte SHA and proposal paths are exact.
  if(manifest.changes.length)fs.writeFileSync(path.join(output,'merge-dry-run.json'),json(planDraftRevisions({root,manifestFile:outDir+'/manifest.json'})));
  verify();
 }catch(error){const ownDir=published?output:temp;for(const name of ['report.json','selected-proposals.json','manifest.json','merge-dry-run.json']){const file=path.join(ownDir,name);if(fs.existsSync(file))fs.unlinkSync(file);}if(fs.existsSync(ownDir))fs.rmdirSync(ownDir);throw error;}
 return {outDir,counts:report.counts,changes:manifest.changes.length,sourceIssues:issues.length,skipped:skipped.length,humanReviewed:false,publicationApproved:false,applied:false};
}
export function parseRevisionInventoryArgs(argv){
 const options={},names={'--root':'root','--job-dir':'jobDir','--out-dir':'outDir','--common-targets-file':'commonTargetsFile','--additional-common-targets-file':'additionalCommonTargetsFile','--common-meaning-equivalences-file':'commonMeaningEquivalencesFile','--additional-common-meaning-equivalences-file':'additionalCommonMeaningEquivalencesFile','--insertion-target-file':'insertionTargetFile'};
 for(let i=0;i<argv.length;i++){const key=names[argv[i]],value=argv[++i];if(!key||!value)throw new Error('使用 --out-dir <新的.local目录> [--job-dir ...] [--common-targets-file ...]');options[key]=value;}return options;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{console.log(JSON.stringify(main(parseRevisionInventoryArgs(process.argv.slice(2))),null,2));}catch(error){console.error(error.message);process.exitCode=1;}
