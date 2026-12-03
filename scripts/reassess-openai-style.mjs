// Offline reuse of paid evidence. Never updates a run, draft, review, or ledger.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {parseCompactReview} from './vocabulary-batch-protocol.mjs';
import {entryHash} from './content-workbench.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const issueKey=issue=>typeof issue==='string'?issue:JSON.stringify([issue.rowId,issue.type,issue.detail]);
export function classifyStyleReason(reason,{expectedWord,caseSensitive=false}={}){
 const text=String(reason??'').trim().replace(/\s+/g,' ');
 if(/^(?:bad|poor|awkward) style[.!]?$/i.test(text))return {classification:'generic-style',disposition:'editorial-warning'};
 if(/^The sentence is grammatical, but '[^']+' is slightly redundant[.!]?$/i.test(text))return {classification:'grammatical-redundancy-preference',disposition:'editorial-warning'};
 if(/(?:can't|cannot|unable to|won't).{0,35}(?:evaluate|assess|judge)|provide a different sentence|suspected prompt injection/i.test(text))return {classification:'review-unassessed',disposition:'retain-hard'};
 // Exact positive templates only. Negations, qualifications and appended
 // defect claims cannot pass these anchored patterns.
 if(/^(?:The distractors do not naturally complete this sentence|The other choices are ungrammatical or unnatural in this context|The other options do not naturally fit the sentence|The sentence is grammatically correct and natural)\.$/.test(text))return {classification:'affirmative-no-language-defect',disposition:'editorial-warning',rule:'exact-positive-template'};
 const quoted='["\u201c\u201d\u0027\u2018\u2019]([^"\u201c\u201d\u0027\u2018\u2019]+)["\u201c\u201d\u0027\u2018\u2019]';
 const quotedFit=new RegExp('^(?:(?:The )?(?:word|choice) )?'+quoted+' (?:fits (?:the|this) sentence|is the only natural fit|fits the workplace context)\\.$').exec(text);
 const onlyFit=new RegExp('^Only '+quoted+' (?:is natural here|fits the meaning and usage|fits naturally(?: here)?)\\.$').exec(text);
 const completion=/^The correct completion is ([^;]+); the other words do not fit naturally here\.$/.exec(text);
 const named=(quotedFit??onlyFit??completion)?.[1];
 if(named&&typeof expectedWord==='string'){
  const normalize=value=>caseSensitive?value.normalize('NFC').trim():value.normalize('NFC').trim().toLowerCase();
  if(normalize(named)===normalize(expectedWord))return {classification:'affirmative-target-fit',disposition:'editorial-warning',rule:'exact-named-target-template'};
 }
 if(/^(?:The other choices are ungrammatical or unnatural in this context|The distractors do not naturally complete this sentence)\.$/.test(text)||/^Only '[^']+' (?:fits|can|names|naturally)/.test(text)||/\b(?:natural (?:phrase|choice|product|ordinary usage)|naturally (?:used|occurs|has|names)|the rest do not fit)\b/i.test(text))return {classification:'possible-affirmative-explanation',disposition:'retain-hard'};
 return {classification:'specific-or-unclassified-reason',disposition:'retain-hard'};
}

