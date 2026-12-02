import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

// Exact spelling/printed variant matches only. Related forms, stems and fuzzy
// guesses never count as coverage. This does not verify meanings or senses.
export const normalizeScopeWord=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/[’‘]/g,"'").replace(/[‐‑–—]/g,'-').replace(/\s+/g,' ');
const formsOf=row=>[row.headword,...(row.variants||[])].map(normalizeScopeWord).filter(Boolean);
const ratio=(matched,total)=>total?Number((matched/total).toFixed(6)):null;

export function scopeCounts(entries){
 const byGrade={};for(const row of entries)byGrade[row.grade]=(byGrade[row.grade]||0)+1;
 return {headwordRows:entries.length,distinctHeadwords:new Set(entries.map(row=>normalizeScopeWord(row.headword))).size,variantForms:entries.reduce((n,row)=>n+(row.variants||[]).length,0),relatedRows:entries.reduce((n,row)=>n+(row.related||[]).length,0),byGrade};
}

export function validateScopes(scopes,sources){
 const errors=[],warnings=[],ids=new Set(scopes.map(scope=>scope.id)),sourceIds=new Set(sources.map(source=>source.id));
 if(ids.size!==scopes.length)errors.push('Scope ids must be unique');
 if(sourceIds.size!==sources.length)errors.push('Source ids must be unique');
 for(const source of sources)if(typeof source.id!=='string'||!source.id)errors.push('Source id is required');
 for(const scope of scopes){
  const label=scope.id||'<unnamed>';
  if(typeof scope.id!=='string'||!scope.id||!scope.bookId)errors.push(label+': scope id and bookId are required');
  if(!sourceIds.has(scope.sourceId))errors.push(label+': unknown sourceId '+scope.sourceId);
  if(scope.referenceScopeId&&!ids.has(scope.referenceScopeId))errors.push(label+': unknown referenceScopeId '+scope.referenceScopeId);
  if(!Array.isArray(scope.entries)){errors.push(label+': entries must be an array');continue;}
  const seen=new Set();
  for(const row of scope.entries){
   if(!row.id||seen.has(row.id))errors.push(label+': missing or duplicate source entry id '+row.id);seen.add(row.id);
   if(typeof row.raw!=='string'||!row.raw||typeof row.headword!=='string'||!row.headword.trim())errors.push(label+': raw/headword required for '+row.id);
   if(!Number.isInteger(row.page)||row.page<1||!Number.isInteger(row.pdfPage)||row.pdfPage<1)errors.push(label+': source page required for '+row.id);
   if(typeof row.grade!=='string'||!row.grade)errors.push(label+': grade required for '+row.id);
   if(!Array.isArray(row.variants)||row.variants.some(value=>typeof value!=='string'||!value.trim()))errors.push(label+': variants must contain nonempty strings for '+row.id);
   if(!Array.isArray(row.related))errors.push(label+': related must be an array for '+row.id);
   if(row.homograph!==null&&(!Number.isInteger(row.homograph)||row.homograph<1))errors.push(label+': invalid homograph number for '+row.id);
  }
  if(!errors.some(error=>error.startsWith(label+':'))){
   const actual=scopeCounts(scope.entries);
   for(const key of ['headwordRows','distinctHeadwords','variantForms','relatedRows'])if(scope.counts?.[key]!==actual[key])errors.push(label+': stale '+key+' count');
   if(JSON.stringify(scope.counts?.byGrade)!==JSON.stringify(actual.byGrade))errors.push(label+': stale byGrade counts');
  }
  if(scope.status==='pending')warnings.push(label+': examination scope is pending; reference data is provisional');
  if(scope.status==='extracted-count-review')warnings.push(label+': source declared count has an unresolved discrepancy');
 }
 for(const source of sources){
  if(source.sha256&&!/^[a-f0-9]{64}$/.test(source.sha256))errors.push(source.id+': invalid source SHA-256');
  if(source.countDiscrepancy)warnings.push(source.id+': extracted headword rows differ from the source declaration by '+source.countDiscrepancy);
 }
 return {errors,warnings};
}

