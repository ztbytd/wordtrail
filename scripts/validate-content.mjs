import fs from 'node:fs';
import {parseWords,validateCatalog,validateEntries,entriesToWords} from '../shared/core.mjs';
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
export function catalog({statuses=['published']}={}){
 const books=JSON.parse(fs.readFileSync(new URL('books.json',contentDir),'utf8'));
 const entries=readEntries(),errors=validateEntries(entries);
 const words=entriesToWords(errors.length?[]:entries,{statuses});
 const legacy=new URL('words.txt',contentDir);
 if(fs.existsSync(legacy))for(const [id,word] of Object.entries(parseWords(fs.readFileSync(legacy,'utf8')))){if(words[id])errors.push('词条重复 '+id);else words[id]=word;}
 const c={...books,words};
 errors.push(...validateCatalog(c));
 if(errors.length)throw new Error(errors.join('\n'));
 return c;
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop())){const c=catalog();console.log(JSON.stringify({version:c.version,books:c.books.map(b=>({id:b.id,senses:b.units.flatMap(u=>u.words).length})),uniqueSenses:Object.keys(c.words).length,contexts:Object.values(c.words).reduce((n,w)=>n+w.contexts.length,0)}));}
