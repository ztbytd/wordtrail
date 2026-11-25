import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {parseWords,validateCatalog,validateEntries,entriesToWords,validateAliases} from '../shared/core.mjs';
import {checkContent,renderReport} from './content-checks.mjs';
const contentDir=new URL('../content/',import.meta.url);
// Word entries live in content/words/*.json (arrays of entries, see
// docs/product-plan.md 1.2). A legacy content/words.txt is still read while it
// exists. Only published entries reach the catalog unless `statuses` says otherwise.
export function readEntries(dir=new URL('words/',contentDir)){
 if(!fs.existsSync(dir))return [];
 const entries=[];
 for(const name of fs.readdirSync(dir).filter(name=>name.endsWith('.json')).sort()){
  let list;try{list=JSON.parse(fs.readFileSync(new URL(name,dir),'utf8'));}catch(error){throw new Error('词条文件无法解析 '+name+'：'+error.message);}
  if(!Array.isArray(list))throw new Error('词条文件必须是数组 '+name);
  entries.push(...list);
 }
 return entries;
}
function readJSON(url,fallback){
 if(!fs.existsSync(url))return fallback;
 try{return JSON.parse(fs.readFileSync(url,'utf8'));}catch(error){throw new Error('无法解析 '+url.pathname.split('/').pop()+'：'+error.message);}
}
// content/published-ids.json lists every sense ID that has ever been published.
// Learning records depend on these IDs, so each one must stay in the catalog
// (marked retired if it is no longer taught) or be mapped in content/aliases.json.
export function checkPublishedIds(published,words,aliases){
 if(!Array.isArray(published)||!published.every(id=>typeof id==='string'))return ['published-ids.json 必须是字符串数组'];
 return published.filter(id=>!Object.hasOwn(words,id)&&!Object.hasOwn(aliases,id)).map(id=>'已发布词条不能删除 '+id+'（改为 retired: true，或在 aliases.json 中指向新ID）');
}
export function recordPublishedIds(published,words){
 return [...new Set([...(published||[]),...Object.keys(words)])].sort();
}
export function contentVersion(c){
 return createHash('sha256').update(JSON.stringify({books:c.books,words:c.words,aliases:c.aliases})).digest('hex').slice(0,12);
}
export function catalog({statuses=['published'],publishedIds=new URL('published-ids.json',contentDir)}={}){
 const books=JSON.parse(fs.readFileSync(new URL('books.json',contentDir),'utf8'));
 const entries=readEntries(),errors=validateEntries(entries);
 const words=entriesToWords(errors.length?[]:entries,{statuses});
 const legacy=new URL('words.txt',contentDir);
 if(fs.existsSync(legacy))for(const [id,word] of Object.entries(parseWords(fs.readFileSync(legacy,'utf8')))){if(words[id])errors.push('词条重复 '+id);else words[id]=word;}
 const aliases=readJSON(new URL('aliases.json',contentDir),{});
 const aliasErrors=validateAliases(aliases,words);errors.push(...aliasErrors);
 if(publishedIds&&!errors.length)errors.push(...checkPublishedIds(readJSON(publishedIds,[]),words,aliases));
 const c={...books,words,aliases:aliasErrors.length?{}:aliases};
 errors.push(...validateCatalog(c));
 // Quality checks need a structurally valid catalog; their errors block the build too.
 if(!errors.length){lastCheck=checkContent(c,{basicWords:readBasicWords()});errors.push(...lastCheck.errors.map(e=>e.id+' '+e.message));}
 if(errors.length)throw new Error(errors.join('\n'));
 c.contentVersion=contentVersion(c);
 return c;
}
// Optional content/basic-words.txt (one word per line, # comments) enables the
// out-of-scope word warning.
export function readBasicWords(url=new URL('basic-words.txt',contentDir)){
 if(!fs.existsSync(url))return null;
 return fs.readFileSync(url,'utf8').split(/\r?\n/).map(l=>l.trim()).filter(l=>l&&!l.startsWith('#'));
}
let lastCheck=null;
export function contentReport(c){return renderReport(lastCheck||checkContent(c,{basicWords:readBasicWords()}),{contentVersion:c.contentVersion});}
// After a release goes live run with --record-published so its sense IDs are
// protected from deletion in every later version.
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop())){const c=catalog();if(process.argv.includes('--record-published')){const url=new URL('published-ids.json',contentDir);fs.writeFileSync(url,JSON.stringify(recordPublishedIds(readJSON(url,[]),c.words),null,1)+'\n');}fs.writeFileSync(new URL('../content-report.md',import.meta.url),contentReport(c));console.log(JSON.stringify({version:c.version,contentVersion:c.contentVersion,books:c.books.map(b=>({id:b.id,senses:b.units.flatMap(u=>u.words).length})),uniqueSenses:Object.keys(c.words).length,retired:Object.values(c.words).filter(w=>w.retired).length,aliases:Object.keys(c.aliases).length,contexts:Object.values(c.words).reduce((n,w)=>n+w.contexts.length,0)}));}
