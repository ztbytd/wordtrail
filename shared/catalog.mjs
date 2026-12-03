// Catalog shards (T11). The build splits the catalog into an index (books,
// aliases, versions, shard paths) and word files named by content hash; see
// scripts/catalog-shards.mjs. Current shards group words by the exact set of
// books using them, then by stable word-ID buckets. The legacy owner helpers
// remain available for old indexes (`shared`, one book ID, or `extra`).
export const SHARED_SHARD='shared',EXTRA_SHARD='extra';

const ownersCache=new WeakMap();
// word ID -> shard ID for every word a book teaches.
export function shardOwners(books){
 if(ownersCache.has(books))return ownersCache.get(books);
 const seen=new Map();
 for(const book of books)for(const unit of book.units)for(const id of unit.words){if(!seen.has(id))seen.set(id,new Set());seen.get(id).add(book.id);}
 const owners=new Map([...seen].map(([id,set])=>[id,set.size>1?SHARED_SHARD:[...set][0]]));
 ownersCache.set(books,owners);return owners;
}
export const shardOfWord=(books,id)=>shardOwners(books).get(id)??EXTRA_SHARD;

// Owner-set groups exclude words shared only by other books. Length prefixes
// make the group name unambiguous even when a book ID contains underscores.
const groupsCache=new WeakMap();
export function wordGroups(books){
 if(groupsCache.has(books))return groupsCache.get(books);
 const owners=new Map();
 for(const book of books)for(const unit of book.units)for(const id of unit.words){if(!owners.has(id))owners.set(id,new Set());owners.get(id).add(book.id);}
 const groups=new Map([...owners].map(([id,set])=>[id,'words-'+[...set].sort().map(book=>book.length+'_'+book).join('_')]));
 groupsCache.set(books,groups);return groups;
}
export function shardBucket(id,count){let value=2166136261;for(const char of id)value=Math.imul(value^char.charCodeAt(0),16777619);return (value>>>0)%count;}
const unitGroupsCache=new WeakMap();
export function unitWordGroups(books,unitsPerShard=10){
 if(!unitGroupsCache.has(books))unitGroupsCache.set(books,new Map());const cache=unitGroupsCache.get(books);if(cache.has(unitsPerShard))return cache.get(unitsPerShard);
 const groups=wordGroups(books),out=new Map();
 for(const book of [...books].sort((a,b)=>a.id.localeCompare(b.id)))for(const [index,unit]of book.units.entries())for(const id of unit.words)if(!out.has(id))out.set(id,groups.get(id)+'-part-'+String(Math.floor(index/unitsPerShard)).padStart(4,'0'));
 cache.set(unitsPerShard,out);return out;
}
export const lazyBook=(index,id)=>index.loading?.mode==='unit-v1'&&(index.books.find(book=>book.id===id)?.units.reduce((n,unit)=>n+unit.words.length,0)||0)>=index.loading.minimumWords;
export const unitWords=(index,bookId,unitIndex=0)=>index.books.find(book=>book.id===bookId)?.units[unitIndex]?.words||[];
export function wordShard(index,id){
 if(typeof id!=='string')return null;
 if(!wordGroups(index.books).has(id)&&Object.hasOwn(index.aliases||{},id))id=index.aliases[id];
 let shard;
 if(index.shardLayout?.algorithm==='owner-unit-v2'){
  shard=unitWordGroups(index.books,index.shardLayout.unitsPerShard).get(id);
  if(!shard){const count=index.shardLayout.extraBuckets;shard=count===1?EXTRA_SHARD:EXTRA_SHARD+'-'+String(shardBucket(id,count)).padStart(2,'0');}
 }else if(index.shardLayout?.algorithm==='owner-fnv1a-v1'){
  const group=wordGroups(index.books).get(id)??EXTRA_SHARD,count=index.shardLayout.groups[group];
  if(!count)return null;
  shard=count===1?group:group+'-'+String(shardBucket(id,count)).padStart(2,'0');
 }else shard=shardOfWord(index.books,id);
 return Object.hasOwn(index.shards||{},shard)?shard:null;
}
export const wordShards=(index,ids)=>[...new Set(ids.map(id=>wordShard(index,id)).filter(Boolean))];

// The structure the rest of the code expects: {version,notice,books,words,aliases,contentVersion}.
export function mergeCatalog(index,shards=[]){
 const words={};for(const shard of shards)Object.assign(words,shard.words);
 const result={version:index.version,notice:index.notice,books:index.books,words,aliases:index.aliases,contentVersion:index.contentVersion};
 Object.defineProperty(result,'optionGlosses',{value:index.optionGlosses||{},enumerable:false});
 return result;
}

export const bookShards=(index,bookId)=>(index.bookShards?.[bookId]||[]).filter(id=>Object.hasOwn(index.shards||{},id));

const list=value=>Array.isArray(value)?value:[];
const wordOf=item=>{const id=typeof item==='string'?item:item&&typeof item.id==='string'?item.id:null;return id?id.split('|')[0]:null;};

// The book derive() would select: the last settings event naming a known book,
// in the order mergeEvents() applies them.
export function currentBook(index,events=[],now=Date.now()){
 const known=new Set(index.books.map(book=>book.id));let best=null;
 for(const e of list(events)){
  if(e?.type!=='settings'||!known.has(e.book)||typeof e.id!=='string')continue;
  const at=Number(e.at);if(!Number.isFinite(at)||at>now)continue;
  if(!best||at>best.at||(at===best.at&&e.id.localeCompare(best.id)>0))best={at,id:e.id,book:e.book};
 }
 return best?.book??index.books[0].id;
}

// Shards that stored or received records need so every record resolves: the
// legacy whole books, plus actual answered/bookmarked/queued words. Large books
// do not turn an old settings/completion record into a whole-book download.
export function shardsFor(index,{events=[],records=[],legacy=null}={}){
 const known=new Set(index.books.map(book=>book.id));
 const result=new Set(),words=new Set();
 const book=id=>{if(typeof id==='string'&&known.has(id)&&!lazyBook(index,id))for(const shard of bookShards(index,id))result.add(shard);};
 const run=(bookId,raw)=>{book(bookId);for(const item of list(raw?.queue))words.add(wordOf(item));};
 for(const e of list(events)){
  if(!e||typeof e!=='object')continue;
  if(e.type==='settings')book(e.book);else if(e.type==='run_complete')book(e.bookId);else if(e.type==='bookmark')words.add(e.wordId);else if(e.type==='attempt')words.add(wordOf(e.qid));
 }
 for(const record of list(records))if(record&&typeof record==='object')run(record.bookId,record.run);
 if(legacy&&typeof legacy==='object'){if(Array.isArray(legacy.queue))run(legacy.bookId,legacy);else for(const [bookId,raw] of Object.entries(legacy))run(bookId,raw);}
 for(const word of words){
  if(typeof word!=='string'||!word)continue;
  const shard=wordShard(index,word);if(shard)result.add(shard);
 }
 return [...result];
}
