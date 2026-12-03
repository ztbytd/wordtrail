// Prepare local production inputs only. No credentials, network, model calls,
// human approvals, content status changes, or course/publication writes.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {normalizeHeadword,stableEntryId} from './import-dictionary.mjs';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const list=value=>Array.isArray(value)?value:[];
const unique=values=>[...new Set(values)];
const clone=value=>structuredClone(value);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text=value=>typeof value==='string'&&!!value.trim();
const POS={n:'n.',noun:'n.',a:'adj.',adj:'adj.',adjective:'adj.',v:'v.',vt:'v.',vi:'v.',verb:'v.',adv:'adv.',adverb:'adv.',prep:'prep.',preposition:'prep.',pron:'pron.',pronoun:'pron.',conj:'conj.',conjunction:'conj.',det:'det.',determiner:'det.',num:'num.',numeral:'num.',art:'art.',article:'art.',aux:'aux.',modal:'aux.',interj:'interj.',int:'interj.',abbr:'abbr.',pl:'n.'};
const functionalPOS=new Set(['prep.','pron.','conj.','det.','num.','art.','aux.','interj.','abbr.']);
const functionalWords=new Set('a an the be am is are was were been being not no yes very too only even also here there where when why how so then now this that these those each every either neither both all some any much many more most few little such own else'.split(' '));
const posKey=value=>POS[String(value||'').trim().toLowerCase().replace(/\.$/,'')]||null;
const clean=value=>String(value??'').replace(/\\[rn]/g,' ').replace(/\r/g,' ').replace(/\s+/g,' ').trim();

// ECDICT's pos column is often empty. Parse Chinese translation prefixes first,
// without taking WordNet's first English definition as an arbitrary POS guess.
export function parseReferenceSense(entry={}){
 const rows=list(entry.referenceMeanings).flatMap(line=>String(line).split(/\\n|\r?\n/)).map(clean).filter(Boolean);
 const column=String(entry.referencePos||'').split(/[\s/,;|]+/).map(posKey).find(Boolean)||null;
 const senses=[];
 for(const [index,line] of rows.entries()){
  let remaining=line,prefixes=[],match;
  while((match=/^(noun|adjective|adverb|preposition|pronoun|conjunction|determiner|numeral|article|verb|adj|adv|prep|pron|conj|interj|modal|abbr|aux|det|num|art|int|vt|vi|pl|n|a|v)\.(?:\s*)/i.exec(remaining))){prefixes.push(match[1].toLowerCase());remaining=remaining.slice(match[0].length);}
  const pos=prefixes.map(posKey).find(Boolean)||column;
  if(!pos||!/[\u3400-\u9fff]/.test(remaining)||/^\[[^\]]+\]/.test(remaining))continue;
  const first=remaining.split(/[,，;；]/).map(clean).find(value=>value&&!/^(?:\(?古\)?|\(?罕\)?|\(?废\)?|\(?旧\)?)[义语用]/.test(value));
  if(!first||!/[\u3400-\u9fff]/.test(first)||/[A-Za-z]/.test(first)||/^\[[^\]]+\]/.test(first))continue;
  senses.push({pos,meaning:first,raw:line,index,pluralLemma:prefixes.includes('pl')});
 }
 const selected=senses[0]||null;
 return selected?{...selected,senses,issues:[]}:{pos:null,meaning:null,senses,issues:['missing-common-chinese-pos-sense']};
}

