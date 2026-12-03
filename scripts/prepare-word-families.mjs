// Offline, mechanical provenance inventory. These rows are candidate family
// relations, not confirmed lexical scopes, published entries or ready lessons.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {scopeHash} from './compile-vocabulary.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const nonempty=value=>typeof value==='string'&&!!value.trim();

export function prepareWordFamilies({scope,source}){
 if(scope?.id!=='cet6-full-2016'||scope.sourceId!=='cet-english-2016'||source?.id!==scope.sourceId||!/^[a-f0-9]{64}$/.test(source.sha256)||!Array.isArray(scope.entries))throw new Error('需要CET2016完整主词目范围和对应来源SHA256');
 const entries=[],parents=new Set(),byGrade={};
 for(const parent of scope.entries){
  if(!nonempty(parent.id)||parents.has(parent.id)||!nonempty(parent.headword)||!nonempty(parent.grade)||!Number.isInteger(parent.page)||!Number.isInteger(parent.pdfPage)||!Array.isArray(parent.related))throw new Error('父词目来源字段无效或重复：'+parent.id);
  parents.add(parent.id);
  for(const [relatedIndex,related] of parent.related.entries()){
   if(!nonempty(related?.raw)||!nonempty(related.headword)||!Array.isArray(related.variants)||related.variants.some(value=>!nonempty(value)))throw new Error('相关词形字段无效：'+parent.id+'#'+relatedIndex);
   entries.push({id:parent.id+':related:'+String(relatedIndex).padStart(2,'0'),parentSourceEntryId:parent.id,parentHeadword:parent.headword,relatedIndex,headword:related.headword,raw:related.raw,variants:[...related.variants],grade:parent.grade,page:parent.page,pdfPage:parent.pdfPage,relationship:related.relationship||'unclassified',...related.composedHeadword&&{composedHeadword:related.composedHeadword},...related.includeAsStandalone!==undefined&&{includeAsStandalone:related.includeAsStandalone},...related.compositionEvidence&&{compositionEvidence:structuredClone(related.compositionEvidence)},...related.editorialCorrection&&{editorialCorrection:structuredClone(related.editorialCorrection)}});
   byGrade[parent.grade]=(byGrade[parent.grade]||0)+1;
  }
 }
 return {schema:1,sourceId:source.id,sourceSha256:source.sha256,baseScopeId:scope.id,baseScopeHash:scopeHash(scope),status:'candidate-family-review',includedInFormalCoverage:false,counts:{candidateRows:entries.length,distinctHeadwords:new Set(entries.map(entry=>entry.headword.normalize('NFKC').toLowerCase())).size,parentSourceEntries:new Set(entries.map(entry=>entry.parentSourceEntryId)).size,variantForms:entries.reduce((n,entry)=>n+entry.variants.length,0),parentheticalComplementRows:entries.filter(entry=>entry.relationship==='parenthetical-complement').length,excludedFromStandaloneReviewRows:entries.filter(entry=>entry.includeAsStandalone===false).length,byGrade},notice:'Mechanically preserved related-column records only. Candidate row counts are physical records, not a count of independent words. Parent grade is inherited provenance, not an independently assigned examination level. Records marked includeAsStandalone:false require their parent/composedHeadword. Relationships, spellings and senses need review; this file is not an audited scope, a published course or proof of searchable/learnable coverage.',limitations:['Records are not deduplicated across parents; the same spelling can have different source-family relations.','No missing derived forms are inferred. Only source-verified relationship annotations are preserved; all other relationship classifications remain unclassified.','Current source audits bind the base scope and check primary-column row/star counts; they do not independently verify every related-column spelling.'],entries};
}

export function main(argv=process.argv.slice(2)){
 let output=path.join(ROOT,'content/reference/cet-word-families.json');
 if(argv.length){if(argv.length!==2||argv[0]!=='--out'||!argv[1])throw new Error('用法：node scripts/prepare-word-families.mjs [--out <文件.json>]');output=path.resolve(argv[1]);}
 const read=file=>JSON.parse(fs.readFileSync(path.join(ROOT,file),'utf8'));
 const result=prepareWordFamilies({scope:read('content/scopes/cet6-full-2016.json'),source:read('content/sources/cet-english-2016.json')});
 fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify({output,status:result.status,baseScopeHash:result.baseScopeHash,counts:result.counts,includedInFormalCoverage:false}));
 return result;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)main();
