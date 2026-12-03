// Read-only inputs for the final common-sense stages. Never dispatches,
// overwrites canonical drafts, publishes, or creates human review evidence.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';
import {buildCandidateBank} from './vocabulary-batch-protocol.mjs';
import {validateReferenceBank,buildReferenceCandidateBank} from './vocabulary-reference-protocol.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
export const FINAL_TARGETS_FILE='.local/vocabulary-openai/common-sense-final-targets.json';
const sha=value=>createHash('sha256').update(value).digest('hex');
const jsonHash=value=>sha(JSON.stringify(value));
const clone=value=>structuredClone(value);
const list=value=>Array.isArray(value)?value:[];
const text=value=>typeof value==='string'&&!!value.trim();
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const stable=value=>Array.isArray(value)?'['+value.map(stable).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+stable(value[key])).join(',')+'}':JSON.stringify(value);
const same=(a,b)=>stable(a)===stable(b);
const queueNames=['nvaGenerate','nvaRepair','referenceGenerate','referenceRepair','conflicts'];
const defaults={kind:'word',caseSensitive:false,variants:[],version:1};
const identityFields=['kind','caseSensitive','variants','version'];
function identityErrors(target,entry){
 const errors=[];if(target.word!==entry.word)errors.push('word-identity-mismatch');
 for(const field of identityFields)if(Object.hasOwn(target,field)&&!same(target[field],entry[field]??defaults[field]))errors.push('identity-mismatch:'+field);
 return errors;
}
function metadataProblems(target,entry){
 const banned=list(target.metadataReview?.forms?.mustNotCopyForSelectedSense),issues=[];
 for(const form of list(entry.forms))if(banned.includes(form))issues.push('禁止沿用旧词性forms：'+form);
 const legacy=target.metadataReview?.phonetic?.referencePronunciation??target.reference?.pronunciation;
 if(text(legacy?.ipa)&&legacy.variety==='unspecified'){
  const normalize=value=>String(value??'').trim().replace(/^\/(.*)\/$/u,'$1');
  const phonetic=entry.senses[0]?.phonetic??entry.phonetic;
  if(['us','uk'].some(variety=>normalize(phonetic?.[variety])===normalize(legacy.ipa)))issues.push('旧未分US/UK的IPA不能充当新词性读音复核证据');
 }
 if(entry.senses[0]?.pos!==target.pos||entry.senses[0]?.meaning!==target.meaning)issues.push('必须改为明确指定的常用首义与词性');
 return issues;
}
function acceptedOverlay(target,entry,evidence,sourceHash,targetFile){
 for(const source of evidence){
  const {manifest,state}=source;
  if(source.locked||source.complete!==true||!hex(source.manifestSHA)||!hex(source.stateSHA)||manifest?.stage!=='primary-generation-gaps'||manifest.mode!=='generate'||manifest.priorityOverrides?.sourceHash!==sourceHash||state?.kind!=='compact-openai-vocabulary'||state.mode!=='generate'||!state.lastRun||state.lastRun.stopped!==null)continue;
  const originals=list(manifest.items).filter(value=>(value.id??value.word)===target.id);
  if(originals.length!==1||originals[0].commonSenseCorrectionSource!==targetFile||!['word','pos','meaning','hint','reference'].every(key=>same(originals[0][key],target[key])))continue;
  if(source.inputIds&&!source.inputIds.includes(target.id))continue;
  const accepted=list(state.accepted).filter(row=>row.entry?.id===target.id);
  if(accepted.length!==1||list(state.rejected).some(row=>row.entry?.id===target.id))continue;
  const row=accepted[0];if(row.entry.status!=='draft'||validateEntries([row.entry]).length||row.entryHash!==entryHash(row.entry)||row.entryHash!==entryHash(entry))continue;
  return {kind:'common-sense-overlay-machine-acceptance',manifestFile:source.manifestFile??null,manifestSHA:source.manifestSHA,stateFile:source.stateFile??null,stateSHA:source.stateSHA,sourceHash,sourcePath:targetFile,entryHash:row.entryHash,humanReviewed:false,publicationApproved:false};
 }
 return null;
}

