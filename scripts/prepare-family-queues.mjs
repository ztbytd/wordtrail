// Offline family queue refresh. Never dispatches, edits canonical content,
// changes paid state, approves publication, or treats references as lessons.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {normalize,validateEntries,entriesToWords,parseWords} from '../shared/core.mjs';
import {draftItem} from './draft-content.mjs';
import {entryHash} from './content-workbench.mjs';
import {compatiblePos,buildCandidateBank,compactGenerationMessages} from './vocabulary-batch-protocol.mjs';
import {validateReferenceBank,buildReferenceCandidateBank,referenceGenerationMessages} from './vocabulary-reference-protocol.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
export const FAMILY_TARGETS_FILE='.local/vocabulary-openai/family-targets.json';
export const FAMILY_PREFLIGHT_DIR='.local/vocabulary-openai/family-preflight-20261203';
export const SETTLED_STAGES=['editorial-nva','legacy-repair','numbered-common','dictionary-gaps','source-anomaly','functional','x-ray','printed-extra','primary-generation-gaps','primary-review-gaps','primary-qa-repair','common-nva-generate','common-nva-repair','common-reference-generate','common-reference-repair'];
const sha=value=>createHash('sha256').update(value).digest('hex');
const stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}':JSON.stringify(value);
const hash=value=>sha(stable(value)),clone=value=>structuredClone(value),list=value=>Array.isArray(value)?value:[],text=value=>typeof value==='string'&&!!value.trim();
const unique=value=>[...new Map(value.map(x=>[stable(x),x])).values()];
const names=entry=>[entry.word,...list(entry.variants)].filter(text).map(normalize);
const compatibleIdentity=(a,b)=>['kind','caseSensitive','variants'].every(key=>stable(a[key]??({kind:/\s/.test(a.word)?'phrase':'word',caseSensitive:false,variants:[]})[key])===stable(b[key]??({kind:/\s/.test(b.word)?'phrase':'word',caseSensitive:false,variants:[]})[key]));
const completeEntry=entry=>entry&&['draft','reviewed','published'].includes(entry.status)&&!entry.retired&&!validateEntries([entry]).length;
const completeFlat=word=>word&&!word.retired&&text(word.word)&&compatiblePos(word.pos)&&text(word.meaning)&&list(word.contexts).length>=2&&word.contexts.every(ctx=>text(ctx.cloze)&&text(ctx.translation))&&list(word.distractors).length>=3;
const sameSense=(target,entry)=>list(entry.senses).some(s=>compatiblePos(s.pos)===compatiblePos(target.pos)&&normalize(s.meaning)===normalize(target.meaning));

function mergeTargets(targets,extraTargets){
 const groups=new Map(),conflicts=[];
 for(const [origin,document] of [['base',targets],['extra',extraTargets]])for(const item of list(document?.items)){
  const key=item?.id;if(!groups.has(key))groups.set(key,[]);groups.get(key).push({item,origin});
 }
 const merged=[];
 for(const [id,rows] of groups){
  const first=rows[0].item,issues=[];let canonical;
  try{const d=draftItem({word:first.word});canonical=d.id??d.word;if(id!==canonical)issues.push('noncanonical-target-ID');}catch(error){issues.push('invalid-target: '+error.message);}
  if(!text(id)||!text(first?.word)||!compatiblePos(first.pos)||!text(first.meaning))issues.push('missing-target-identity-or-sense');
  if(first.sourceRole!=='family'||first.includedInFormalDenominator!==false||!list(first.sourceRefs).length||first.sourceRefs.some(r=>r.role!=='family'||r.includedInFormalDenominator!==false||!text(r.sourceId)||!text(r.entryId)))issues.push('missing-family-source-boundary');
  if(first.existingEntry||first.humanReviewed||first.publicationApproved||first.canonicalReplacementApproved)issues.push('unsafe-generation-input-status');
  if(rows.some(({item})=>item.word!==first.word||item.pos!==first.pos||item.meaning!==first.meaning||!compatibleIdentity(item,first)))issues.push('conflicting-base-extra-target');
  if(issues.length){conflicts.push({id,word:first?.word,issues,origins:rows.map(x=>x.origin),targets:rows.map(x=>clone(x.item))});continue;}
  const item=clone(first);item.sourceRefs=unique(rows.flatMap(x=>list(x.item.sourceRefs)));item.bookIds=[...new Set(rows.flatMap(x=>[...list(x.item.bookIds),...list(x.item.sourceRefs).map(r=>r.bookId)]).filter(Boolean))].sort();
  item.familyQueueOrigins=rows.map(({item,origin})=>({origin,targetHash:hash(item),sourceReview:clone(item.sourceReview??null)}));
  item.familyMergedEvidence=rows.map(({item,origin})=>({origin,referenceSelection:clone(item.referenceSelection??null),metadataReview:clone(item.metadataReview??null),dictionaryEvidence:clone(item.dictionaryEvidence??null),hint:item.hint??''}));
  merged.push(item);
 }
 const spellingGroups=new Map();for(const item of merged){const k=normalize(item.word);if(!spellingGroups.has(k))spellingGroups.set(k,[]);spellingGroups.get(k).push(item);}
 const duplicateSpellings=new Set([...spellingGroups].filter(([,a])=>a.length>1).map(([k])=>k));
 return {items:merged.filter(item=>{if(!duplicateSpellings.has(normalize(item.word)))return true;conflicts.push({id:item.id,word:item.word,issues:['duplicate-normalized-target-spelling'],target:item});return false;}),conflicts};
}

