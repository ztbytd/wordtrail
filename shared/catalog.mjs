// Catalog shards (T11). The build splits the catalog into an index (books,
// aliases, versions, shard paths) and word files named by content hash; see
// scripts/catalog-shards.mjs. Every word lives in exactly one shard: the shard
// of the only book that teaches it, `shared` when several books teach it, or
// `extra` when none does (retired senses kept so old records resolve). Editing
// one word therefore changes exactly one shard.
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

// The structure the rest of the code expects: {version,notice,books,words,aliases,contentVersion}.
export function mergeCatalog(index,shards=[]){
 const words={};for(const shard of shards)Object.assign(words,shard.words);
 return {version:index.version,notice:index.notice,books:index.books,words,aliases:index.aliases,contentVersion:index.contentVersion};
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
// shards of each book named by settings, completions and practice snapshots,
// and of the book teaching each answered word. A word no book teaches is a
// retired sense (extra shard) or an old ID whose alias points into a book.
export function shardsFor(index,{events=[],records=[],legacy=null}={}){
 const owners=shardOwners(index.books),known=new Set(index.books.map(book=>book.id));
 const result=new Set(),words=new Set();
 const book=id=>{if(typeof id==='string'&&known.has(id))for(const shard of bookShards(index,id))result.add(shard);};
 const run=(bookId,raw)=>{book(bookId);for(const item of list(raw?.queue))words.add(wordOf(item));};
 for(const e of list(events)){
  if(!e||typeof e!=='object')continue;
  if(e.type==='settings')book(e.book);else if(e.type==='run_complete')book(e.bookId);else if(e.type==='bookmark')words.add(e.wordId);else if(e.type==='attempt')words.add(wordOf(e.qid));
 }
 for(const record of list(records))if(record&&typeof record==='object')run(record.bookId,record.run);
 if(legacy&&typeof legacy==='object'){if(Array.isArray(legacy.queue))run(legacy.bookId,legacy);else for(const [bookId,raw] of Object.entries(legacy))run(bookId,raw);}
 const ownerBook=word=>index.books.find(b=>b.units.some(u=>u.words.includes(word)))?.id;
 for(const word of words){
  if(typeof word!=='string'||!word)continue;
  if(owners.has(word)){const shard=owners.get(word);if(!result.has(shard))book(ownerBook(word));continue;}
  if(Object.hasOwn(index.shards||{},EXTRA_SHARD))result.add(EXTRA_SHARD);
  const target=Object.hasOwn(index.aliases||{},word)?index.aliases[word]:null;
  if(typeof target==='string'&&owners.has(target)&&!result.has(owners.get(target)))book(ownerBook(target));
 }
 return [...result];
}
