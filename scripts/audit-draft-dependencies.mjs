// Read-only structural closure and explicit reference-label reconciliation.
// Neither result is a language QA decision or permission to publish.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries,normalize} from '../shared/core.mjs';
import {catalog} from './validate-content.mjs';
import {entryHash} from './content-workbench.mjs';
import {compatiblePos} from './vocabulary-batch-protocol.mjs';
import {validateReferenceBank} from './vocabulary-reference-protocol.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const text=value=>typeof value==='string'&&!!value.trim();
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const list=value=>Array.isArray(value)?value:[];
const normalized=value=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' '):null;
const unique=values=>[...new Set(values)];
const sha=value=>createHash('sha256').update(value).digest('hex');
const determinerPOS=new Set(['art.','det.','num.']);
const publicFlags={humanReviewed:false,publicationApproved:false,languageQaChecked:false};
const posOf=value=>typeof value==='string'&&/^a\.?$/i.test(value.trim())?'adj.':compatiblePos(value);

function senseErrors(sense,{minimumContexts}){
 const errors=[];
 if(!text(sense?.id)||/\|/.test(sense.id))errors.push('invalid-sense-ID');
 if(!text(sense?.word)||!text(sense?.meaning))errors.push('missing-word-or-meaning');
 if(!Array.isArray(sense?.contexts)||sense.contexts.length<minimumContexts)errors.push('insufficient-contexts');
 else if(sense.contexts.some(context=>!text(context?.cloze)||(context.cloze.match(/____/g)||[]).length!==1||!text(context?.translation)||context.level!==undefined&&(!Number.isInteger(context.level)||context.level<1)))errors.push('incomplete-context');
 if(!Array.isArray(sense?.distractors)||sense.distractors.length<3||sense.distractors.some(id=>!text(id)||/\|/.test(id)||id===sense.id)||new Set(sense.distractors).size!==sense.distractors.length)errors.push('incomplete-or-duplicate-distractors');
 return errors;
}

function closure(nodes,publishedTerminal=false){
 const results=new Map([...nodes.values()].map(node=>[node.id,{id:node.id,directPending:[],closed:false}])),reverse=new Map(),pending=[];
 for(const node of nodes.values()){
  const result=results.get(node.id),dependencies=publishedTerminal&&node.origin==='published'&&node.locallyComplete?[]:node.dependencies;
  for(const id of dependencies){
   if(!reverse.has(id))reverse.set(id,[]);reverse.get(id).push(node.id);const dependency=nodes.get(id);
   if(!dependency)result.directPending.push({id,reason:'actual-content-missing'});
   else if(!dependency.locallyComplete)result.directPending.push({id,reason:'actual-content-incomplete'});
  }
  if(!node.locallyComplete)result.pendingCause={id:node.id,reason:'actual-content-incomplete'};
  else if(result.directPending.some(row=>row.reason==='actual-content-missing'))result.pendingCause=result.directPending.find(row=>row.reason==='actual-content-missing');
  if(result.pendingCause)pending.push(node.id);
 }
 for(let cursor=0;cursor<pending.length;cursor++){
  const dependency=results.get(pending[cursor]);
  for(const consumerId of reverse.get(dependency.id)??[]){const consumer=results.get(consumerId);if(consumer.pendingCause)continue;consumer.pendingCause={...dependency.pendingCause};consumer.pendingVia=dependency.id;pending.push(consumerId);}
 }
 for(const result of results.values())result.closed=!result.pendingCause;return results;
}

