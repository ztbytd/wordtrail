// This file contains labels for search results, never example sentences or quiz
// payloads. A result ID can be passed to catalogLoader.loadWord() for its detail.
export const normalizeSearch=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'").trim().replace(/\s+/g,' ');

export function buildSearchIndex(catalog){
 const books=new Map();
 for(const book of catalog.books)for(const unit of book.units)for(const id of unit.words){if(!books.has(id))books.set(id,new Set());books.get(id).add(book.id);}
 return {id:'search',schema:1,contentVersion:catalog.contentVersion,entries:Object.keys(catalog.words).sort().map(id=>{
  const word=catalog.words[id];
  return {id,word:word.word,meaning:word.meaning,variants:[...new Set([...(word.variants||[]),...(word.forms||[])])],books:[...(books.get(id)||[])].sort(),...word.pos&&{pos:word.pos},...word.retired&&{retired:true}};
 })};
}

const prepared=new WeakMap();
export function searchCatalog(index,query,{bookId='',limit=30,offset=0,includeRetired=false}={}){
 const text=normalizeSearch(query);if(!text)return [];
 if(!index||index.id!=='search'||!Array.isArray(index.entries))throw new Error('检索索引无效');
 if(!prepared.has(index))prepared.set(index,index.entries.map(entry=>({entry,word:normalizeSearch(entry.word),variants:(entry.variants||[]).map(normalizeSearch),meaning:normalizeSearch(entry.meaning)})));
 const terms=text.split(' '),found=[];
 for(const row of prepared.get(index)){
  const {entry,word,variants,meaning}=row;
  if((!includeRetired&&entry.retired)||(bookId&&!entry.books.includes(bookId)))continue;
  const fields=[word,...variants,meaning];if(!terms.every(term=>fields.some(field=>field.includes(term))))continue;
  const score=word===text?0:variants.includes(text)?1:word.startsWith(text)?2:variants.some(value=>value.startsWith(text))?3:meaning===text?4:word.includes(text)?5:6;
  found.push({entry,score});
 }
 found.sort((a,b)=>a.score-b.score||a.entry.word.localeCompare(b.entry.word,'en')||a.entry.id.localeCompare(b.entry.id,'en'));
 const start=Number.isInteger(offset)&&offset>0?offset:0,count=Number.isInteger(limit)?Math.max(0,Math.min(limit,200)):30;
 return found.slice(start,start+count).map(row=>row.entry);
}
