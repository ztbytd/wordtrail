import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,deriveIncremental,packSnapshot,sanitizeEvent,mergeEvents,question,makeQueue} from '../shared/core.mjs';
import {shardsFor} from '../shared/catalog.mjs';
import {shardCatalog} from '../scripts/catalog-shards.mjs';

const c=catalog(),HOUR=3600000,DAY=86400000,NOW=Date.now();
const words=c.books[0].units.flatMap(u=>u.words);
let n=0;
const mark=(wordId,on=true,at=NOW-HOUR,id='b_'+(n++))=>sanitizeEvent({id,type:'bookmark',at,wordId,on},c,Infinity);
const answer=(wordId,at,wrong=false)=>{const r='r_bm_'+(n++);return sanitizeEvent({id:r+':a0',type:'attempt',runId:r,index:0,qid:question(c,wordId,'meaning',0).id,at,answer:wrong?'wrong':wordId,played:true,durationMs:2000},c,Infinity);};

test('bookmark records keep only a known word and an on/off flag',()=>{
 assert.deepEqual(mark(words[0],true,NOW-HOUR,'b_x'),{id:'b_x',type:'bookmark',at:NOW-HOUR,wordId:words[0],on:true});
 assert.equal(mark(words[0],false).on,false);
 assert.equal(sanitizeEvent({id:'b_default',type:'bookmark',at:NOW,wordId:words[0],extra:'x'},c).on,true);
 assert.equal('extra' in sanitizeEvent({id:'b_extra',type:'bookmark',at:NOW,wordId:words[0],extra:'x'},c),false);
 for(const wordId of ['no_such_word',null,42,'__proto__'])assert.throws(()=>sanitizeEvent({id:'b_bad',type:'bookmark',at:NOW,wordId},c),/收藏记录无效/);
});

test('the latest bookmark record for a word wins, newest bookmark first',()=>{
 let s=derive(c,[mark(words[0],true,NOW-3*HOUR),mark(words[1],true,NOW-2*HOUR),mark(words[2],true,NOW-HOUR)],NOW);
 assert.deepEqual(s.bookmarks,[words[2],words[1],words[0]]);
 s=derive(c,[mark(words[0],true,NOW-3*HOUR),mark(words[0],false,NOW-2*HOUR)],NOW);assert.deepEqual(s.bookmarks,[]);
 // Order of arrival does not matter, only the record time.
 s=derive(c,[mark(words[0],true,NOW-HOUR),mark(words[0],false,NOW-2*HOUR)],NOW);assert.deepEqual(s.bookmarks,[words[0]]);
 // Bookmarking again moves the word to the front.
 s=derive(c,[mark(words[0],true,NOW-3*HOUR),mark(words[1],true,NOW-2*HOUR),mark(words[0],true,NOW-HOUR)],NOW);assert.deepEqual(s.bookmarks,[words[0],words[1]]);
 // A bookmark in the future is not applied yet.
 assert.deepEqual(derive(c,[mark(words[0],true,NOW+HOUR)],NOW).bookmarks,[]);
});

test('two devices bookmarking the same word merge to one record each and agree',()=>{
 const phone=[mark(words[0],true,NOW-3*HOUR,'b_phone_1'),mark(words[1],true,NOW-2*HOUR,'b_phone_2')];
 const laptop=[mark(words[0],false,NOW-HOUR,'b_laptop_1'),mark(words[1],true,NOW-90*60000,'b_laptop_2')];
 const a=mergeEvents(phone,laptop,phone),b=mergeEvents(laptop,phone,laptop);
 assert.equal(a.length,4);assert.deepEqual(a.map(e=>e.id),b.map(e=>e.id));
 assert.deepEqual(derive(c,a,NOW).bookmarks,[words[1]]);assert.deepEqual(derive(c,b,NOW).bookmarks,[words[1]]);
});