/** Pure planning API. queuedInputs contain only pinned/planned queue items,
 * never bank.references; reserved means owned, not generated or complete. */
export function prepareFamilyQueues({targets,extraTargets={items:[]},canonicalEntries=[],publishedWords={},publishedIds=[],queuedInputs=[],references=[]}={}){
 if(!Array.isArray(targets?.items)||!Array.isArray(extraTargets?.items)||!Array.isArray(canonicalEntries)||!Array.isArray(queuedInputs))throw new Error('需要targets/extraTargets.items、canonicalEntries及queuedInputs');
 validateReferenceBank(references,{max:20000});
 const merged=mergeTargets(targets,extraTargets),owners=[],byId=new Map(),byName=new Map();
 const register=owner=>{owners.push(owner);if(!byId.has(owner.id))byId.set(owner.id,[]);byId.get(owner.id).push(owner);for(const name of names(owner.entry)){if(!byName.has(name))byName.set(name,[]);byName.get(name).push(owner);}};
 for(const raw of canonicalEntries){const entry=raw?.entry??raw;if(!text(entry?.id)||!text(entry.word))continue;register({id:entry.id,entry,kind:'canonical',complete:completeEntry(entry),file:raw?.entry?raw.file??null:null,fileSHA:raw?.entry?raw.fileSHA??null:null,entryHash:completeEntry(entry)?entryHash(entry):hash(entry)});}
 for(const [id,word] of Object.entries(publishedWords))if(text(word?.word)&&!owners.some(o=>names(o.entry).includes(normalize(word.word))))register({id,entry:{...word,id,status:'published'},kind:'published-flat',complete:completeFlat(word),file:'current-published-catalog',entryHash:hash(word)});
 const queuedById=new Map(),queuedByName=new Map();let ignoredReferenceRows=0;
 for(const source of queuedInputs)for(const item of list(source.items)){
  if(item?.status==='reference'){ignoredReferenceRows++;continue;}
  if(!text(item?.word)||!text(item.id??item.word))continue;
  const owner={id:item.id??item.word,word:item.word,variants:list(item.variants),caseSensitive:!!item.caseSensitive,file:source.file??null,fileSHA:source.sha256??null,targetHash:hash(item),kind:'queued-reservation',contentComplete:false};
  if(!queuedById.has(owner.id))queuedById.set(owner.id,[]);queuedById.get(owner.id).push(owner);
  for(const name of names(owner)){if(!queuedByName.has(name))queuedByName.set(name,[]);queuedByName.get(name).push(owner);}
 }
 const actual={...publishedWords},ambiguousIds=new Set();
 for(const owner of owners.filter(o=>o.kind==='canonical'&&o.complete))for(const [id,word] of Object.entries(entriesToWords([owner.entry],{statuses:[owner.entry.status]}))){if(actual[id]&&hash(actual[id])!==hash(word)&&!Object.hasOwn(publishedWords,id))ambiguousIds.add(id);actual[id]=word;}
 for(const id of ambiguousIds)delete actual[id];
 const missing=new Set(Object.entries(actual).filter(([,w])=>!completeFlat(w)||list(w.distractors).some(id=>!completeFlat(actual[id]))).map(([id])=>id));
 for(let changed=true;changed;){changed=false;for(const [id,w] of Object.entries(actual))if(!missing.has(id)&&list(w.distractors).some(d=>missing.has(d))){missing.add(id);changed=true;}}
 const plan={schema:1,kind:'family-queue-refresh',humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false,sourceRole:'family',includedInFormalDenominator:false,
  queues:{nvaGenerate:{schema:1,kind:'family-nva-generation-input',mode:'generate',humanReviewed:false,publicationApproved:false,sourceRole:'family',includedInFormalDenominator:false,items:[]},referenceGenerate:{schema:1,kind:'family-reference-generation-input',mode:'generate',humanReviewed:false,publicationApproved:false,sourceRole:'family',includedInFormalDenominator:false,requiresClosure:true,references:clone(references),items:[]}},
  retained:[],reserved:[],blocked:clone(merged.conflicts),preflight:[],referenceBank:clone(references)};
 const historical=new Set(publishedIds);
 for(const target of merged.items){
  const candidates=unique(names(target).flatMap(k=>byName.get(k)??[])),idOwners=byId.get(target.id)??[],queued=unique([...list(queuedById.get(target.id)),...names(target).flatMap(k=>queuedByName.get(k)??[])]),issues=[];
  if(idOwners.some(o=>!names(o.entry).some(k=>names(target).includes(k))))issues.push('canonical-ID-owned-by-different-spelling');
  if(queued.some(o=>o.id===target.id&&!names(o).some(k=>names(target).includes(k))))issues.push('queued-ID-owned-by-different-spelling');
  if(candidates.some(o=>(o.entry.caseSensitive||target.caseSensitive)&&o.entry.word!==target.word&&normalize(o.entry.word)===normalize(target.word)))issues.push('case-sensitive-lexeme-mapping-needs-review');
  if(candidates.length>1||idOwners.length>1)issues.push('multiple-canonical-owners');
  const sidecar={id:target.id,word:target.word,requestedBookIds:clone(target.bookIds??[]),sourceRefs:clone(target.sourceRefs),sourceRole:'family',includedInFormalDenominator:false,sourceCoverageResolved:false,origins:clone(target.familyQueueOrigins)};
  if(issues.length){plan.blocked.push({...sidecar,issues,canonicalOwners:candidates.map(o=>({id:o.id,file:o.file,entryHash:o.entryHash})),queuedOwners:queued});continue;}
  if(candidates.length){const owner=candidates[0];if(!owner.complete){plan.blocked.push({...sidecar,issues:['incomplete-canonical-owner-not-a-complete-course'],canonicalOwner:{id:owner.id,file:owner.file,status:owner.entry.status,contentHash:owner.entryHash},contentComplete:false});continue;}
   const selected=owner.kind==='published-flat'?compatiblePos(owner.entry.pos)===target.pos&&normalize(owner.entry.meaning)===normalize(target.meaning):sameSense(target,owner.entry);
   plan.retained.push({...sidecar,disposition:owner.entry.status==='published'?'reuse-existing-published-word':'reuse-existing-draft-word',existingEntryId:owner.id,file:owner.file,fileSHA:owner.fileSHA??null,entryHash:owner.entryHash,status:owner.entry.status,contentComplete:true,selectedSenseExactMatch:selected,requiresSenseMappingReview:!selected,dependenciesClosed:owner.kind==='published-flat'?!missing.has(owner.id):Object.keys(entriesToWords([owner.entry],{statuses:[owner.entry.status]})).every(id=>!missing.has(id)),humanReviewed:false,publicationApproved:false});continue;
  }
  if(historical.has(target.id)){plan.blocked.push({...sidecar,issues:['historical-published-ID-without-reusable-course'],contentComplete:false});continue;}
  if(queued.length){plan.reserved.push({...sidecar,disposition:'deferred-to-existing-queued-owner',queuedOwners:queued,contentComplete:false,generated:false});continue;}
  const metadata={...clone(target.metadataReview??{}),...target.dictionaryEvidence&&{dictionaryEvidence:clone(target.dictionaryEvidence)},...target.familyMergedEvidence.length>1&&{mergedEvidence:clone(target.familyMergedEvidence)}};
  // Forward the full evidence once through the existing metadata wrapper;
  // repeating the same long object in notes and instructions wastes tokens.
  const generationNotes=[target.hint??'','Selected family sense evidence (editorial proposal, not human approval): '+JSON.stringify(target.referenceSelection??{}),'Follow the complete metadataRecheckInstructions. Generate only this exact spelling/POS/sense. Family links never add to the official main denominator. Recompute US/UK IPA and real inflections; do not copy the parent paradigm.'];
  const item={...clone(target),generationNotes,metadataRecheckInstructions:metadata,metadataRequiresFreshReview:true,requiresClosure:!['n.','v.','adj.'].includes(target.pos),familyQueueTargetHash:hash(target),humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false};delete item.existingEntry;
  const route=['n.','v.','adj.'].includes(item.pos)?'nvaGenerate':'referenceGenerate';
  try{const bank=route==='nvaGenerate'?buildCandidateBank([item],{publishedWords,seed:'family-queue-preflight-v1'}):buildReferenceCandidateBank([item],{references,seed:'family-queue-preflight-v1'});const messages=route==='nvaGenerate'?compactGenerationMessages([item],{publishedWords,candidateBank:bank}):referenceGenerationMessages([item],{referenceBank:bank});
   plan.preflight.push({id:item.id,route,samePosCandidates:bank.filter(x=>x.pos===item.pos).length,messageBytes:Buffer.byteLength(JSON.stringify(messages),'utf8'),metadataInstructionBytes:Buffer.byteLength(JSON.stringify({generationNotes,metadataRecheckInstructions:metadata}),'utf8'),candidateIds:bank.map(x=>x.id)});plan.queues[route].items.push(item);
  }catch(error){plan.blocked.push({...sidecar,issues:['generation-preflight-failed: '+error.message],contentComplete:false});}
 }
 plan.referenceAvailability=references.map(ref=>{const word=actual[ref.id],matches=completeFlat(word)&&normalize(word.word)===normalize(ref.word)&&compatiblePos(word.pos)===ref.pos&&normalize(word.meaning)===normalize(ref.meaning);return {id:ref.id,word:ref.word,pos:ref.pos,contentComplete:!!matches,dependenciesClosed:!!matches&&!missing.has(ref.id),status:matches?(missing.has(ref.id)?'complete-content-dependencies-pending':'complete-content-available'):(queuedById.has(ref.id)?'queued-reference-dependency-not-complete':word?'reference-sense-mismatch':'reference-only-not-complete'),sourceRefs:clone(ref.sourceRefs)};});
 plan.counts={baseTargets:targets.items.length,extraTargets:extraTargets.items.length,mergedUniqueTargets:merged.items.length,inputConflicts:merged.conflicts.length,nvaGenerate:plan.queues.nvaGenerate.items.length,referenceGenerate:plan.queues.referenceGenerate.items.length,retained:plan.retained.length,reserved:plan.reserved.length,blocked:plan.blocked.length,referenceRows:references.length,referenceCompleteContent:plan.referenceAvailability.filter(x=>x.contentComplete).length,referenceDependenciesClosed:plan.referenceAvailability.filter(x=>x.dependenciesClosed).length,referenceOnlyOrMismatch:plan.referenceAvailability.filter(x=>!x.contentComplete).length,ignoredReferenceOwnershipRows:ignoredReferenceRows,mainDenominatorAdded:0};
 plan.referenceClosure={status:'pending-actual-generated-entry-closure-review',complete:false,requiresCheckReferenceClosure:true,note:'The bank is source reference data. Availability is audited separately; it is not proof that future generated entries and their selected dependencies form a complete course.'};
 return plan;
}

