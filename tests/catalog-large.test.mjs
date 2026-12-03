import test from 'node:test';
import assert from 'node:assert/strict';
import {shardCatalog} from '../scripts/catalog-shards.mjs';
import {createCatalogLoader,practiceWordIds} from '../client/catalog.mjs';
import {wordShard,bookShards,shardsFor} from '../shared/catalog.mjs';
import {lessonsFor,makeQueue,placementUnit,derive,deriveIncremental,sanitizeEvent} from '../shared/core.mjs';
import {meaningChoices} from '../shared/presentation.mjs';

function fixture(){
 const words={},units=[];for(let i=0;i<4000;i++){const id='term'+i;words[id]={id,entryId:id,word:id,pos:'n.',meaning:'词义'+i,contexts:[{cloze:'The clearly identified ____ belongs to this category.',translation:'这个明确标识的词属于这一类。'},{cloze:'We looked at the ____ shown on that page.',translation:'我们看了那一页显示的词。'}],distractors:[0,1,2].map(n=>'term'+((i+1000+n)%4000))};if(i%20===0)units.push({id:'u'+i/20,name:'单元'+i/20,words:[]});units.at(-1).words.push(id);}
 return {version:'fixture',notice:'',contentVersion:'large',aliases:{},books:[{id:'cet4',name:'四级',units}],words};
}
const store=value=>({getItem:key=>value[key]??null});
test('a 4000-word book boots one stable 200-word block and displays unloaded distractor labels',async()=>{
 const c=fixture(),{index,files}=shardCatalog(c),requests=[],loader=createCatalogLoader({index,fetch:async url=>{requests.push(url);return new Response(files[url.slice(1)]);}});
 assert.equal(index.shardLayout.algorithm,'owner-unit-v2');await loader.boot(store({}));assert.equal(requests.length,1);assert.equal(Object.keys(loader.C.words).length,200);assert(!loader.C.words.term1000);assert(bookShards(index,'cet4').length>=20);
 const q=makeQueue(loader.C,{bookId:'cet4',lessonId:lessonsFor(c.books[0])[0].id})[0];const labels=meaningChoices(loader.C,q);assert.equal(labels.length,4);assert(labels.every(choice=>!choice.label.includes('undefined')));
 await loader.loadUnit('cet4',25);assert.equal(requests.length,2);assert(loader.C.words.term500);assert(!loader.C.words.term3000);
});
test('saved distant queues and actual history load their blocks without fetching historical whole books',async()=>{
 const {index,files}=shardCatalog(fixture()),values={'wordtrail:events:guest':JSON.stringify({events:[{id:'settings',type:'settings',at:1,book:'cet4'},{id:'attempt',type:'attempt',qid:'term3900|meaning|0',at:2}]}),'wordtrail:draft-records:guest':JSON.stringify([{bookId:'cet4',run:{queue:['term2500|context|0']}}])};
 const requested=[],loader=createCatalogLoader({index,fetch:async url=>{requested.push(url);return new Response(files[url.slice(1)]);}});await loader.boot(store(values));assert(loader.C.words.term3900);assert(loader.C.words.term2500);assert.equal(requested.length,3);
 assert.equal(shardsFor(index,{events:[{type:'settings',book:'cet4'}]}).length,0);
});
test('placement preflight fetches exactly the sampled IDs before seeded queue creation; edits keep unrelated blocks stable',async()=>{
 const c=fixture(),a=shardCatalog(c),loader=createCatalogLoader({index:a.index,fetch:async url=>new Response(a.files[url.slice(1)])}),options={kind:'placement',bookId:'cet4',seed:'fixed'};
 const ids=practiceWordIds(a.index,options);assert.equal(ids.length,12);await loader.loadWords(ids);assert.equal(makeQueue(loader.C,options).length,12);assert(loader.loaded.size<bookShards(a.index,'cet4').length);
 c.words.term5.meaning+='修订';const b=shardCatalog(c),changed=Object.keys(a.index.shards).filter(id=>a.index.shards[id].hash!==b.index.shards[id].hash);assert.deepEqual(changed,[wordShard(a.index,'term5')]);
});

test('a saved perfect placement keeps its old course boundary after hundreds of units are appended',()=>{
 const c=fixture(),old={...c.books[0],units:c.books[0].units.slice(0,27)},ids=practiceWordIds({books:[old]},{bookId:old.id,kind:'placement',seed:'historic'}),first=ids.map(id=>({qid:id+'|meaning|0',correct:true}));
 assert.equal(placementUnit(old,first,true),26);assert.equal(placementUnit(c.books[0],first,true),26);
 const current=practiceWordIds(c,{bookId:old.id,kind:'placement',seed:'new'}).map(id=>({qid:id+'|meaning|0',correct:true}));assert.equal(placementUnit(c.books[0],current,true),199);
 const two={...old,units:old.units.slice(0,2)};assert.equal(placementUnit(c.books[0],[{qid:two.units[0].words[0]+'|context|0',correct:true}],true),1);
 const oldCatalog={...c,books:[old]},now=Date.now(),runId='historic-placement',queue=makeQueue(oldCatalog,{kind:'placement',bookId:old.id,seed:runId});
 const events=queue.map((q,index)=>sanitizeEvent({id:runId+':a'+index,type:'attempt',runId,index,qid:q.id,at:now-30000+index*1000,answer:q.answer,played:true,durationMs:1000},oldCatalog));events.push(sanitizeEvent({id:runId+':complete',type:'run_complete',runId,bookId:old.id,kind:'placement',at:now-10000},oldCatalog));
 const before=derive(oldCatalog,events,now),after=derive(c,events,now);assert.equal(before.unlocked.cet4,26);assert.deepEqual(after.unlocked,before.unlocked);assert.deepEqual(after.recommended,before.recommended);assert.deepEqual(after.completed,before.completed);assert.deepEqual(after.learned,before.learned);assert.deepEqual(after.skills,before.skills);assert.equal(after.xp,before.xp);
 const snapshot=deriveIncremental(oldCatalog,events,now).snapshot;assert.deepEqual(deriveIncremental(c,events,now,snapshot).state,after);
});
