// T11 catalog shards: one index (embedded in the page and written to
// catalog/index.json) and word files named by content hash. Shard membership is
// defined in shared/catalog.mjs, so a word belongs to exactly one shard and
// editing it changes only that shard's hash.
import {createHash} from 'node:crypto';
import {EXTRA_SHARD,wordGroups,unitWordGroups,shardBucket,wordShard} from '../shared/catalog.mjs';
import {buildSearchIndex} from '../shared/catalog-search.mjs';

const SAFE_ID=/^[A-Za-z0-9_-]+$/;
export const SHARD_FILE=/^catalog\/[A-Za-z0-9_-]+\.[a-f0-9]{16}\.json$/;
export const shardHash=body=>createHash('sha256').update(body).digest('hex').slice(0,16);

export function shardCatalog(c,{targetWords=200}={}){
 if(!Number.isInteger(targetWords)||targetWords<1)throw new Error('分片目标词数无效');
 for(const book of c.books)if(!SAFE_ID.test(book.id))throw new Error('词书 ID 不能用作分片文件名：'+book.id);
 const owners=wordGroups(c.books),groups=new Map();
 for(const [id] of owners)if(!Object.hasOwn(c.words,id))throw new Error('缺少词条 '+id);
 for(const [id,word] of Object.entries(c.words)){const group=owners.get(id)??EXTRA_SHARD;if(!groups.has(group))groups.set(group,{});groups.get(group)[id]=word;}
 // The number of buckets is fixed for a group, rather than sorted chunks whose
 // boundaries shift when a headword is inserted. A normal word edit changes one
 // detail file. Small catalogs keep one request per owner group.
 // Legacy/synthetic indexes can contain unbounded units; retain their FNV
 // layout. Real course units are capped at twenty words.
 const large=c.books.every(book=>book.units.every(unit=>unit.words.length<=20))&&c.books.some(book=>book.units.reduce((n,unit)=>n+unit.words.length,0)>=1000);
 const shardLayout=large?{algorithm:'owner-unit-v2',unitsPerShard:Math.max(1,Math.floor(targetWords/20)),extraBuckets:Math.max(1,2**Math.ceil(Math.log2((Object.keys(groups.get(EXTRA_SHARD)||{}).length||1)/targetWords)))}:{algorithm:'owner-fnv1a-v1',groups:{}};
 const unitGroups=large?unitWordGroups(c.books,shardLayout.unitsPerShard):null;
 if(!large)for(const [group,words] of groups)shardLayout.groups[group]=Object.keys(words).length<=targetWords?1:Math.max(4,2**Math.ceil(Math.log2(Object.keys(words).length/targetWords)));
 const buckets=new Map();
 for(const [group,words] of groups)for(const id of Object.keys(words).sort()){
  const count=large?shardLayout.extraBuckets:shardLayout.groups[group],bucket=large?(unitGroups.get(id)??(count===1?EXTRA_SHARD:EXTRA_SHARD+'-'+String(shardBucket(id,count)).padStart(2,'0'))):(count===1?group:group+'-'+String(shardBucket(id,count)).padStart(2,'0'));
  if(!buckets.has(bucket))buckets.set(bucket,{});buckets.get(bucket)[id]=words[id];
 }
 const files={},shards={};
 for(const [id,words] of [...buckets].sort(([a],[b])=>a.localeCompare(b))){
  if(!Object.keys(words).length)continue;
  const body=JSON.stringify({id,words}),hash=shardHash(body),path='catalog/'+id+'.'+hash+'.json';
  files[path]=body;shards[id]={path,hash,bytes:Buffer.byteLength(body),count:Object.keys(words).length};
 }
 const bookShards={},meanings={},optionGlosses={},senses={};
 for(const word of Object.values(c.words)){const entryId=word.entryId||word.id;(senses[entryId]??=[]).push(word.id);}
 for(const book of c.books){
  const ids=book.units.flatMap(unit=>unit.words),own=[...new Set(ids.map(id=>wordShard({books:c.books,shards,shardLayout},id)))].filter(Boolean).sort();
  bookShards[book.id]=own;
  // Meaning questions show each distractor's Chinese meaning. A distractor that
  // is a word of a shard this book does not load keeps its meaning here.
  const loaded=new Set(own);
  for(const id of ids)for(const d of c.words[id].distractors||[])if(Object.hasOwn(c.words,d)&&!loaded.has(wordShard({books:c.books,shards,shardLayout},d))){meanings[d]=c.words[d].meaning;optionGlosses[d]={word:c.words[d].word,meaning:c.words[d].meaning};}
 }
 const searchBody=JSON.stringify(buildSearchIndex(c)),searchHash=shardHash(searchBody),searchPath='catalog/search.'+searchHash+'.json';files[searchPath]=searchBody;
 if(large)for(const [id,word]of Object.entries(c.words))optionGlosses[id]={word:word.word,meaning:word.meaning};
 const index={version:c.version,notice:c.notice,books:c.books,aliases:c.aliases,contentVersion:c.contentVersion,...large&&{loading:{mode:'unit-v1',minimumWords:1000}},
  shardLayout,shards,bookShards,entrySenses:Object.fromEntries(Object.entries(senses).filter(([,ids])=>ids.length>1)),optionGlosses,search:{path:searchPath,hash:searchHash,bytes:Buffer.byteLength(searchBody),count:Object.keys(c.words).length},meanings:Object.fromEntries(Object.keys(meanings).sort().map(id=>[id,meanings[id]]))};
 files['catalog/index.json']=JSON.stringify(index);
 return {index,files};
}