function projectFile(root,file,{existing=true}={}){
 const absolute=path.resolve(root,file),relative=path.relative(root,absolute);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('路径必须位于项目内');
 let current=root;for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('不允许链接路径');}
 if(existing&&!fs.existsSync(absolute))throw new Error('输入不存在：'+relative);return {absolute,relative:relative.split(path.sep).join('/')};
}
function jsonInput(root,file,snapshots){const p=projectFile(root,file);if(!p.relative.endsWith('.json')||/(?:^|\/)(?:state|.*ledger.*|sol-cost.*)\.json$/i.test(p.relative))throw new Error('只读明确的JSON输入，不读取paid state或ledger');const bytes=fs.readFileSync(p.absolute);snapshots.set(p.relative,{sha256:sha(bytes),bytes});return {file:p.relative,sha256:sha(bytes),value:JSON.parse(bytes.toString('utf8'))};}
function jsonFiles(root,relative,{manifestOnly=false}={}){const p=projectFile(root,relative,{existing:false});if(!fs.existsSync(p.absolute))return [];const out=[];for(const entry of fs.readdirSync(p.absolute,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(entry.isSymbolicLink())throw new Error('不允许链接目录');const name=p.relative+'/'+entry.name;if(entry.isDirectory())out.push(...jsonFiles(root,name,{manifestOnly}));else if(entry.isFile()&&(manifestOnly?entry.name==='manifest.json':entry.name.endsWith('.json')))out.push(name);}return out;}
export function defaultQueuedFiles(jobDir='.local/vocabulary-openai/full-20261203'){
 const base='.local/vocabulary-openai/';return [jobDir+'/primary-manifest.json',base+'editorial-nva-20261203.json',jobDir+'/plan/repair.json',base+'editorial-numbered-common-20261203.json',base+'reference-stage-plan.json',base+'dictionary-gap-stage.json',base+'source-anomaly-stage.json',base+'xray-stage.json',base+'printed-extra-stage.json',...['generationMissing','reviewExisting','repairExisting'].map(x=>base+'primary-closeout-final/'+x+'.json'),...['nvaGenerate','nvaRepair','referenceGenerate','referenceRepair'].map(x=>base+'common-priority-final/'+x+'.json')];
}
function assertJobUnlocked(root,jobDir){
 for(const name of ['master.lock','supervisor.lock','finish.lock'])if(fs.existsSync(projectFile(root,jobDir+'/'+name,{existing:false}).absolute))throw new Error('任务仍有协调锁，不能final pin：'+name);
 const scan=relative=>{const p=projectFile(root,relative,{existing:false});if(!fs.existsSync(p.absolute))return;for(const entry of fs.readdirSync(p.absolute,{withFileTypes:true})){if(entry.isSymbolicLink())throw new Error('不允许链接任务目录');const file=p.relative+'/'+entry.name;if(entry.isDirectory())scan(file);else if(entry.isFile()&&['state.json.lock','state.lock'].includes(entry.name))throw new Error('任务仍有state锁，不能final pin：'+file);}};scan(jobDir);
}
function explicitEmptyPhase(value){
 if(value.empty===true||value.target===0||value.count===0||Array.isArray(value.items)&&value.items.length===0)return true;
 // The production controller uses an explicit zero-runnable marker rather
 // than a completedAt field: every input was deferred or non-runnable.
 return Number.isSafeInteger(value.inputCount)&&value.inputCount>=0&&Number.isSafeInteger(value.skippedNonRunnable)&&value.skippedNonRunnable>=0&&Array.isArray(value.priorityDeferred)
  &&value.priorityDeferred.every(x=>text(x?.id)&&text(x.reason)&&compatiblePos(x.pos))&&new Set(value.priorityDeferred.map(x=>x.id)).size===value.priorityDeferred.length
  &&value.inputCount-value.priorityDeferred.length-value.skippedNonRunnable===0;
}
function verifySettled(root,jobDir,proof,snapshots){
 if(!proof||!Array.isArray(proof.phaseSummaries)||!Array.isArray(proof.controllerLogs)||!proof.controllerLogs.length)throw new Error('final pin需要显式settledProof的phaseSummaries/controllerLogs');
 assertJobUnlocked(root,jobDir);
 const required=[jobDir+'/summary.json',...SETTLED_STAGES.map(stage=>jobDir+'/secondary/'+stage)];
 const bound=[];
 for(const expected of required){const candidates=proof.phaseSummaries.filter(x=>expected.endsWith('.json')?projectFile(root,x.file).relative===projectFile(root,expected).relative:[expected+'/summary.json',expected+'/empty-phase.json'].includes(projectFile(root,x.file).relative));if(candidates.length!==1)throw new Error('settledProof缺少或重复阶段：'+expected);const input=jsonInput(root,candidates[0].file,snapshots);if(input.sha256!==candidates[0].sha256)throw new Error('settledProof摘要hash不匹配');
  if(input.file.endsWith('/empty-phase.json')){if(!explicitEmptyPhase(input.value))throw new Error('空阶段证据无明确零可派发目标标记');}
  else {const target=input.value.targetCount??input.value.target,processed=input.value.processed;if(!Number.isSafeInteger(target)||target<0||processed!==target||Object.values(input.value.chunks??{}).some(x=>x.status!=='complete'))throw new Error('阶段尚未全部派发停稳：'+input.file);}
  bound.push({file:input.file,sha256:input.sha256});
 }
 let finished=false;const logs=[];for(const item of proof.controllerLogs){const p=projectFile(root,item.file);if(!p.relative.startsWith('.local/')||!/[.](?:log|jsonl)$/.test(p.relative))throw new Error('controllerLogs必须是项目.local日志');const bytes=fs.readFileSync(p.absolute);if(sha(bytes)!==item.sha256)throw new Error('controller log hash不匹配');const last=bytes.toString('utf8').trim().split(/\r?\n/).filter(Boolean).at(-1);let event;try{event=JSON.parse(last);}catch{}if((event?.event??event?.type)==='paid_closeout_walk_finished'&&event.exitCode===0)finished=true;logs.push({file:p.relative,sha256:item.sha256});snapshots.set(p.relative,{sha256:item.sha256,bytes});}
 if(!finished)throw new Error('finish日志末未证明paid_closeout_walk_finished exitCode 0');return {phaseSummaries:bound,controllerLogs:logs,proves:'dispatch-settled-only-not-content-quality'};
}

/** Filesystem API. Default is a nonfinal snapshot in a new .local directory.
 * Final output requires explicit assertion, hash-bound settled evidence, and
 * absence of master/supervisor/finish locks. No lock is removed by this tool. */
export function main({root=ROOT,targetsFile=FAMILY_TARGETS_FILE,extraTargetsFile,referenceFile='.local/vocabulary-openai/reference-stage-plan.json',jobDir='.local/vocabulary-openai/full-20261203',queuedFiles,outDir,assertSettled=false,settledProof,settledProofFile}={}){
 root=fs.realpathSync(root);jobDir=projectFile(root,jobDir,{existing:false}).relative;
 const snapshots=new Map(),targets=jsonInput(root,targetsFile,snapshots),extra=extraTargetsFile?jsonInput(root,extraTargetsFile,snapshots):null,reference=jsonInput(root,referenceFile,snapshots);
 if(settledProofFile)settledProof=jsonInput(root,settledProofFile,snapshots).value;
 const finalRequested=!!outDir&&projectFile(root,outDir,{existing:false}).relative.split('/').some(x=>x.toLowerCase()==='family-final');if(finalRequested&&!assertSettled)throw new Error('family-final必须显式assertSettled及停稳证据');
 if(outDir){const destination=projectFile(root,outDir,{existing:false});if(!destination.relative.startsWith('.local/')||fs.existsSync(destination.absolute))throw new Error('输出必须为新的项目.local子目录');}
 const settled=assertSettled?verifySettled(root,jobDir,settledProof,snapshots):null;
 const canonicalFileList=['content/words','content/drafts'].flatMap(directory=>jsonFiles(root,directory)).sort();
 const canonicalEntries=[];for(const file of canonicalFileList){const input=jsonInput(root,file,snapshots);if(!Array.isArray(input.value))throw new Error('canonical词条文件必须是数组');for(const entry of input.value)canonicalEntries.push({entry,file:input.file,fileSHA:input.sha256});}
 const pubs=canonicalEntries.filter(x=>x.entry.status==='published').map(x=>x.entry),errors=validateEntries(pubs);if(errors.length)throw new Error('已发布内容结构无效：'+errors.join(';'));
 const publishedWords=entriesToWords(pubs,{statuses:['published']});const legacy=projectFile(root,'content/words.txt',{existing:false});if(fs.existsSync(legacy.absolute)){const bytes=fs.readFileSync(legacy.absolute);snapshots.set(legacy.relative,{sha256:sha(bytes),bytes});for(const [id,word] of Object.entries(parseWords(bytes.toString('utf8')))){if(publishedWords[id])throw new Error('legacy发布ID重复');publishedWords[id]=word;}}
 const idsFile=projectFile(root,'content/published-ids.json',{existing:false}),publishedIds=fs.existsSync(idsFile.absolute)?jsonInput(root,idsFile.relative,snapshots).value:[];
 const queuedInputs=[];const discoveredManifests=jsonFiles(root,jobDir+'/secondary',{manifestOnly:true}),queuePaths=[...new Set([...(queuedFiles??defaultQueuedFiles(jobDir)),...discoveredManifests])];
 for(const file of queuePaths){const p=projectFile(root,file,{existing:false});if(p.relative.split('/').includes('family-final')||outDir&&p.relative.startsWith(projectFile(root,outDir,{existing:false}).relative+'/'))continue;if(!fs.existsSync(p.absolute))continue;const input=jsonInput(root,p.relative,snapshots);if(!Array.isArray(input.value.items))throw new Error('queued ownership需要items数组（不能传reference bank）：'+input.file);queuedInputs.push({file:input.file,sha256:input.sha256,items:input.value.items});}
 const plan=prepareFamilyQueues({targets:targets.value,extraTargets:extra?.value,canonicalEntries,publishedWords,publishedIds,queuedInputs,references:reference.value.references??reference.value});
 plan.inputEvidence={base:{file:targets.file,sha256:targets.sha256},extra:extra?{file:extra.file,sha256:extra.sha256}:null,reference:{file:reference.file,sha256:reference.sha256},canonicalFiles:[...new Set(canonicalEntries.map(x=>x.file))].map(file=>({file,sha256:snapshots.get(file).sha256})),queuedFiles:queuedInputs.map(x=>({file:x.file,sha256:x.sha256}))};
 plan.dispatchSettled=!!settled;plan.settledProof=settled;plan.finalPinPolicy='Explicit settled evidence proves dispatch stopped, never that failed outputs or reference-only rows are complete. Reserved and blocked words remain unresolved work.';
 const changedCanonical=[];for(const [file,input] of snapshots)if(sha(fs.readFileSync(projectFile(root,file).absolute))!==input.sha256){if(assertSettled||!canonicalFileList.includes(file))throw new Error('读取期间输入发生变化，请刷新重试：'+file);changedCanonical.push(file);}
 const latestCanonical=['content/words','content/drafts'].flatMap(directory=>jsonFiles(root,directory)).sort(),latestManifests=jsonFiles(root,jobDir+'/secondary',{manifestOnly:true});
 const inventoryChanged=stable(latestCanonical)!==stable(canonicalFileList)||stable(latestManifests)!==stable(discoveredManifests);
 if(assertSettled&&inventoryChanged)throw new Error('停稳预检期间ownership文件清单变化，请刷新重试');
 plan.ownershipSnapshot={preflightOnly:!assertSettled,changedCanonicalFilesDuringPlanning:changedCanonical,fileInventoryChangedDuringPlanning:inventoryChanged,requiresFreshSettledRefreshBeforeDispatch:!assertSettled,note:'Active generation may advance during a preview. Final pin requires a new, unchanged ownership snapshot after dispatch settles.'};
 for(const queue of Object.values(plan.queues))queue.preflightOnly=!assertSettled;
 if(outDir){const destination=projectFile(root,outDir,{existing:false});if(fs.existsSync(destination.absolute))throw new Error('输出目录在预检期间出现');
  const temporary=projectFile(root,destination.relative+'.prepare-'+randomUUID(),{existing:false});fs.mkdirSync(temporary.absolute,{recursive:true});
  const put=(name,value)=>{const bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');fs.writeFileSync(path.join(temporary.absolute,name),bytes,{flag:'wx'});return {file:destination.relative+'/'+name,sha256:sha(bytes)};};
  const outputs={};for(const [name,queue] of Object.entries(plan.queues))outputs[name]=put(name+'.json',queue);outputs.references=put('references.json',{schema:1,kind:'real-source-reference-bank',humanReviewed:false,publicationApproved:false,references:plan.referenceBank});
  plan.outputs=outputs;put('report.json',plan);put('plan.json',plan);
  if(assertSettled)assertJobUnlocked(root,jobDir);
  // Both absolute paths were verified inside this project's .local tree;
  // publish a wholly new snapshot atomically, never move/delete a live run.
  if(fs.existsSync(destination.absolute))throw new Error('输出目录在提交前出现');fs.renameSync(temporary.absolute,destination.absolute);
 }
 return plan;
}
export function parseFamilyQueueArgs(argv){const options={};for(let i=0;i<argv.length;i++){const flag=argv[i];if(flag==='--assert-settled'){options.assertSettled=true;continue;}const key={'--root':'root','--targets':'targetsFile','--extra-targets-file':'extraTargetsFile','--references':'referenceFile','--job-dir':'jobDir','--out-dir':'outDir','--settled-proof':'settledProofFile'}[flag],value=argv[++i];if(flag==='--queued'&&value){(options.queuedFiles??=[]).push(value);continue;}if(!key||!value)throw new Error('参数无效：'+flag);options[key]=value;}return options;}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)console.log(JSON.stringify(main(parseFamilyQueueArgs(process.argv.slice(2))).counts));
