// Read-only recovery inventory. No provider, credentials, ledger or state writes.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const hash=value=>createHash('sha256').update(value).digest('hex');
const idOf=item=>item.id??item.word;
export function buildPrimaryRecoveryPlan({manifest,summary={},states={},chunkSize=25}){
 if(!Array.isArray(manifest?.items)||!Number.isSafeInteger(chunkSize)||chunkSize<1)throw new Error('Invalid primary manifest or chunk size');
 const ids=manifest.items.map(idOf);if(ids.some(id=>typeof id!=='string'||!id)||new Set(ids).size!==ids.length)throw new Error('Primary manifest IDs must be unique');
 const manifestHash=hash(JSON.stringify(manifest.items));if(summary.manifestHash&&summary.manifestHash!==manifestHash)throw new Error('Summary manifest hash mismatch');
 const plan={schema:1,kind:'agent-recovery-plan',humanReviewed:false,notPublished:true,manifestHash,targetCount:ids.length,chunks:[],items:[],warnings:[]};
 for(let offset=0;offset<ids.length;offset+=chunkSize){
  const number=String(offset/chunkSize+1).padStart(4,'0'),expected=ids.slice(offset,offset+chunkSize),source=states[number],state=source?.state??source;
  const chunk={number,expectedCount:expected.length,masterStatus:summary.chunks?.[number]?.status??'unrecorded',sourcePath:source?.sourcePath??null,sourceSha256:source?.sourceSha256??null,sourceRunLockPresent:source?.locked===true,evidenceErrors:[]};plan.chunks.push(chunk);
  const records=new Map(),accepted=new Map(),rejected=new Map();
  if(state){
   if(state.kind!=='compact-openai-vocabulary')chunk.evidenceErrors.push('Unexpected state kind');
   for(const [batchId,record] of Object.entries(state.records||{}))for(const id of record.ids||[]){
    if(!expected.includes(id)||records.has(id))chunk.evidenceErrors.push('Unexpected or duplicate record ID: '+id);
    records.set(id,{batchId,record});
   }
   for(const [rows,map] of [[state.accepted||[],accepted],[state.rejected||[],rejected]])for(const row of rows){
    const id=row.entry?.id;if(!expected.includes(id)||map.has(id))chunk.evidenceErrors.push('Unexpected or duplicate output ID: '+id);map.set(id,row);
   }
  }
  for(const id of expected){
   const found=records.get(id),record=found?.record;let disposition,action,automaticGeneration=false;
   if(chunk.evidenceErrors.length||accepted.has(id)&&rejected.has(id)){disposition='evidence-conflict';action='Resolve source identity conflict offline';}
   else if(accepted.has(id)){disposition='accepted-draft';action='Keep existing draft; retain human publication gate';}
   else if(rejected.has(id)){disposition='rejected-draft';action='Reuse draft and paid judgements for offline reassessment or targeted repair';}
   else if(chunk.sourceRunLockPresent){disposition='active-or-locked-run';action='Do not recover or regenerate while this run lock exists; reassess a stopped snapshot';}
   else if(record?.reviewResponse){disposition='saved-review-response';action='Reparse the saved review and manifest offline; do not regenerate';}
   else if(record?.reviewRawResponse?.content){disposition='saved-review-raw';action='Inspect the saved raw review offline before buying another review';}
   else if(record?.normalizedEntries?.some(entry=>entry.id===id)){disposition=record.phase==='review'?'review-dispatch-uncertain':'saved-generated-draft';action='Keep generated draft; inspect review dispatch evidence and only repair the missing stage';}
   else if(record?.generateResponse){disposition='saved-generation-response';action='Salvage the saved generation response offline, preserving every existing entry';}
   else if(record?.generateRawResponse?.content){disposition='saved-generation-raw';action='Inspect partial raw generation offline; do not rebuy the whole batch';}
   else if(record?.phase==='generate'||record?.phase==='review'){disposition=record.phase+'-dispatch-uncertain';action='A dispatched request may have been paid; explicitly reconcile the missing response before a paid retry';}
   else if(record&&record.status!=='pending'&&record.status!=='paused'){disposition='failed-before-saved-dispatch';action='Inspect the local failure before generating';}
   else{disposition=record?'queued-no-dispatch-evidence':'never-started';action='Resume the original pinned run for this unsent input';automaticGeneration=true;}
   plan.items.push({id,chunk:number,batchId:found?.batchId??null,recordStatus:record?.status??null,phase:record?.phase??null,disposition,action,automaticGeneration,humanReviewed:false});
  }
  chunk.outputCount=expected.filter(id=>accepted.has(id)||rejected.has(id)).length;
  chunk.missingOutputIds=expected.filter(id=>!accepted.has(id)&&!rejected.has(id));
  if(chunk.masterStatus==='complete'&&chunk.missingOutputIds.length)plan.warnings.push({chunk:number,type:'visited-is-not-complete',missingOutputIds:chunk.missingOutputIds});
 }
 const byDisposition={};for(const item of plan.items)byDisposition[item.disposition]=(byDisposition[item.disposition]||0)+1;
 plan.counts={byDisposition,existingDraftOutputs:plan.items.filter(item=>['accepted-draft','rejected-draft'].includes(item.disposition)).length,missingDraftOutputs:plan.items.filter(item=>!['accepted-draft','rejected-draft'].includes(item.disposition)).length,
  unsentInputs:plan.items.filter(item=>item.automaticGeneration).length,completedChunksWithGaps:plan.warnings.length};
 plan.limitations=['Dispatch-uncertain is not proof of a bill; this tool intentionally does not read the ledger or call a provider.','A live-job report is a snapshot; rerun against stopped state before planning any recovery. Existing run locks block automatic recovery suggestions.','The primary manifest is a subset of the complete vocabulary plan. This report cannot confirm coverage of other parts of speech or editorial cases.','Every candidate remains draft and requires the existing content/publication checks.'];
 return plan;
}

