import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from '../scripts/validate-content.mjs';
import {eventLocked} from '../shared/entitlements.mjs';

// T23 follow-up: the server itself refuses progress in locked units of a
// premium book, so a modified client cannot bypass the client-side lock.
const base=catalog(),NOW=Date.now();
const c={...base,books:base.books.map(book=>book.id==='cet6'?{...book,access:'premium'}:book)};
const book=c.books.find(item=>item.id==='cet6'),free=c.books.find(item=>item.id==='cet4');

function env(owned=[]){
 const db=new DatabaseSync(':memory:');
 for(const name of fs.readdirSync(new URL('../drizzle/',import.meta.url)).filter(name=>name.endsWith('.sql')).sort())db.exec(fs.readFileSync(new URL('../drizzle/'+name,import.meta.url),'utf8'));
 function stmt(sql,args=[]){return {bind(...a){return stmt(sql,a);},async all(){return {results:db.prepare(sql).all(...args)};},async run(){return db.prepare(sql).run(...args);}};}
 const state={owned};
 return {db,state,DB:{prepare:sql=>stmt(sql),async batch(ss){db.exec('BEGIN');try{const result=[];for(const s of ss)result.push(await s.run());db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}}},entitlements:async()=>state.owned};
}
function req(path,body,user='alice'){
 const headers={origin:'https://wordtrail.test','oai-authenticated-user-id':user,'x-wordtrail-user':user};
 if(body)headers['content-type']='application/json';return new Request('https://wordtrail.test'+path,{method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined});
}
const complete=(runId,b,unitIndex,n,kind='lesson')=>({id:runId+':complete',type:'run_complete',at:NOW-60000,runId,kind,bookId:b.id,lessonId:kind==='lesson'?b.id+'.'+b.units[unitIndex].id+'.'+n:null,unitIndex});

test('eventLocked only concerns lessons and challenges in locked units of premium books',()=>{
 assert.equal(eventLocked(c,complete('r1',book,0,0),[],NOW),false);
 assert.equal(eventLocked(c,complete('r2',book,1,0),[],NOW),true);
 assert.equal(eventLocked(c,complete('r3',book,1,0),[{bookId:'cet6',expiresAt:null}],NOW),false);
 assert.equal(eventLocked(c,complete('r4',book,1,0),[{bookId:'cet6',expiresAt:NOW-1}],NOW),true);
 assert.equal(eventLocked(c,complete('r5',free,1,0),[],NOW),false);
 assert.equal(eventLocked(c,{...complete('r6',book,1,0,'challenge')},[],NOW),true);
 assert.equal(eventLocked(c,{...complete('r7',book,1,0,'review')},[],NOW),false);
 assert.equal(eventLocked(c,{type:'settings'},[],NOW),false);
 // A forged unitIndex cannot hide a lesson of a locked unit.
 assert.equal(eventLocked(c,{...complete('r8',book,1,0),unitIndex:0},[],NOW),true);
});

test('the server keeps locked-unit completions out of the account but still acknowledges them',async()=>{
 const e=env();
 const open=complete('run_open',book,0,0),locked=complete('run_locked',book,1,0),other=complete('run_free',free,1,0);
 const res=await api(req('/api/sync',{events:[open,locked,other]}),e,c),data=await res.json();
 assert.equal(res.status,200);
 assert.deepEqual(data.accepted.sort(),[open.id,locked.id,other.id].sort());
 assert.deepEqual(data.refused,[locked.id]);
 const stored=(await(await api(req('/api/state'),e,c)).json()).events.map(event=>event.id).sort();
 assert.deepEqual(stored,[open.id,other.id].sort());
 e.db.close();
});

test('an active entitlement lets the same completion through',async()=>{
 const e=env([{bookId:'cet6',expiresAt:null}]),locked=complete('run_paid',book,1,0);
 const data=await(await api(req('/api/sync',{events:[locked]}),e,c)).json();
 assert.equal(data.refused,undefined);
 assert.deepEqual((await(await api(req('/api/state'),e,c)).json()).events.map(event=>event.id),[locked.id]);
 e.db.close();
});

test('an expired entitlement stops counting and other accounts are unaffected',async()=>{
 const e=env([{bookId:'cet6',expiresAt:NOW-1000}]),locked=complete('run_expired',book,1,0);
 assert.deepEqual((await(await api(req('/api/sync',{events:[locked]}),e,c)).json()).refused,[locked.id]);
 e.state.owned=[{bookId:'cet6',expiresAt:NOW+86400000}];
 const later=complete('run_later',book,1,1);
 assert.equal((await(await api(req('/api/sync',{events:[later]},'bob'),e,c)).json()).refused,undefined);
 e.db.close();
});

test('without an entitlement lookup (plain API use) nothing is refused',async()=>{
 const e=env();delete e.entitlements;
 const data=await(await api(req('/api/sync',{events:[complete('run_plain',book,1,0)]}),e,c)).json();
 assert.equal(data.refused,undefined);
 e.db.close();
});