function bindingBank(references,publishedWords){
 if(!Array.isArray(references)||references.length>20000)throw new Error('Invalid explicit candidate bank');
 const ids=new Set(),words=new Set();
 return references.map(ref=>{
  let value;
  if(ref?.status==='reference')value=validateReferenceBank([ref])[0];
  else if(ref?.status==='published'){
   const published=Object.hasOwn(publishedWords,ref.id)?publishedWords[ref.id]:null;
   if(!published||published.status!==undefined&&published.status!=='published'||senseErrors(published,{minimumContexts:2}).length||ref.contexts!==undefined||ref.senses!==undefined)throw new Error('Published candidate lacks genuine complete baseline content: '+ref.id);
   if(normalized(ref.word)!==normalized(published.word)||normalized(ref.meaning)!==normalized(published.meaning)||posOf(ref.pos)!==posOf(published.pos))throw new Error('Published candidate source labels differ from the baseline: '+ref.id);
   value={id:ref.id,word:ref.word,pos:posOf(ref.pos),meaning:ref.meaning.trim(),status:'published',...ref.source&&{source:structuredClone(ref.source)},...ref.sourceRefs&&{sourceRefs:structuredClone(ref.sourceRefs)}};
  }else throw new Error('Candidate bank status must be explicit reference or published');
  if(ids.has(value.id)||words.has(normalize(value.word)))throw new Error('Candidate bank ID or spelling repeats');ids.add(value.id);words.add(normalize(value.word));return value;
 });
}

