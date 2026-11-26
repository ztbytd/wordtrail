import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,makeQueue,lessonsFor,sanitizeEvent,shuffled,placementWords} from '../shared/core.mjs';

const base=catalog();const NOW=Date.now();
const ids=Object.keys(base.words).slice(0,60);
const big={id:'big',name:'三单元测试词书',category:'测试',description:'',cover:'00',color:'blue',units:[0,1,2].map(i=>({id:'u'+i,name:'单元'+(i+1),words:ids.slice(i*20,i*20+20)}))};
const c={...base,books:[...base.books,big]};

let clock=NOW-86400000;
function run({kind='lesson',lessonId=null,unitIndex=0,id,wrong=()=>false}){
 const qs=makeQueue(c,{bookId:'big',kind,lessonId,unitIndex,seed:id});
 const es=qs.map((q,i)=>sanitizeEvent({id:id+':a'+i,type:'attempt',runId:id,index:i,qid:q.id,at:(clock+=1000),answer:wrong(q)?'wrong':q.answer,played:true,durationMs:3000},c));
 es.push(sanitizeEvent({id:id+':complete',type:'run_complete',runId:id,at:(clock+=1000),bookId:'big',kind,lessonId,unitIndex},c));
 return {qs,es};
}
function finishUnit(unitIndex){return lessonsFor(big).filter(l=>l.unitIndex===unitIndex).flatMap(l=>run({lessonId:l.id,unitIndex,id:'r_'+l.id.replaceAll('.','_')}).es);}

test('run_complete keeps any valid unit index and clamps invalid ones',()=>{
 const e=id=>({id:id+':complete',type:'run_complete',runId:id,at:NOW,bookId:'big',kind:'challenge'});
 assert.equal(sanitizeEvent({...e('r_u2'),unitIndex:2},c).unitIndex,2);
 assert.equal(sanitizeEvent({...e('r_u9'),unitIndex:9},c).unitIndex,0);
 assert.equal(sanitizeEvent({...e('r_uf'),unitIndex:1.5},c).unitIndex,0);
 assert.equal(sanitizeEvent({...e('r_un'),unitIndex:-1},c).unitIndex,0);
});

test('finishing each unit opens the next one, beyond the second unit',()=>{
 const one=finishUnit(0);
 assert.equal(derive(c,one,NOW).unlocked.big,1);
 const two=[...one,...finishUnit(1)];
 assert.equal(derive(c,two,NOW).unlocked.big,2);
});

test('an unfinished unit does not open the following unit',()=>{
 const partial=[...finishUnit(0),...finishUnit(1).filter(e=>!e.runId.endsWith('_5'))];
 assert.equal(derive(c,partial,NOW).unlocked.big,1);
});

test('challenge can unlock the third unit and tests the second unit',()=>{
 const {qs,es}=run({kind:'challenge',unitIndex:2,id:'r_ch2'});
 assert(qs.every(q=>big.units[1].words.includes(q.wordId)));
 const s=derive(c,es,NOW);
 assert.equal(s.unlocked.big,2);assert.equal(s.recommended.big,2);
});

test('placement samples every unit of a larger book',()=>{
 const words=placementWords(big,'seed1');
 assert.equal(words.length,12);assert.equal(new Set(words).size,12);
 for(const unit of big.units)assert(words.some(id=>unit.words.includes(id)));
});

test('placement recommends the first unit with a miss, or the last when all correct',()=>{
 assert.equal(derive(c,run({kind:'placement',id:'r_pl_all'}).es,NOW).recommended.big,2);
 const missUnit1=q=>q.wordId===placementWords(big,'r_pl_miss').find(id=>big.units[1].words.includes(id));
 const s=derive(c,run({kind:'placement',id:'r_pl_miss',wrong:missUnit1}).es,NOW);
 assert.equal(s.recommended.big,1);assert.equal(s.unlocked.big,1);
 assert.equal(derive(c,run({kind:'placement',id:'r_pl_fail',wrong:()=>true}).es,NOW).recommended.big,0);
});

test('two-unit books keep the original placement draw',()=>{
 const small=[...base.books.filter(b=>b.units.length<=2),{...base.books[0],units:base.books[0].units.slice(0,2)}];
 for(const b of small)for(const seed of ['a','r_x','seed9'])
  assert.deepEqual(placementWords(b,seed),shuffled(b.units.flatMap(u=>u.words),seed).slice(0,12));
});
