// Reference information is deliberately kept outside content/words. Importing
// a dictionary never marks an entry reviewed or makes it a course question.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
export const normalizeHeadword=value=>String(value??'').normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑–]/g,'-').replace(/\s+/g,' ').trim().toLowerCase();
export function stableEntryId(word){
 const normal=normalizeHeadword(word);
 if(/^[a-z][a-z'-]*$/.test(normal))return normal;
 const latin=normal.normalize('NFD').replace(/\p{M}/gu,'');
 const stem=latin.replace(/[^a-z0-9'-]+/g,'_').replace(/^_+|_+$/g,'');
 if(!stem||!/[a-z]/.test(stem))throw new Error('无法建立词条 ID：'+word);
 return (/^[a-z]/.test(stem)?stem:'word_'+stem)+(latin!==normal||normal.includes('.')?'_'+createHash('sha256').update(normal).digest('hex').slice(0,8):'');
}

export function parseCSV(text){
 const rows=[];let row=[],value='',quoted=false,closed=false;
 text=String(text).replace(/^\uFEFF/,'');
 const cell=()=>{row.push(value);value='';closed=false;};
 const line=()=>{cell();if(row.some(v=>v!==''))rows.push(row);row=[];};
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){if(c==='"'){if(text[i+1]==='"'){value+='"';i++;}else{quoted=false;closed=true;}}else value+=c;continue;}
  if(c===','){cell();continue;}
  if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;line();continue;}
  if(c==='"'){if(value||closed)throw new Error('CSV 引号位置无效');quoted=true;continue;}
  if(closed)throw new Error('CSV 闭合引号后有多余字符');
  value+=c;
 }
 if(quoted)throw new Error('CSV 存在未闭合引号');
 if(value||row.length||closed)line();
 if(!rows.length)throw new Error('CSV 为空');
 const [headers,...data]=rows;
 if(headers.some(h=>!h)||new Set(headers).size!==headers.length)throw new Error('CSV 列名为空或重复');
 return data.map((cells,i)=>{if(cells.length!==headers.length)throw new Error('CSV 第 '+(i+2)+' 行列数不匹配');return Object.fromEntries(headers.map((h,k)=>[h,cells[k]]));});
}

export function dictionaryForms(exchange,word){
 const out=new Set(),base=normalizeHeadword(word);
 for(const pair of String(exchange??'').split('/')){
  const m=/^(?:p|d|i|3|r|t|s):(.+)$/.exec(pair);if(!m)continue;
  for(const form of m[1].split(',')){const text=form.trim();if(text&&normalizeHeadword(text)!==base)out.add(text);}
 }
 return [...out];
}

export function importReference(rows,scopes,{sourceId='ecdict',sha256,commit}={}){
 if(!/^[a-f0-9]{64}$/.test(sha256||''))throw new Error('词典来源缺少 SHA-256');
 const wanted=new Map();
 for(const scope of scopes)for(const e of scope.entries||[]){
  const terms=[{names:[e.headword,...e.variants||[]],ref:{scopeId:scope.id,entryId:e.id}},
   ...(e.related||[]).map((row,relatedIndex)=>({row,relatedIndex}))
    .filter(({row})=>row&&typeof row==='object'&&row.relationship!=='inflection'&&(row.includeAsStandalone!==false||row.relationship==='parenthetical-complement'&&row.composedHeadword))
    .map(({row,relatedIndex})=>({
     // A printed parenthetical complement such as coup (d’état) is one
     // composed reference candidate, never an independent d’état lexeme.
     names:row.relationship==='parenthetical-complement'?[row.composedHeadword]:[row.headword,...row.variants||[]],
     ref:{scopeId:scope.id,entryId:e.id,relationship:'related-candidate',relatedIndex,parentHeadword:e.headword,
      ...row.relationship==='parenthetical-complement'&&{candidateRelationship:row.relationship,composedHeadword:row.composedHeadword,includeAsStandalone:false}}
    }))];
  for(const term of terms)for(const name of term.names){const key=normalizeHeadword(name);if(!key)continue;if(!wanted.has(key))wanted.set(key,[]);wanted.get(key).push(term.ref);}
 }
 const entries=[],found=new Set(),duplicates=[];
 for(const row of rows){
  if(typeof row.word!=='string')throw new Error('词典缺少 word 列');
  const key=normalizeHeadword(row.word);if(!wanted.has(key))continue;
  if(found.has(key)){duplicates.push(row.word);continue;}found.add(key);
  entries.push({id:stableEntryId(row.word),word:row.word,kind:/\s/.test(row.word)?'phrase':/^[A-Z\d.]+$/.test(row.word)?'abbreviation':'word',
   status:'reference',source:{id:sourceId,sha256,...commit&&{commit}},scopeRefs:wanted.get(key),
   // ECDICT's phonetic is not guaranteed to identify a US/UK variety.
   pronunciation:row.phonetic?{ipa:row.phonetic,variety:'unspecified'}:null,
   referenceMeanings:String(row.translation||'').split(/\\n|\r?\n/).filter(Boolean),
   referenceDefinition:row.definition||'',referencePos:row.pos||'',forms:dictionaryForms(row.exchange,row.word),
   tags:String(row.tag||'').split(/\s+/).filter(Boolean),frequency:{bnc:Number(row.bnc)||null,frq:Number(row.frq)||null}});
 }
 const byId=new Map();for(const entry of entries){if(byId.has(entry.id))throw new Error('词典 ID 冲突：'+entry.id+'（'+byId.get(entry.id)+' / '+entry.word+'）');byId.set(entry.id,entry.word);}
 entries.sort((a,b)=>a.id.localeCompare(b.id));
 return {schema:1,sourceId,sha256,...commit&&{commit},entries,report:{requested:wanted.size,matched:found.size,
  missing:[...wanted.keys()].filter(key=>!found.has(key)).sort(),duplicates:duplicates.sort()}};
}

export function main(argv=process.argv.slice(2)){
 let input=null,out=path.join(root,'content/reference/ecdict.json'),scopesDir=path.join(root,'content/scopes'),commit;
 for(let i=0;i<argv.length;i++){const a=argv[i];if(a==='--out')out=path.resolve(argv[++i]);else if(a==='--scopes')scopesDir=path.resolve(argv[++i]);else if(a==='--commit')commit=argv[++i];else if(a.startsWith('-')||input)throw new Error('用法：node scripts/import-dictionary.mjs <ecdict.csv> [--out file] [--scopes dir] [--commit sha]');else input=path.resolve(a);}
 if(!input)throw new Error('缺少词典 CSV 路径');
 const body=fs.readFileSync(input),sha256=createHash('sha256').update(body).digest('hex');
 const scopes=fs.readdirSync(scopesDir).filter(n=>n.endsWith('.json')).sort().map(n=>JSON.parse(fs.readFileSync(path.join(scopesDir,n),'utf8')));
 const result=importReference(parseCSV(body.toString('utf8')),scopes,{sha256,commit});
 if(!result.entries.length)throw new Error('没有匹配到考试范围，拒绝写出空词典');
 fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(result)+'\n');
 console.log(JSON.stringify({imported:result.entries.length,requested:result.report.requested,missing:result.report.missing.length,duplicates:result.report.duplicates.length,out}));
 return result;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main();
