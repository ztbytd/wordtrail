// Loads catalog shards (T11). The page embeds only the index; the current
// book's shards are fetched first, then the shards the stored records use, and
// the result is the catalog object the app already expects. Later shards
// (switching books, records synced from another device) are added to the same
// object, so every module holding C sees them.
import {mergeCatalog,currentBook,shardsFor,bookShards} from '../shared/catalog.mjs';
import {storageScope} from './storage.mjs';
import {readLastSession} from './network.mjs';

export function readRecords(storage,userId){
 const scope=storageScope(userId);
 const read=key=>{try{return JSON.parse(storage?.getItem(key)||'null');}catch{return null;}};
 const saved=read('wordtrail:events:'+scope),records=read('wordtrail:draft-records:'+scope);
 return {events:Array.isArray(saved?.events)?saved.events:[],records:Array.isArray(records)?records:[],legacy:read('wordtrail:draft:'+scope)};
}

export function createCatalogLoader({index,fetch,basePath=''}){
 if(!index||!Array.isArray(index.books)||!index.books.length||!index.shards)throw new Error('词库索引缺失');
 const C=mergeCatalog(index);
 // Meanings of distractors taught only in shards this book does not load.
 Object.defineProperty(C,'meanings',{value:index.meanings||{},enumerable:false});
 const loaded=new Set(),pending=new Map();
 const url=id=>basePath+'/'+index.shards[id].path;
 async function download(id){
  const response=await fetch(url(id),{credentials:'same-origin'});
  if(!response?.ok)throw new Error('词库下载失败');
  const data=await response.json();
  if(data?.id!==id||!data.words||typeof data.words!=='object')throw new Error('词库内容无效');
  return data;
 }
 const missing=ids=>[...new Set(ids)].filter(id=>Object.hasOwn(index.shards,id)&&!loaded.has(id));
 function load(ids){
  return Promise.all(missing(ids).map(id=>{
   if(!pending.has(id))pending.set(id,download(id).then(data=>{Object.assign(C.words,data.words);loaded.add(id);}).finally(()=>pending.delete(id)));
   return pending.get(id);
  })).then(()=>C);
 }
 return {C,index,loaded,load,url,
  has:ids=>!missing(ids).length,
  hasBook:id=>!missing(bookShards(index,id)).length,
  loadBook:id=>load(bookShards(index,id)),
  forRecords:values=>shardsFor(index,values),
  // Requested again once a service worker controls the page, so shards loaded
  // before it was installed are cached for offline use too.
  warm:()=>Promise.allSettled([...loaded].map(id=>fetch(url(id),{credentials:'same-origin'}))),
  async boot(storage){
   const session=storage?readLastSession(storage):{signedIn:false,userId:null},userId=session.signedIn?session.userId:null;
   await load(bookShards(index,currentBook(index,readRecords(storage,userId).events)));
   const needed=new Set();
   if(storage)for(const scope of new Set([null,userId]))for(const id of shardsFor(index,readRecords(storage,scope)))needed.add(id);
   await load([...needed]);
   return C;
  }};
}
