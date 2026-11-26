// T11 catalog shards: one index (embedded in the page and written to
// catalog/index.json) and word files named by content hash. Shard membership is
// defined in shared/catalog.mjs, so a word belongs to exactly one shard and
// editing it changes only that shard's hash.
import {createHash} from 'node:crypto';
import {SHARED_SHARD,EXTRA_SHARD,shardOwners} from '../shared/catalog.mjs';

const SAFE_ID=/^[A-Za-z0-9_-]+$/;
export const SHARD_FILE=/^catalog\/[A-Za-z0-9_-]+\.[a-f0-9]{16}\.json$/;
export const shardHash=body=>createHash('sha256').update(body).digest('hex').slice(0,16);

export function shardCatalog(c){
 for(const book of c.books)if(!SAFE_ID.test(book.id)||[SHARED_SHARD,EXTRA_SHARD,'index'].includes(book.id))throw new Error('词书 ID 不能用作分片文件名：'+book.id);
 const owners=shardOwners(c.books),groups=new Map();
 for(const book of c.books)groups.set(book.id,{});
 groups.set(SHARED_SHARD,{});groups.set(EXTRA_SHARD,{});
 for(const [id,word] of Object.entries(c.words))groups.get(owners.get(id)??EXTRA_SHARD)[id]=word;
 for(const [id] of owners)if(!Object.hasOwn(c.words,id))throw new Error('缺少词条 '+id);
 const files={},shards={};
 for(const [id,words] of groups){
  if(!Object.keys(words).length)continue;
  const body=JSON.stringify({id,words}),hash=shardHash(body),path='catalog/'+id+'.'+hash+'.json';
  files[path]=body;shards[id]={path,hash,bytes:Buffer.byteLength(body)};
 }
 const bookShards={},meanings={};
 for(const book of c.books){
  const ids=book.units.flatMap(unit=>unit.words),own=[...new Set(ids.map(id=>owners.get(id)))].filter(id=>shards[id]).sort((a,b)=>Number(a===SHARED_SHARD)-Number(b===SHARED_SHARD));
  bookShards[book.id]=own;
  // Meaning questions show each distractor's Chinese meaning. A distractor that
  // is a word of a shard this book does not load keeps its meaning here.
  const loaded=new Set(own);
  for(const id of ids)for(const d of c.words[id].distractors)if(Object.hasOwn(c.words,d)&&!loaded.has(owners.get(d)??EXTRA_SHARD))meanings[d]=c.words[d].meaning;
 }
 const index={version:c.version,notice:c.notice,books:c.books,aliases:c.aliases,contentVersion:c.contentVersion,
  shards,bookShards,meanings:Object.fromEntries(Object.keys(meanings).sort().map(id=>[id,meanings[id]]))};
 files['catalog/index.json']=JSON.stringify(index);
 return {index,files};
}