export function reassessStyleState(state,{sourcePath=null,sourceSha256=null}={}){
 if(state?.kind!=='compact-openai-vocabulary'||!state.records||!Array.isArray(state.accepted)||!Array.isArray(state.rejected))throw new Error('Expected a compact OpenAI run state');
 const report={sourcePath,sourceSha256,sourceProtocolHash:state.protocolHash,sourceUpdatedAt:state.updatedAt,originalAccepted:state.accepted.length,originalRejected:state.rejected.length,records:[],entries:[]};
 for(const [batchId,record] of Object.entries(state.records)){
  const batch={batchId,ids:record.ids,status:record.status,rowDecisions:[],evidenceErrors:[]};report.records.push(batch);
  if(record.status!=='complete'){batch.evidenceErrors.push('Only complete source batches can be reassessed');continue;}
  let parsed;
  try{
   parsed=parseCompactReview(record.reviewResponse,record.preparedReview?.manifest);
   if(JSON.stringify(parsed.judgements)!==JSON.stringify(record.verdict?.judgements))throw new Error('Stored judgements differ from the paid response and manifest');
   for(const row of record.preparedReview.manifest.rows){
    const entry=record.normalizedEntries?.find(value=>value.id===row.entryId);
    if(!entry||entry.status!=='draft'||entryHash(entry)!==row.entryHash||entry.senses.find(value=>value.id===row.senseId)?.contexts[row.context-1]?.cloze!==row.cloze)throw new Error('Manifest does not bind the unchanged draft entry and context');
   }
  }catch(error){batch.evidenceErrors.push(error.message);continue;}
  const judgements=new Map(parsed.judgements.map(row=>[row.id,row])),manifest=new Map(record.preparedReview.manifest.rows.map(row=>[row.id,row]));
  for(const issue of parsed.issues){
   const judgement=judgements.get(issue.rowId),row=manifest.get(issue.rowId);
   const expected=row.choices.find(choice=>choice.id===row.expectedChoiceId),entry=record.normalizedEntries.find(value=>value.id===row.entryId);
   const decision=issue.type==='language'&&judgement?.matches&&judgement.chosen.length===1?classifyStyleReason(issue.detail,{expectedWord:expected.word,caseSensitive:entry.caseSensitive===true}):{classification:issue.type,disposition:'retain-hard'};
   batch.rowDecisions.push({...decision,issue,cloze:row.cloze,choices:row.choices.map(({id,word})=>({id,word})),chosen:[...judgement.chosen],expectedChoiceId:row.expectedChoiceId});
  }
  for(const entry of record.normalizedEntries||[]){
   const rejected=state.rejected.find(row=>row.entry.id===entry.id),accepted=state.accepted.find(row=>row.entry.id===entry.id),local=record.localChecks?.find(row=>row.entryId===entry.id);
   const localErrors=[...(local?.errors||[]),...(rejected?.errors||[])];
   if(!local||local.entryHash!==entryHash(entry))localErrors.push('Missing or stale local-check evidence');
   const decisions=batch.rowDecisions.filter(row=>row.issue.entryId===entry.id),warnings=decisions.filter(row=>row.disposition==='editorial-warning'),hardIssues=decisions.filter(row=>row.disposition==='retain-hard').map(row=>row.issue);
   // Keep any additional rejection reason recorded after the parsed verdict.
   const parsedKeys=new Set(parsed.issues.map(issueKey));
   for(const issue of rejected?.issues||[])if(!parsedKeys.has(issueKey(issue)))hardIssues.push(issue);
   const rows=parsed.judgements.filter(row=>row.entryId===entry.id),expectedRows=entry.senses.reduce((total,sense)=>total+sense.contexts.length,0);
   if(rows.length!==expectedRows)localErrors.push('Incomplete paid context evidence');
   report.entries.push({entryId:entry.id,entryHash:entryHash(entry),entry,originalDisposition:rejected?'rejected':accepted?'accepted':'unresolved',editorialWarnings:warnings,retainedHardIssues:hardIssues,localErrors:[...new Set(localErrors)],
    offlineCandidate:Boolean(rejected&&warnings.length&&!hardIssues.length&&!localErrors.length&&rows.length===expectedRows),humanReviewed:false,publicationApproved:false});
  }
 }
 const decisions=report.records.flatMap(row=>row.rowDecisions);
 report.summary={originalAccepted:report.originalAccepted,originalRejected:report.originalRejected,reviewIssueRows:decisions.length,warningRows:decisions.filter(row=>row.disposition==='editorial-warning').length,retainedHardRows:decisions.filter(row=>row.disposition==='retain-hard').length,
  unassessedRows:decisions.filter(row=>row.classification==='review-unassessed').length,possibleAffirmativeExplanationRows:decisions.filter(row=>row.classification==='possible-affirmative-explanation').length,
  affirmativeExplanationWarningRows:decisions.filter(row=>row.classification.startsWith('affirmative-')&&row.disposition==='editorial-warning').length,
  offlineCandidateEntries:report.entries.filter(row=>row.offlineCandidate).length,invalidOrIncompleteBatches:report.records.filter(row=>row.evidenceErrors.length).length};
 return report;
}

export function createStyleAudit(files){
 const inputs=files.map(file=>{const absolute=path.resolve(file),bytes=fs.readFileSync(absolute);return reassessStyleState(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,'')),{sourcePath:absolute,sourceSha256:digest(bytes)});});
 const summary={};for(const input of inputs)for(const [key,value] of Object.entries(input.summary))summary[key]=(summary[key]||0)+value;
 return {schema:1,kind:'agent-review',reviewType:'offline-style-reassessment',policy:'style-and-explicit-affirmative-v2',humanReviewed:false,notPublished:true,publicationApproved:false,summary,inputs,
  limitations:['Only narrow generic-style, explicitly grammatical redundancy and exact affirmative templates are downgraded. Named affirmative templates must match the unchanged target word.','Unclassified or qualified explanations, refusals, uncertainty, concrete language concerns and answer ambiguity remain hard issues.','An offline candidate reuses machine evidence and is not a human content review or publication approval.']};
}

export function main(argv=process.argv.slice(2)){
 const files=[];let output;
 for(let index=0;index<argv.length;index++){const flag=argv[index],value=argv[++index];if(!value||value.startsWith('--'))throw new Error('Missing offline audit argument');if(flag==='--state')files.push(value);else if(flag==='--out'&&!output)output=value;else throw new Error('Unknown or duplicate offline audit argument: '+flag);}
 if(!files.length||!output)throw new Error('Use --state state.json (repeatable) --out .local/new-audit.json');
 const target=path.resolve(output),relative=path.relative(path.join(ROOT,'.local'),target);
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Offline audit output must be a new file under project .local');
 const result=createStyleAudit(files);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,JSON.stringify(result,null,2)+'\n',{flag:'wx'});return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{console.log(JSON.stringify(main().summary));}catch(error){console.error(error.message);process.exitCode=1;}
}