test('the wrong-word list follows the skills to consolidate, latest miss first',()=>{
 const events=[answer(words[0],NOW-3*HOUR,true),answer(words[1],NOW-2*HOUR,true),answer(words[2],NOW-HOUR,false)];
 assert.deepEqual(derive(c,events,NOW).weakWords,[words[1],words[0]]);
 // Answering it right takes a word out of the list.
 const fixed=[...events,answer(words[1],NOW-30*60000,false)];
 assert.deepEqual(derive(c,fixed,NOW).weakWords,[words[0]]);
});

test('focused practice uses the chosen words, five at a time',()=>{
 const ids=words.slice(0,8),queue=makeQueue(c,{kind:'review',bookId:c.books[0].id,wordIds:ids,seed:'focus'});
 const used=new Set(queue.map(q=>q.wordId));assert.equal(used.size,5);assert.ok([...used].every(id=>ids.includes(id)));
});

test('bookmarks survive stored snapshots and load the word shard',()=>{
 const first=[mark(words[0],true,NOW-3*HOUR),mark(words[1],true,NOW-2*HOUR)],all=[...first,mark(words[0],false,NOW-HOUR)];
 const stored=JSON.parse(JSON.stringify(packSnapshot(deriveIncremental(c,first,NOW-90*60000).snapshot)));
 const r=deriveIncremental(c,all,NOW,stored);
 assert.equal(r.mode,'incremental');assert.deepEqual(r.state.bookmarks,derive(c,all,NOW).bookmarks);assert.deepEqual(r.state.bookmarks,[words[1]]);
 // A bookmark synced from another device loads the shard of its word.
 const {index}=shardCatalog(c);
 assert.deepEqual(shardsFor(index,{events:[{type:'bookmark',wordId:words[0]}]}),shardsFor(index,{events:[{type:'attempt',qid:words[0]+'|meaning|0'}]}));
 assert.ok(shardsFor(index,{events:[{type:'bookmark',wordId:words[0]}]}).length>0);
});

function env(){
 const db=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(fs.readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 function stmt(sql,args=[]){return {bind(...a){return stmt(sql,a);},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return db.prepare(sql).run(...args);}};}
 return {db,DB:{prepare:sql=>stmt(sql),async batch(ss){db.exec('BEGIN');try{const result=[];for(const s of ss)result.push(await s.run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}}};
}
function req(path,body,user='alice'){
 const headers={origin:'https://wordtrail.test','oai-authenticated-user-id':user,'x-wordtrail-user':user};
 if(body)headers['content-type']='application/json';return new Request('https://wordtrail.test'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
}

test('bookmarks sync across devices through the server without duplicates',async()=>{
 const e=env(),raw=(id,wordId,on,at)=>({id,type:'bookmark',at,wordId,on});
 const phone=[raw('b_sync_1',words[0],true,NOW-3*HOUR),raw('b_sync_2',words[1],true,NOW-2*HOUR)];
 const laptop=[raw('b_sync_3',words[0],false,NOW-HOUR)];
 let res=await api(req('/api/sync',{events:phone}),e,c);assert.equal(res.status,200);
 res=await api(req('/api/sync',{events:[...laptop,...phone]}),e,c);assert.equal(res.status,200);
 assert.deepEqual((await res.json()).accepted.sort(),['b_sync_1','b_sync_2','b_sync_3']);
 const state=await(await api(req('/api/state'),e,c)).json();
 assert.equal(state.events.length,3);
 const events=state.events.map(event=>sanitizeEvent(event,c));
 assert.deepEqual(derive(c,mergeEvents(events,phone.map(x=>sanitizeEvent(x,c))),NOW).bookmarks,[words[1]]);
 // Another account sees none of them; a bookmark for an unknown word is refused.
 assert.deepEqual((await(await api(req('/api/state',null,'bob'),e,c)).json()).events,[]);
 assert.equal((await api(req('/api/sync',{events:[raw('b_sync_bad','no_such_word',true,NOW-HOUR)]}),e,c)).status,400);
 e.db.close();
});