export function prepareCommonSenseQueues({targets,canonicalDrafts=[],publishedWords={},publishedIds=[],references=[],overlayEvidence=[],targetFile=FINAL_TARGETS_FILE}={}){
 if(!Array.isArray(targets?.items)||!Array.isArray(canonicalDrafts)||!Array.isArray(references))throw new Error('需要targets.items、canonicalDrafts与references数组');
 validateReferenceBank(references,{max:20000});
 const sourceHash=jsonHash(targets),plan={schema:1,kind:'common-sense-stage-queues',humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false,source:{path:targetFile,sourceHash},queues:{},retained:[],references:clone(references)};
 for(const name of queueNames)plan.queues[name]={schema:1,kind:name,mode:name.endsWith('Generate')?'generate':name.endsWith('Repair')?'repair':null,humanReviewed:false,publicationApproved:false,...name.startsWith('reference')&&{requiresClosure:true,references:clone(references)},items:[]};
 const byId=new Map(),targetGroups=new Map(),protectedIds=new Set([...Object.keys(publishedWords),...Object.values(publishedWords).map(word=>word.entryId).filter(Boolean),...publishedIds]);
 for(const raw of canonicalDrafts){const entry=raw?.entry??raw;if(!entry?.id)continue;if(!byId.has(entry.id))byId.set(entry.id,[]);byId.get(entry.id).push({entry,file:raw?.entry?raw.file??null:null,fileSHA:raw?.entry?raw.fileSHA??null:null});}
 for(const target of targets.items){if(!text(target?.id)||!text(target.word))throw new Error('target缺少id/word');if(!targetGroups.has(target.id))targetGroups.set(target.id,[]);targetGroups.get(target.id).push(target);}
 for(const [id,values] of targetGroups){
  const target=values[0],owners=byId.get(id)||[],existing=owners[0]?.entry??null;
  const metadata=clone(target.metadataReview??{}),generationNotes=[target.hint??'',target.reason??'','Recompute US/UK IPA for this exact taught POS/sense. Do not copy an unspecified legacy pronunciation into a US/UK pair.','Recheck all inflections for this taught sense; old forms are not approved by an unchanged spelling.'].filter(Boolean);
  const item={...clone(target),input:clone(target),generationNotes,metadataRecheckInstructions:metadata,metadataRequiresFreshReview:true,commonSenseCorrectionSource:targetFile,commonSenseSourceHash:sourceHash,existingEntry:existing?clone(existing):null,originalEntryHash:existing?entryHash(existing):null,canonicalFiles:owners.map(owner=>owner.file).filter(Boolean),canonicalFileSHAs:owners.map(owner=>({file:owner.file,sha256:owner.fileSHA})),humanReviewed:false,publicationApproved:false,canonicalReplacementApproved:false};
  const conflict=[];
  if(values.length!==1)conflict.push('duplicate-target-ID');if(owners.length>1)conflict.push('duplicate-canonical-ID');if(protectedIds.has(id))conflict.push('published-or-historical-ID');
  if(!['n.','v.','adj.','adv.'].includes(target.pos)||!text(target.meaning)||!text(target.hint))conflict.push('missing-or-unsupported-common-sense-selection');
  if(existing){if(existing.status!=='draft')conflict.push('canonical-is-not-draft');conflict.push(...validateEntries([existing]),...identityErrors(target,existing));if(existing.senses?.length!==1)conflict.push('repair-requires-single-sense-draft');
   // Preserve field presence as well as values for the strict draft merge gate.
   for(const field of identityFields){if(Object.hasOwn(existing,field))item[field]=clone(existing[field]);else delete item[field];}
  }
  if(conflict.length){item.issues=[...new Set(conflict)];plan.queues.conflicts.items.push(item);continue;}
  const problems=existing?metadataProblems(target,existing):[];
  const proof=existing&&!problems.length?acceptedOverlay(target,existing,overlayEvidence,sourceHash,targetFile):null;
  if(proof){plan.retained.push({...item,overlayEvidence:proof,disposition:'existing-machine-accepted-common-sense-overlay',machineAcceptanceNotHumanApproval:true});continue;}
  const name=(target.pos==='adv.'?'reference':'nva')+(existing?'Repair':'Generate');
  item.repairIssues=[...generationNotes,'Full sense-metadata review instructions (not approval): '+JSON.stringify(metadata),...problems];
  if(existing)item.repairIssues.push('Keep lexical identity and version. Replace any inherited phonetic/forms not verified for the selected sense. Prior draft IPA: '+JSON.stringify(existing.senses[0].phonetic??existing.phonetic??null)+'; prior forms: '+JSON.stringify(existing.forms??[]));
  try{if(target.pos==='adv.')buildReferenceCandidateBank([item],{references,seed:'common-sense-queue-v1'});else buildCandidateBank([item],{publishedWords,seed:'common-sense-queue-v1'});}catch(error){item.issues=['candidate-bank-unavailable: '+error.message];plan.queues.conflicts.items.push(item);continue;}
  item.issues=existing?['Fresh common-sense content, US/UK IPA and forms review required.',...problems]:['No canonical draft exists; generate the selected common teaching sense.'];
  plan.queues[name].items.push(item);
 }
 const assigned=[...Object.values(plan.queues).flatMap(queue=>queue.items),...plan.retained];if(new Set(assigned.map(item=>item.id)).size!==assigned.length)throw new Error('common-sense队列ID不互斥');
 plan.counts={targets:targets.items.length,uniqueTargets:targetGroups.size,...Object.fromEntries(queueNames.map(name=>[name,plan.queues[name].items.length])),retained:plan.retained.length,references:references.length};
 plan.execution={generation:'Use generationNotes AND complete metadataRecheckInstructions in stage-specific generation messages; core hint truncation alone is insufficient.',repair:'Use wrapper items in mode repair. existingEntry and originalEntryHash bind later canonical replacement; no automatic merge.',reference:'Use source-reference quality adapter and these real reference rows; dependencies remain pending until closure.',retained:'Only hash-bound accepted primary-generation-gaps common-sense overlays; machine acceptance is not human approval.'};return plan;
}