export function auditDraftDependencies({publishedWords={},draftEntries=[],referenceBindings=[]}={}){
 if(!object(publishedWords)||!Array.isArray(draftEntries)||!Array.isArray(referenceBindings))throw new Error('Expected publishedWords object, draftEntries array and referenceBindings array');
 const observations=new Map(),entryRows=[],entryGroups=new Map(),issues=[],ignoredReferenceOnly=[],contract=[];
 const add=node=>{if(!observations.has(node.id))observations.set(node.id,[]);observations.get(node.id).push(node);};
 for(const [id,word] of Object.entries(publishedWords)){
  if(word?.status==='reference'){
   ignoredReferenceOnly.push({id,input:'publishedWords'});issues.push({type:'reference-only-is-not-actual-content',id});continue;
  }
  const errors=senseErrors(word,{minimumContexts:2});
  if(word?.id!==id||word?.status!==undefined&&word.status!=='published')errors.push('invalid-published-identity-or-status');
  add({id,entryId:word?.entryId??id,origin:'published',word:word?.word,pos:word?.pos,meaning:word?.meaning,variants:list(word?.variants),localErrors:errors,dependencies:unique(list(word?.distractors).filter(text))});
 }
 for(const [index,entry] of draftEntries.entries()){
  const errors=validateEntries([entry]);if(entry?.status!=='draft')errors.push('canonical-entry-is-not-draft');
  const row={index,entryId:entry?.id??null,entryHash:object(entry)?entryHash(entry):null,errors};entryRows.push(row);
  if(text(entry?.id)){if(!entryGroups.has(entry.id))entryGroups.set(entry.id,[]);entryGroups.get(entry.id).push({entry,row});}
  if(entry?.status==='reference')ignoredReferenceOnly.push({id:entry.id??null,input:'draftEntries',index});
  if(entry?.status!=='draft')continue;
  for(const sense of list(entry.senses)){
   if(!text(sense?.id)){errors.push('missing-sense-ID');continue;}
   const word={...sense,word:entry.word},localErrors=unique([...errors,...senseErrors(word,{minimumContexts:3})]);
   add({id:sense.id,entryId:entry.id,entryHash:row.entryHash,origin:'draft',word:entry.word,pos:sense.pos,meaning:sense.meaning,variants:list(entry.variants),localErrors,dependencies:unique(list(sense.distractors).filter(text))});
   if(sense.contexts?.length!==3||sense.distractors?.length!==3)contract.push({entryId:entry.id,senseId:sense.id,contexts:list(sense.contexts).length,distractors:list(sense.distractors).length});
  }
 }
 for(const [id,rows] of entryGroups)if(rows.length>1)issues.push({type:'duplicate-entry-ID',id,indices:rows.map(row=>row.row.index)});
 const nodes=new Map();
 for(const [id,rows] of observations){
  const duplicate=rows.length!==1,entryDuplicate=rows.some(row=>row.origin==='draft'&&entryGroups.get(row.entryId)?.length>1);
  if(duplicate)issues.push({type:'duplicate-sense-ID',id,sources:rows.map(row=>({origin:row.origin,entryId:row.entryId}))});
  const node={...rows[0],localErrors:unique([...rows.flatMap(row=>row.localErrors),...duplicate?['ambiguous-sense-ID']:[],...entryDuplicate?['ambiguous-entry-ID']:[]]),directPending:[],closed:false};
  node.locallyComplete=node.localErrors.length===0;nodes.set(id,node);
 }
 // Mirror runtime option identity: distinct IDs must also display distinct
 // words, and no candidate can be an accepted spelling of the target.
 for(const node of nodes.values()){
  const accepted=new Set([node.word,...node.variants].map(normalize)),choices=node.dependencies.map(id=>nodes.get(id)).filter(Boolean),spellings=choices.map(choice=>normalize(choice.word));
  if(new Set(spellings).size!==spellings.length)node.localErrors.push('actual-option-spelling-collision');
  if(spellings.some(word=>accepted.has(word)))node.localErrors.push('actual-option-target-spelling-collision');
  node.locallyComplete=node.localErrors.length===0;
 }
 // Only real supplied content is present here. Reference banks are consulted
 // later and can never add nodes or repair a missing dependency.
 const fullClosure=closure(nodes),draftClosure=closure(nodes,true);
 for(const node of nodes.values())Object.assign(node,fullClosure.get(node.id),{fullGraphClosed:fullClosure.get(node.id).closed,draftGraphClosed:draftClosure.get(node.id).closed});

 const bindingGroups=new Map(),orphanBindings=[],bindings=[];
 for(const [index,binding] of referenceBindings.entries()){
  if(!text(binding?.entryId)||!entryGroups.has(binding.entryId)){orphanBindings.push({index,entryId:binding?.entryId??null,status:'unknown-draft-entry'});continue;}
  if(!bindingGroups.has(binding.entryId))bindingGroups.set(binding.entryId,[]);bindingGroups.get(binding.entryId).push({binding,index});
 }
 for(const [id,entries] of entryGroups){
  const current=entries[0],provided=bindingGroups.get(id)??[],result={entryId:id,currentEntryHash:current.row.entryHash,status:'missing-binding',labelBindingsChecked:false,issues:[],selectedCandidates:[],...publicFlags};
  bindings.push(result);
  if(entries.length!==1){result.status='ambiguous-entry';continue;}
  if(!provided.length)continue;
  if(provided.length!==1){result.status='duplicate-bindings';continue;}
  const {binding,index}=provided[0];result.bindingIndex=index;result.boundEntryHash=binding.entryHash??null;result.providedBindingHash=sha(JSON.stringify(binding));if(binding.evidence!==undefined)result.sourceEvidence=structuredClone(binding.evidence);
  if(binding.entryHash!==current.row.entryHash){result.status='stale-entry-hash';continue;}
  if(current.row.errors.length){result.status='invalid-current-entry';result.issues.push(...current.row.errors);continue;}
  let bank;try{bank=bindingBank(binding.references,publishedWords);}catch(error){result.status='invalid-reference-bank';result.issues.push(error.message);continue;}
  result.referenceBankHash=sha(JSON.stringify(bank));result.referenceSourceClaims=bank.map(ref=>({id:ref.id,sourceRefs:ref.sourceRefs,...ref.source&&{source:ref.source}}));
  result.sourceClaimsIndependentlyVerified=false;
  const byId=new Map(bank.map(ref=>[ref.id,ref])),entry=current.entry,item=binding.item;
  if(item!==undefined){
   if(!object(item)||item.id!==entry.id||normalized(item.word)!==normalized(entry.word)||entry.senses.length!==1||posOf(item.pos)!==posOf(entry.senses[0].pos)||normalized(item.meaning)!==normalized(entry.senses[0].meaning))result.issues.push('target-item-label-or-identity-mismatch');
   if(item?.candidateFamily!==undefined&&(item.candidateFamily!=='determiner-slot'||!determinerPOS.has(posOf(item.pos))))result.issues.push('invalid-target-candidate-family');
   if(item?.candidateIds!==undefined&&(!Array.isArray(item.candidateIds)||!item.candidateIds.every(text)||new Set(item.candidateIds).size!==item.candidateIds.length))result.issues.push('invalid-target-candidate-pool');
  }
  for(const sense of entry.senses){
   const targetPos=posOf(sense.pos);
   for(const candidateId of sense.distractors){
    const ref=byId.get(candidateId),actual=nodes.get(candidateId),errors=[];
    if(!ref)errors.push('selected-reference-missing');
    if(!actual)errors.push('actual-candidate-missing');else if(!actual.locallyComplete)errors.push('actual-candidate-incomplete');
    if(ref){
     if(!ref.pos)errors.push('candidate-source-POS-unverified');
     else if(!targetPos)errors.push('target-POS-unverified');
     else if(ref.pos!==targetPos&&!(item?.candidateFamily==='determiner-slot'&&determinerPOS.has(ref.pos)&&determinerPOS.has(targetPos)))errors.push('candidate-POS-incompatible');
     if(Array.isArray(item?.candidateIds)&&!item.candidateIds.includes(candidateId))errors.push('candidate-outside-target-pool');
     if(actual){if(normalized(ref.word)!==normalized(actual.word))errors.push('candidate-word-mismatch');if(!posOf(actual.pos))errors.push('candidate-POS-unverified');else if(ref.pos!==posOf(actual.pos))errors.push('candidate-POS-mismatch');if(normalized(ref.meaning)!==normalized(actual.meaning))errors.push('candidate-meaning-mismatch');}
    }
    result.selectedCandidates.push({senseId:sense.id,id:candidateId,matched:errors.length===0,issues:errors,...ref&&{reference:{word:ref.word,pos:ref.pos,meaning:ref.meaning,sourceRefs:ref.sourceRefs}},...actual&&{actual:{word:actual.word,pos:actual.pos,meaning:actual.meaning,origin:actual.origin,entryHash:actual.entryHash??null,graphClosed:actual.closed}}});
    result.issues.push(...errors.map(error=>candidateId+':'+error));
   }
  }
  result.issues=unique(result.issues);result.status=!result.issues.length?'checked':result.issues.every(issue=>issue.endsWith('-unverified'))?'label-binding-unverified':'label-binding-mismatch';result.labelBindingsChecked=!result.issues.length;
 }
 const outputNodes=[...nodes.values()],invalidEntries=entryRows.filter(row=>row.errors.length),missingDependencies=unique(outputNodes.flatMap(node=>node.directPending.filter(row=>row.reason==='actual-content-missing').map(row=>row.id))).sort();
 const draftNodes=outputNodes.filter(node=>node.origin==='draft'),fullGraphClosed=issues.length===0&&invalidEntries.length===0&&outputNodes.every(node=>node.closed),draftGraphClosed=issues.length===0&&invalidEntries.length===0&&draftNodes.every(node=>draftClosure.get(node.id).closed);
 const draftMissing=unique(draftNodes.flatMap(node=>node.directPending.filter(row=>row.reason==='actual-content-missing').map(row=>row.id))).sort(),legacyOnlyMissing=missingDependencies.filter(id=>!draftMissing.includes(id));
 const report={schema:1,kind:'draft-dependency-audit',...publicFlags,graphClosed:fullGraphClosed,fullGraphClosed,draftGraphClosed,labelBindingsChecked:bindings.length>0&&orphanBindings.length===0&&bindings.every(binding=>binding.labelBindingsChecked),sourceClaimsIndependentlyVerified:false,issues,invalidEntries,ignoredReferenceOnly,nodes:outputNodes,edges:outputNodes.flatMap(node=>node.dependencies.map(to=>({from:node.id,to}))),missingDependencies,legacyOnlyMissing,draftMissingDependencies:draftMissing,transitivePending:outputNodes.filter(node=>node.pendingVia).map(node=>({id:node.id,via:node.pendingVia,cause:node.pendingCause})),draftClosure:{graphClosed:draftGraphClosed,terminalPublishedIds:outputNodes.filter(node=>node.origin==='published'&&node.locallyComplete).map(node=>node.id),nodes:draftNodes.map(node=>draftClosure.get(node.id)),missingDependencies:draftMissing},bindings,orphanBindings,newDraftContract:{exactThreeContextsAndDistractors:contract.length===0,diagnostics:contract,affectsGraphClosure:false},metadataDiagnostics:outputNodes.filter(node=>!posOf(node.pos)).map(node=>({id:node.id,origin:node.origin,issue:'POS-unverified',affectsGraphClosure:false})),limits:['Checks structural dependency closure and equality of explicitly bound labels; it does not assess English answers, translations, teaching quality or human approval.','sourceRefs and source hashes are preserved claims from supplied provenance; original external dictionary documents are not fetched or authenticated.','Full closure traverses all actual entries; draft closure treats only structurally complete real published entries as terminals. Legacy missing dependencies remain visible.','A closed cycle of complete actual entries is allowed. Reference-only records never supply full content.']};
 report.counts={publishedSenses:outputNodes.filter(node=>node.origin==='published').length,terminalPublishedSenses:report.draftClosure.terminalPublishedIds.length,draftEntries:draftEntries.length,draftSenses:draftNodes.length,closedSenses:outputNodes.filter(node=>node.closed).length,pendingSenses:outputNodes.filter(node=>!node.closed).length,draftClosedSenses:draftNodes.filter(node=>draftClosure.get(node.id).closed).length,draftPendingSenses:draftNodes.filter(node=>!draftClosure.get(node.id).closed).length,missingDependencies:missingDependencies.length,legacyOnlyMissing:legacyOnlyMissing.length,draftMissingDependencies:draftMissing.length,invalidEntries:invalidEntries.length,issues:issues.length,bindingsChecked:bindings.filter(row=>row.status==='checked').length,bindingsMissing:bindings.filter(row=>row.status==='missing-binding').length,bindingsStale:bindings.filter(row=>row.status==='stale-entry-hash').length,bindingsInvalid:bindings.filter(row=>!['checked','missing-binding','stale-entry-hash'].includes(row.status)).length};
 return report;
}