const namesOf=entry=>unique([entry.word,...list(entry.variants)].filter(text).map(normalizeHeadword));
function indexExisting(entries){
 const byName=new Map(),byId=new Map(),seen=new Set();
 for(const raw of entries){
  const entry=raw?.entry??raw;if(!entry||typeof entry.id!=='string')continue;
  const key=entry.id+'\0'+digest(entry);if(seen.has(key))continue;seen.add(key);
  if(!byId.has(entry.id))byId.set(entry.id,[]);byId.get(entry.id).push(entry);
  for(const name of namesOf(entry)){if(!byName.has(name))byName.set(name,[]);byName.get(name).push(entry);}
 }
 return {byName,byId};
}
function refFor(scope,row){
 const {related,...sourceRow}=row;
 return {scopeId:scope.id,sourceId:scope.sourceId,bookId:scope.bookId,entryId:row.id,scopeStatus:scope.status,...scope.provisional&&{provisional:true},...scope.examYear&&{examYear:scope.examYear},...clone(sourceRow),entryId:row.id,sourceRow:clone(sourceRow)};
}
function queue(kind,items){return {schema:1,kind,humanReviewed:false,publicationApproved:false,items};}
function countsFor(rows,groups){
 const physical=new Set(),lemmas=new Set(),statusRows={queued:0,repair:0,editorial:0,published:0},byStatus={queued:new Set(),repair:new Set(),editorial:new Set(),published:new Set()};
 for(const row of rows){const key=normalizeHeadword(row.headword);physical.add(row.sourceId+'\0'+row.entryId);lemmas.add(key);const status=groups.get(key)?.outcome||'editorial';statusRows[status]++;byStatus[status].add(key);}
 return {scopeMembershipRows:rows.length,physicalPrimaryRows:physical.size,uniquePrimaryLemmas:lemmas.size,rows:statusRows,lemmas:Object.fromEntries(Object.entries(byStatus).map(([name,values])=>[name,values.size]))};
}