function readJSON(root,file){const absolute=path.resolve(root,file),relative=path.relative(root,absolute);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('输入必须位于项目内');let current=root;for(const part of relative.split(path.sep)){current=path.join(current,part);if(fs.lstatSync(current).isSymbolicLink())throw new Error('不允许链接输入');}const bytes=fs.readFileSync(absolute);return {value:JSON.parse(bytes.toString('utf8')),file:relative.split(path.sep).join('/'),sha256:sha(bytes)};}
function files(root,relative){const dir=path.join(root,relative);if(!fs.existsSync(dir))return [];const out=[];if(fs.lstatSync(dir).isSymbolicLink())throw new Error('不允许链接目录');for(const entry of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(entry.isSymbolicLink())throw new Error('不允许链接内容');const name=relative+'/'+entry.name;if(entry.isDirectory())out.push(...files(root,name));else if(entry.isFile()&&entry.name.endsWith('.json'))out.push(name);}return out;}
export function main({root=ROOT,targetsFile=FINAL_TARGETS_FILE,referenceFile='.local/vocabulary-openai/reference-stage-plan.json',jobDir='.local/vocabulary-openai/full-20261203',publishedBankFile,outDir}={}){
 root=fs.realpathSync(root);const targets=readJSON(root,targetsFile),reference=readJSON(root,referenceFile),bank=readJSON(root,publishedBankFile??path.join(jobDir,'published-bank.json'));
 const canonicalDrafts=[];for(const file of files(root,'content/drafts')){const data=readJSON(root,file);if(!Array.isArray(data.value))throw new Error('canonical草稿必须为数组');for(const entry of data.value)canonicalDrafts.push({entry,file:data.file,fileSHA:data.sha256});}
 const publishedFile='content/published-ids.json',publishedIds=fs.existsSync(path.join(root,publishedFile))?readJSON(root,publishedFile).value:[],overlayEvidence=[],stage=path.join(jobDir,'secondary/primary-generation-gaps');
 if(fs.existsSync(path.resolve(root,stage,'manifest.json'))&&fs.existsSync(path.resolve(root,stage,'summary.json'))){
  const manifest=readJSON(root,path.join(stage,'manifest.json')),summary=readJSON(root,path.join(stage,'summary.json'));
  if(summary.value.manifestHash===jsonHash(manifest.value))for(const [chunk,status] of Object.entries(summary.value.chunks||{}))if(status.status==='complete'&&/^\d{4}$/.test(chunk)&&Number(chunk)>0){
   const file=path.join(stage,chunk,'state.json');if(!fs.existsSync(path.resolve(root,file))||fs.existsSync(path.resolve(root,file+'.lock')))continue;const state=readJSON(root,file),size=manifest.value.batchSize*5,offset=(Number(chunk)-1)*size;
   overlayEvidence.push({manifest:manifest.value,manifestFile:manifest.file,manifestSHA:manifest.sha256,state:state.value,stateFile:state.file,stateSHA:state.sha256,complete:true,inputIds:list(manifest.value.items).slice(offset,offset+size).map(item=>item.id??item.word)});
  }
 }
 const plan=prepareCommonSenseQueues({targets:targets.value,targetFile:targets.file,canonicalDrafts,publishedWords:bank.value.words,publishedIds,references:reference.value.references??reference.value,overlayEvidence});
 plan.evidence={targets:{path:targets.file,sha256:targets.sha256,jsonHash:jsonHash(targets.value)},references:{path:reference.file,sha256:reference.sha256},publishedBank:{path:bank.file,sha256:bank.sha256}};
 if(outDir){const destination=path.resolve(root,outDir),relative=path.relative(path.join(root,'.local'),destination);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||fs.existsSync(destination))throw new Error('--out-dir必须是新的项目.local子目录');let current=path.join(root,'.local');for(const part of relative.split(path.sep)){if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('不允许链接输出目录');current=path.join(current,part);}fs.mkdirSync(destination,{recursive:true});const put=(name,value)=>fs.writeFileSync(path.join(destination,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'});for(const [name,queue] of Object.entries(plan.queues))put(name+'.json',queue);put('references.json',{references:plan.references,humanReviewed:false,publicationApproved:false});put('plan.json',plan);}
 return plan;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const options={};for(let index=2;index<process.argv.length;index+=2){const flag=process.argv[index],value=process.argv[index+1],key={'--root':'root','--targets':'targetsFile','--references':'referenceFile','--job-dir':'jobDir','--published-bank':'publishedBankFile','--out-dir':'outDir'}[flag];if(!key||!value)throw new Error('参数无效');options[key]=value;}console.log(JSON.stringify(main(options).counts));
}