export function readCanonicalDrafts(directory){
 const entries=[],files=[];
 const walk=folder=>{for(const item of fs.readdirSync(folder,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  const file=path.join(folder,item.name);if(item.isSymbolicLink())throw new Error('Canonical draft links are not allowed');
  if(item.isDirectory())walk(file);else if(item.isFile()&&item.name.endsWith('.json')){const bytes=fs.readFileSync(file),values=JSON.parse(bytes);if(!Array.isArray(values))throw new Error('Canonical draft file must contain an entry array: '+file);entries.push(...values);files.push({path:file,sha256:sha(bytes),entries:values.length});}
 }};
 if(fs.lstatSync(directory).isSymbolicLink())throw new Error('Canonical draft links are not allowed');walk(directory);return {entries,files};
}
export function main({root=ROOT,publishedWords,bindingsFile}={}){
 const snapshot=readCanonicalDrafts(path.join(root,'content/drafts')),bindingBytes=bindingsFile?fs.readFileSync(bindingsFile):null,bindingDocument=bindingBytes?JSON.parse(bindingBytes):[],referenceBindings=Array.isArray(bindingDocument)?bindingDocument:bindingDocument.referenceBindings;
 if(!Array.isArray(referenceBindings))throw new Error('Binding file must contain an array or {referenceBindings: [...]}');
 const report=auditDraftDependencies({publishedWords:publishedWords??catalog().words,draftEntries:snapshot.entries,referenceBindings});
 report.snapshot={atomic:false,files:snapshot.files,...bindingsFile&&{bindingsFile:path.resolve(bindingsFile),bindingsSHA256:sha(bindingBytes)}};return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const args=process.argv.slice(2);if(args.length&&!(args.length===2&&args[0]==='--bindings'))throw new Error('Usage: node scripts/audit-draft-dependencies.mjs [--bindings evidence.json]');process.stdout.write(JSON.stringify(main({bindingsFile:args[1]}),null,2)+'\n');}catch(error){process.stderr.write(error.message+'\n');process.exitCode=1;}
}
