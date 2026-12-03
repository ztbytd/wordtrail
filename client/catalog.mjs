// Loads catalog shards (T11). The page embeds only the index; the current
// book's shards are fetched first, then the shards the stored records use, and
// the result is the catalog object the app already expects. Later shards
// (switching books, records synced from another device) are added to the same
// object, so every module holding C sees them.
import {mergeCatalog,currentBook,shardsFor,bookShards,wordShards,lazyBook,unitWords} from '../shared/catalog.mjs';
import {lessonsFor,placementWords} from '../shared/core.mjs';
import {searchCatalog,buildSearchIndex} from '../shared/catalog-search.mjs';
import {storageScope} from './storage.mjs';
import {readLastSession} from './network.mjs';

export function readRecords(storage,userId){
 const scope=storageScope(userId);
 const read=key=>{try{return JSON.parse(storage?.getItem(key)||'null');}catch{return null;}};
 const saved=read('wordtrail:events:'+scope),records=read('wordtrail:draft-records:'+scope);
 return {events:Array.isArray(saved?.events)?saved.events:[],records:Array.isArray(records)?records:[],legacy:read('wordtrail:draft:'+scope)};
}
export function practiceWordIds(index,{kind='lesson',bookId,lessonId,unitIndex=0,wordIds=[],seed}={}){
 const book=index.books.find(book=>book.id===bookId);if(!book)throw new Error('未知词书');
 if(kind==='placement')return placementWords(book,seed);
 if(kind==='challenge')return unitWords(index,bookId,Math.max(0,unitIndex-1));
 if(kind==='review')return wordIds;
 const lesson=lessonsFor(book).find(lesson=>lesson.id===lessonId);if(!lesson)throw new Error('未知课程');return lesson.words;
}

export function createCatalogLoader({index,fetch,basePath=''}){
 if(!index||!Array.isArray(index.books)||!index.books.length||!index.shards)throw new Error('词库索引缺失');
 const C=mergeCatalog(index);
 // Meanings of distractors taught only in shards this book does not load.
 Object.defineProperty(C,'meanings',{value:index.meanings||{},enumerable:false});
 const loaded=new Set(),pending=new Map(),downloads=[];let activeDownloads=0,searchIndex=null,searchPending=null;
 const url=id=>basePath+'/'+index.shards[id].path;
 async function download(id){
  const response=await fetch(url(id),{credentials:'same-origin'});
  if(!response?.ok)throw new Error('词库下载失败');
  const data=await response.json();
  if(data?.id!==id||!data.words||typeof data.words!=='object')throw new Error('词库内容无效');
  return data;
 }
 function scheduleDownload(id){
  return new Promise((resolve,reject)=>{
   downloads.push({id,resolve,reject});
   function start(){
    while(activeDownloads<6&&downloads.length){
     const next=downloads.shift();activeDownloads++;
     download(next.id).then(next.resolve,next.reject).finally(()=>{activeDownloads--;start();});
    }
   }
   start();
  });
 }
 const missing=ids=>[...new Set(ids)].filter(id=>Object.hasOwn(index.shards,id)&&!loaded.has(id));
 function load(ids){
  return Promise.all(missing(ids).map(id=>{
   if(!pending.has(id))pending.set(id,scheduleDownload(id).then(data=>{Object.assign(C.words,data.words);loaded.add(id);}).finally(()=>pending.delete(id)));
   return pending.get(id);
  })).then(()=>C);
 }
 async function loadSearch(){
  if(searchIndex)return searchIndex;
  if(!searchPending)searchPending=(async()=>{
   if(!index.search){await load(Object.keys(index.shards));return buildSearchIndex(C);}
   const response=await fetch(basePath+'/'+index.search.path,{credentials:'same-origin'});if(!response?.ok)throw new Error('检索索引下载失败');
   const data=await response.json();
   if(data?.id!=='search'||data.schema!==1||!Array.isArray(data.entries)||data.contentVersion!==index.contentVersion)throw new Error('检索索引内容无效');
   return data;
  })().then(data=>{searchIndex=data;return data;}).finally(()=>{searchPending=null;});
  return searchPending;
 }
 const loadWords=ids=>load(wordShards(index,ids));
 const startShards=id=>lazyBook(index,id)?wordShards(index,unitWords(index,id)):bookShards(index,id);
 return {C,index,loaded,load,url,
  has:ids=>!missing(ids).length,
  hasBook:id=>!missing(bookShards(index,id)).length,
  loadBook:id=>load(bookShards(index,id)),
  hasBookStart:id=>!missing(startShards(id)).length,
  loadBookStart:id=>load(startShards(id)),
  loadUnit:(id,unitIndex)=>loadWords(unitWords(index,id,unitIndex)),
  practiceWordIds:options=>practiceWordIds(index,options),
  loadWords,
  hasWords:ids=>!missing(wordShards(index,ids)).length,
  async loadWord(id){
   const target=index.aliases?.[id]||id,entry=target.split('~')[0];await loadWords(index.entrySenses?.[entry]||[target]);
   return C.words[id]??C.words[target]??null;
  },
  loadSearch,
  async search(query,options){return searchCatalog(await loadSearch(),query,options);},
  forRecords:values=>shardsFor(index,values),
  // Requested again once a service worker controls the page, so shards loaded
  // before it was installed are cached for offline use too.
  warm:()=>Promise.allSettled([...loaded].map(url).concat(searchIndex&&index.search?[basePath+'/'+index.search.path]:[]).map(path=>fetch(path,{credentials:'same-origin'}))),
  async boot(storage){
   const session=storage?readLastSession(storage):{signedIn:false,userId:null},userId=session.signedIn?session.userId:null;
   await load(startShards(currentBook(index,readRecords(storage,userId).events)));
   const needed=new Set();
   if(storage)for(const scope of new Set([null,userId]))for(const id of shardsFor(index,readRecords(storage,scope)))needed.add(id);
   await load([...needed]);
   return C;
  }};
}