export function analyzeCoverage({scopes,sources=[],entries=[],books=[]}){
 const diagnostics=validateScopes(scopes,sources),all=new Map(),published=new Map(),bookPublished=new Map();
 const add=(index,key,entry)=>{const bucket=index.get(key)||[];bucket.push(entry);index.set(key,bucket);};
 const memberships=new Map();
 for(const book of books)for(const unit of book.units||[])for(const senseId of unit.words||[]){const set=memberships.get(senseId)||new Set();set.add(book.id);memberships.set(senseId,set);}
 for(const entry of entries){
  const keys=[...new Set([entry.word,...(Array.isArray(entry.variants)?entry.variants:[])].map(normalizeScopeWord).filter(Boolean))];if(!keys.length)continue;
  for(const key of keys)add(all,key,entry);
  if(entry.status==='published'&&!entry.retired){
   for(const key of keys)add(published,key,entry);
   const memberBooks=new Set((entry.senses||[]).flatMap(sense=>[...(memberships.get(sense.id)||[])]));
   for(const bookId of memberBooks){const index=bookPublished.get(bookId)||new Map();for(const key of keys)add(index,key,entry);bookPublished.set(bookId,index);}
  }
 }
 const reports=scopes.map(scope=>{
  if(scope.status==='pending')return {scopeId:scope.id,bookId:scope.bookId,status:'pending',referenceScopeId:scope.referenceScopeId,assessed:false,lexicalCoverage:null,senseCoverage:'not-assessed'};
  const groups=new Map();
  for(const row of scope.entries||[]){const key=normalizeScopeWord(row.headword),group=groups.get(key)||[];group.push(row);groups.set(key,group);}
  const inBook=bookPublished.get(scope.bookId)||new Map(),matched=[],missing=[],staged=[],publishedAny=[];
  const printedForms=[...new Set(scope.entries.flatMap(formsOf))],missingPrintedForms=printedForms.filter(form=>!inBook.has(form));
  let matchedRows=0;
  for(const [headword,rows] of groups){
   const candidates=[...new Set(rows.flatMap(formsOf))],has=index=>candidates.some(form=>index.has(form));
   if(has(all))staged.push(headword);
   if(has(published))publishedAny.push(headword);
   if(has(inBook)){matched.push(headword);matchedRows+=rows.length;}
   else missing.push({headword,entryIds:rows.map(row=>row.id),variants:[...new Set(rows.flatMap(row=>row.variants))],pages:[...new Set(rows.map(row=>row.page))]});
  }
  return {scopeId:scope.id,sourceId:scope.sourceId,bookId:scope.bookId,status:scope.status,assessed:true,sourceHeadwordRows:scope.entries.length,distinctHeadwords:groups.size,distinctPrintedForms:printedForms.length,availablePrintedForms:printedForms.filter(form=>all.has(form)).length,publishedPrintedFormsInBook:printedForms.length-missingPrintedForms.length,printedFormCoverage:ratio(printedForms.length-missingPrintedForms.length,printedForms.length),missingPrintedForms,availableHeadwords:staged.length,publishedAnyBookHeadwords:publishedAny.length,publishedInBookHeadwords:matched.length,publishedInBookRowsWithSpellingMatch:matchedRows,lexicalCoverage:ratio(matched.length,groups.size),senseCoverage:'not-assessed',homographRowsRequiringSenseReview:scope.entries.filter(row=>row.homograph!==null).length,editorialRowsRequiringReview:scope.entries.filter(row=>row.editorialCorrection?.status==='needs-review').length,missingHeadwords:missing.length,missing};
 });
 return {metric:'lexicalCoverage matches a headword group by its canonical spelling OR a printed alternative; printedFormCoverage separately requires every printed form. Both use published book membership and exclude related forms. Neither establishes sense correctness or editorial readiness.',...diagnostics,scopes:reports};
}

function readJSONs(directory){return fs.existsSync(directory)?fs.readdirSync(directory).filter(name=>name.endsWith('.json')&&!name.endsWith('.audit.json')).sort().map(name=>JSON.parse(fs.readFileSync(path.join(directory,name),'utf8'))):[];}
export function readCoverageInputs(root=fileURLToPath(new URL('../',import.meta.url))){
 const content=path.join(root,'content');
 return {scopes:readJSONs(path.join(content,'scopes')),sources:readJSONs(path.join(content,'sources')),entries:[...readJSONs(path.join(content,'words')),...readJSONs(path.join(content,'drafts')).filter(Array.isArray)].flat(),books:JSON.parse(fs.readFileSync(path.join(content,'books.json'),'utf8')).books};
}

export function coverageExitCode(result,{requireSpellingCoverage=false}={}){
 return result.errors.length||(requireSpellingCoverage&&result.scopes.some(scope=>!scope.assessed||scope.missingPrintedForms.length))?1:0;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 const result=analyzeCoverage(readCoverageInputs()),output=process.argv.indexOf('--output');
 if(output>=0){if(!process.argv[output+1])throw new Error('--output needs a path');fs.writeFileSync(process.argv[output+1],JSON.stringify(result,null,2)+'\n');}
 if(process.argv.includes('--json'))console.log(JSON.stringify(result,null,2));
 else{
  for(const scope of result.scopes)console.log(scope.assessed?`${scope.scopeId}: ${scope.publishedInBookHeadwords}/${scope.distinctHeadwords} published spellings in book; ${scope.availableHeadwords} available in all statuses; ${scope.missingHeadwords} missing; senses not assessed`:`${scope.scopeId}: pending (reference ${scope.referenceScopeId}); coverage not assessed`);
  for(const warning of result.warnings)console.warn('WARNING '+warning);
  for(const error of result.errors)console.error('ERROR '+error);
 }
 process.exitCode=coverageExitCode(result,{requireSpellingCoverage:process.argv.includes('--require-spelling-coverage')||process.argv.includes('--require-full')});
}