export function readPrimaryRecoveryPlan(jobDir){
 const job=path.resolve(jobDir),load=file=>{const bytes=fs.readFileSync(file);return {state:JSON.parse(bytes.toString('utf8')),sourcePath:file,sourceSha256:hash(bytes)};};
 const manifest=load(path.join(job,'primary-manifest.json')),summaryFile=path.join(job,'summary.json'),summary=fs.existsSync(summaryFile)?load(summaryFile):null,states={};
 for(let offset=0;offset<manifest.state.items.length;offset+=25){const number=String(offset/25+1).padStart(4,'0'),file=path.join(job,'primary-'+number,'state.json');if(fs.existsSync(file))states[number]={...load(file),locked:fs.existsSync(file+'.lock')};}
 return {...buildPrimaryRecoveryPlan({manifest:manifest.state,summary:summary?.state,states}),capturedAt:Date.now(),masterLockPresent:fs.existsSync(path.join(job,'master.lock')),sourceManifest:{path:manifest.sourcePath,sha256:manifest.sourceSha256},sourceSummary:summary&&{path:summary.sourcePath,sha256:summary.sourceSha256}};
}
export function main(argv=process.argv.slice(2)){
 const options={};for(let i=0;i<argv.length;i+=2){if(!['--job-dir','--out'].includes(argv[i])||!argv[i+1]||options[argv[i]])throw new Error('Use --job-dir <existing job> --out .local/<new report>.json');options[argv[i]]=argv[i+1];}
 if(!options['--job-dir']||!options['--out'])throw new Error('Both --job-dir and --out are required');
 const target=path.resolve(options['--out']),relative=path.relative(path.join(ROOT,'.local'),target);if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Recovery output must be a new project .local file');
 const plan=readPrimaryRecoveryPlan(options['--job-dir']);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(plan,null,2)+'\n',{flag:'wx'});return plan;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{console.log(JSON.stringify(main().counts));}catch(error){console.error(error.message);process.exitCode=1;}}