export function prepareInputs({scopes=[],reference={entries:[]},publishedEntries=[],draftEntries=[]}={}){
 if(!Array.isArray(scopes)||!Array.isArray(reference?.entries)||!Array.isArray(publishedEntries)||!Array.isArray(draftEntries))throw new Error('范围、参考词典和词条输入必须为数组');
 const groups=new Map(),rows=[],related=new Map(),sourceProblems=[],refByName=new Map(),refByRow=new Map();
 const scopeIds=new Set();
 for(const scope of scopes){
  if(!text(scope?.id)||!text(scope.sourceId)||!Array.isArray(scope.entries)||scopeIds.has(scope.id))throw new Error('范围 ID、来源或 entries 无效/重复');scopeIds.add(scope.id);
  const seenRows=new Map();
  for(const [index,row] of scope.entries.entries()){
   const spelling=row.headword??row.word,key=normalizeHeadword(spelling),reference=refFor(scope,{...row,headword:spelling});
   if(!groups.has(key))groups.set(key,{key,word:spelling,sourceRefs:[],reasons:[],outcome:null});const group=groups.get(key);
   group.sourceRefs.push(reference);rows.push({...reference,headword:spelling});
   if(!key||!text(row.id))group.reasons.push('source-row-missing-id-or-word');
   if(seenRows.has(row.id)){group.reasons.push('source-row-id-collision');groups.get(seenRows.get(row.id))?.reasons.push('source-row-id-collision');}else seenRows.set(row.id,key);
   if(list(row.variants).length)group.reasons.push('variant-relation-unreviewed');
   if(row.homograph!==undefined&&row.homograph!==null)group.reasons.push('homograph-unreviewed');
   if(row.spellingAnomaly||row.editorialCorrection||row.sourceAnomaly||row.anomalies?.length)group.reasons.push('source-spelling-or-editorial-anomaly');
   if(/pending|unconfirmed/.test(String(scope.status))||scope.provisional)group.reasons.push('source-scope-unconfirmed');
   for(const [relatedIndex,term] of list(row.related).entries()){
    const relation=typeof term==='string'?{raw:term,headword:term}:term;
    if(!relation||!text(relation.headword))continue;
    const id=scope.sourceId+'\0'+row.id+'\0'+relatedIndex;
    if(!related.has(id))related.set(id,{id:scope.sourceId+':'+row.id+':related:'+relatedIndex,headword:relation.composedHeadword??relation.headword,...clone(relation),includedInFormalDenominator:false,sourceRefs:[]});
    related.get(id).sourceRefs.push({scopeId:scope.id,sourceId:scope.sourceId,bookId:scope.bookId,parentEntryId:row.id,parentHeadword:spelling,relatedIndex,page:row.page,pdfPage:row.pdfPage,grade:row.grade});
   }
  }
  if(scope.counts?.headwordRows!==undefined&&scope.counts.headwordRows!==scope.entries.length)sourceProblems.push({scopeId:scope.id,code:'scope-count-mismatch',declared:scope.counts.headwordRows,actual:scope.entries.length});
 }
 for(const entry of reference.entries){
  const key=normalizeHeadword(entry.word);if(!refByName.has(key))refByName.set(key,[]);refByName.get(key).push(entry);
  for(const ref of list(entry.scopeRefs)){if(ref.relationship==='related-candidate')continue;const id=ref.scopeId+'\0'+ref.entryId;if(!refByRow.has(id))refByRow.set(id,[]);refByRow.get(id).push(entry);}
 }
 const allExisting=[...publishedEntries,...draftEntries].map(value=>value?.entry??value);
 const published=indexExisting(allExisting.filter(entry=>entry?.status==='published'));
 const drafts=indexExisting(allExisting.filter(entry=>entry?.status!=='published'));
 const publishedPos=new Map();for(const entry of allExisting.filter(entry=>entry?.status==='published'))for(const sense of list(entry.senses)){const pos=posKey(sense.pos);if(pos)publishedPos.set(pos,(publishedPos.get(pos)||0)+1);}
 const generated=[],repairs=[],editorial=[],existing=[];
 for(const group of groups.values()){
  const refs=group.sourceRefs,perSource=new Map();
  for(const ref of refs){if(!perSource.has(ref.sourceId))perSource.set(ref.sourceId,new Set());perSource.get(ref.sourceId).add(ref.entryId);}
  if([...perSource.values()].some(ids=>ids.size>1))group.reasons.push('multiple-source-numbers');
  const spellings=unique(refs.map(ref=>ref.headword));if(spellings.length>1)group.reasons.push('case-or-spelling-collision');
  const matchesByRow=refs.flatMap(ref=>refByRow.get(ref.scopeId+'\0'+ref.entryId)||[]),matches=[...new Map((matchesByRow.length?matchesByRow:refByName.get(group.key)||[]).map(ref=>[digest(ref),ref])).values()];
  const referenceEntry=matches.length===1?matches[0]:null,sense=referenceEntry?parseReferenceSense(referenceEntry):{pos:null,meaning:null,issues:['reference-missing']};
  const pubs=published.byName.get(group.key)||[],ds=drafts.byName.get(group.key)||[];
  let id;try{id=pubs.length===1?pubs[0].id:ds.length===1?ds[0].id:referenceEntry?.id??stableEntryId(group.word);}catch{group.reasons.push('stable-id-unavailable');id=null;}
  const base={id,word:group.word,bookIds:unique(refs.map(ref=>ref.bookId).filter(Boolean)),sourceRefs:clone(refs),reference:referenceEntry?clone(referenceEntry):null,referenceProvenance:{sourceId:reference.sourceId,sha256:reference.sha256,commit:reference.commit,matchedReferenceIds:matches.map(ref=>ref.id)}};
  if(pubs.length>1||ds.length>1||pubs.length&&ds.length)group.reasons.push('existing-entry-or-draft-collision');
  if(id&&[...(published.byId.get(id)||[]),...(drafts.byId.get(id)||[])].some(entry=>!namesOf(entry).includes(group.key)))group.reasons.push('existing-id-different-spelling');
  if(id&&!/^[A-Za-z][A-Za-z0-9_'-]{0,89}$/.test(id))group.reasons.push('invalid-stable-id');
  const existingEntry=pubs[0]??ds[0];
  if(existingEntry&&validateEntries([existingEntry]).length)group.reasons.push('existing-entry-structure');
  // Published content is an existing fact, not a new dictionary-based approval.
  // Source ambiguities still require a mapping review even when a spelling exists.
  if(pubs.length===1&&!group.reasons.length){group.outcome='published';existing.push({...base,entryId:pubs[0].id,contentHash:entryHash(pubs[0]),status:'published',completedByDraft:false});continue;}
  if(!matches.length)group.reasons.push('reference-missing');else if(matches.length>1)group.reasons.push('reference-ambiguous');
  if(referenceEntry&&referenceEntry.word!==group.word&&(/[A-Z]/.test(referenceEntry.word)||/[A-Z]/.test(group.word)))group.reasons.push('case-sensitive-reference-mismatch');
  if(/[A-Z]/.test(group.word))group.reasons.push('case-sensitive-or-proper-word');
  if(!sense.pos||!sense.meaning)group.reasons.push('missing-common-chinese-pos-sense');
  if(functionalPOS.has(sense.pos)||functionalWords.has(group.key))group.reasons.push('functional-word-needs-editor');
  if(sense.pos&&!['n.','v.','adj.'].includes(sense.pos)&&(publishedPos.get(sense.pos)||0)<4)group.reasons.push('candidate-pos-bank-unavailable');
  if(sense.pluralLemma)group.reasons.push('plural-lemma-needs-editor');
  if(group.key==='abide'&&sense.meaning==='停留')group.reasons.push('known-dictionary-sense-order-anomaly');
  if(referenceEntry&&list(referenceEntry.variants).length)group.reasons.push('reference-variant-relation-unreviewed');
  if(ds.length===1&&ds[0].status!=='draft')group.reasons.push('reviewed-or-unpublished-not-complete');
  if(ds.length===1&&ds[0].senses?.length!==1)group.reasons.push('existing-multiple-senses-require-editor');
  const kind=/\s/.test(group.word)?'phrase':referenceEntry?.kind||'word';
  try{stableEntryId(group.word);if(!/^[\p{Script=Latin}][\p{Script=Latin}\p{M}0-9'. -]*$/u.test(group.word))group.reasons.push('unsupported-source-spelling');}catch{group.reasons.push('unsupported-source-spelling');}
  const item={...base,kind,...sense.pos&&{pos:sense.pos},...sense.meaning&&{meaning:sense.meaning},hint:[sense.pos,sense.meaning].filter(Boolean).join(' ')+'；只教这个参考义项，其他义项另行编审',referenceSelection:{pos:sense.pos,meaning:sense.meaning,index:sense.index,raw:sense.raw,method:'first-common-labelled-chinese-sense'},humanReviewed:false,publicationApproved:false};
  group.reasons=unique(group.reasons);
  if(group.reasons.length){group.outcome='editorial';editorial.push({...item,reasons:group.reasons,existingPublished:pubs.map(entry=>({entryId:entry.id,contentHash:entryHash(entry)})),existingDrafts:ds.map(entry=>({entryId:entry.id,status:entry.status,contentHash:entryHash(entry)})),referenceCandidates:matches.map(clone)});}
  else if(ds.length===1){group.outcome='repair';repairs.push({...item,word:ds[0].word,id:ds[0].id,existingEntry:clone(ds[0]),originalEntryHash:entryHash(ds[0]),nextAction:'repair-and-review',status:'draft-needs-work'});}
  else{group.outcome='queued';generated.push(item);}
 }
 // Never repair an ID collision by dropping a source row or inventing a suffix.
 const ids=new Map();for(const item of [...generated,...repairs]){if(!ids.has(item.id))ids.set(item.id,[]);ids.get(item.id).push(item);}
 const collisions=new Set([...ids].filter(([,items])=>items.length>1).map(([id])=>id));
 for(const items of ids.values())if(items.length>1)for(const item of items){groups.get(normalizeHeadword(item.word)).outcome='editorial';editorial.push({...item,reasons:['candidate-id-collision']});}
 const generatedItems=generated.filter(item=>!collisions.has(item.id)),repairItems=repairs.filter(item=>!collisions.has(item.id));
 const totals=countsFor(rows,groups),scopeReport=scopes.map(scope=>({scopeId:scope.id,sourceId:scope.sourceId,bookId:scope.bookId,status:scope.status,provisional:!!scope.provisional,declaredCounts:clone(scope.counts||{}),...countsFor(rows.filter(row=>row.scopeId===scope.id),groups),relatedScopeMembershipRows:scope.entries.reduce((n,row)=>n+list(row.related).length,0)}));
 const byBook=unique(scopes.map(scope=>scope.bookId).filter(Boolean)).map(bookId=>{const selected=rows.filter(row=>row.bookId===bookId),physical=[...new Map(selected.map(row=>[row.sourceId+'\0'+row.entryId,row])).values()];return {bookId,scopeIds:scopes.filter(scope=>scope.bookId===bookId).map(scope=>scope.id),...countsFor(physical,groups),allScopeMembershipRows:selected.length};});
 const bySource=unique(scopes.map(scope=>scope.sourceId)).map(sourceId=>({sourceId,...countsFor(rows.filter(row=>row.sourceId===sourceId),groups)}));
 const relatedItems=[...related.values()].map(item=>({...item,alsoPrimaryLemma:groups.has(normalizeHeadword(item.headword)),nextAction:'separate-family-editorial-review'}));
 const report={schema:1,kind:'primary-source-production-coverage',humanReviewed:false,publicationApproved:false,formalReleaseComplete:false,definitions:{scopeMembershipRows:'Every selected scope row, including CET4/CET6-full/increment memberships of the same physical source row.',physicalPrimaryRows:'Unique (sourceId, source entryId); overlapping scope memberships count once.',uniquePrimaryLemmas:'NFKC-normalized case-folded primary headwords; variants/related rows are not extra primary lemmas.',published:'An existing published lexical entry. Source ambiguities remain editorial; draft/reviewed entries never count as published.',completeJson:'Complete generation input for queued primary lemmas; this filename does not claim completed or released content.'},totals:{...totals,generated:generatedItems.length,repair:repairItems.length,editorial:editorial.length,existingPublished:existing.length,relatedPhysicalRows:relatedItems.length,relatedScopeMembershipRows:relatedItems.reduce((n,item)=>n+item.sourceRefs.length,0),knownPublishedEntries:allExisting.filter(entry=>entry?.status==='published').length,knownDraftOrUnpublishedEntries:allExisting.filter(entry=>entry?.status!=='published').length},scopes:scopeReport,books:byBook,sources:bySource,sourceProblems,reference:{sourceId:reference.sourceId,sha256:reference.sha256,commit:reference.commit},pendingScopes:scopes.filter(scope=>/pending|unconfirmed/.test(String(scope.status))||scope.provisional).map(scope=>({scopeId:scope.id,status:scope.status,entries:scope.entries.length,provisional:!!scope.provisional}))};
 return {generatedQueue:queue('queued-primary-generation-input',generatedItems),repairQueue:queue('existing-draft-work-input',repairItems),editorialQueue:queue('primary-editorial-work-input',editorial),existingQueue:queue('existing-published-primary-lexemes',existing),relatedQueue:queue('related-candidates-excluded-from-formal-denominator',relatedItems),report};
}

export function writePreparedInputs(result,outDir){
 const outputs={'complete.json':result.generatedQueue,'repair.json':result.repairQueue,'editorial.json':result.editorialQueue,'existing.json':result.existingQueue,'related.json':result.relatedQueue,'coverage.json':result.report};
 fs.mkdirSync(outDir,{recursive:true});for(const [file,value] of Object.entries(outputs))fs.writeFileSync(path.join(outDir,file),JSON.stringify(value,null,2)+'\n');return Object.keys(outputs);
}
function readDirectory(dir){return fs.existsSync(dir)?fs.readdirSync(dir).filter(file=>file.endsWith('.json')).sort().flatMap(file=>{const value=JSON.parse(fs.readFileSync(path.join(dir,file),'utf8'));if(!Array.isArray(value))throw new Error('词条文件必须为数组：'+file);return value;}):[];}
export function main(argv=process.argv.slice(2)){
 let out=path.join(ROOT,'.local/vocabulary-openai/complete-input'),scopesDir=path.join(ROOT,'content/scopes'),referenceFile=path.join(ROOT,'content/reference/ecdict.json');const scopeIds=[];
 for(let i=0;i<argv.length;i++){const name=argv[i],value=argv[++i];if(!value||value.startsWith('--'))throw new Error('参数缺值：'+name);if(name==='--out')out=path.resolve(value);else if(name==='--scopes')scopesDir=path.resolve(value);else if(name==='--reference')referenceFile=path.resolve(value);else if(name==='--scope')scopeIds.push(value);else throw new Error('未知参数：'+name);}
 const scopes=fs.readdirSync(scopesDir).filter(file=>file.endsWith('.json')).sort().map(file=>JSON.parse(fs.readFileSync(path.join(scopesDir,file),'utf8'))).filter(scope=>!scopeIds.length||scopeIds.includes(scope.id));
 if(!scopes.length||scopeIds.some(id=>!scopes.some(scope=>scope.id===id)))throw new Error('未找到所选 scope');
 const result=prepareInputs({scopes,reference:JSON.parse(fs.readFileSync(referenceFile,'utf8')),publishedEntries:readDirectory(path.join(ROOT,'content/words')),draftEntries:readDirectory(path.join(ROOT,'content/drafts'))});
 writePreparedInputs(result,out);console.log(JSON.stringify({out,...result.report.totals}));return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main();
