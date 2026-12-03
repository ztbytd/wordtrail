import test from 'node:test';
import assert from 'node:assert/strict';
import {derive,deriveIncremental,packSnapshot,sanitizeEvent,question,hash,goalForNewWords,isValidNewWordGoal,isValidReviewLimit,NEW_WORD_GOALS,REVIEW_LIMITS,NEW_WORD_GOAL_MIN,NEW_WORD_GOAL_MAX,REVIEW_LIMIT_MIN,REVIEW_LIMIT_MAX,DEFAULT_NEW_WORD_GOAL,DEFAULT_REVIEW_LIMIT} from '../shared/core.mjs';
import {dailyPlan,addDays} from '../shared/plan.mjs';

const DAY=86400000,NOW=Date.UTC(2026,11,4,4);
function fixture(count=60){
 const ids=Array.from({length:count},(_,i)=>'settingword'+i);
 const words=Object.fromEntries(ids.map(id=>[id,{id,word:id,meaning:'测试释义'+id,contexts:[{cloze:'We see ____ here.',translation:'我们在这里见到它。'},{cloze:'They need ____ today.',translation:'他们今天需要它。'}],distractors:['othera','otherb','otherc']}]));
 const book={id:'settings-book',name:'设置测试',units:Array.from({length:Math.ceil(count/20)},(_,i)=>({id:'unit'+i,name:'单元'+i,words:ids.slice(i*20,i*20+20)}))};
 return {books:[book],words,aliases:{},contentVersion:'custom-goals-fixture'};
}
const c=fixture(),ids=Object.keys(c.words);
const rawSettings=(id,values,at=NOW-DAY)=>({id,type:'settings',at,...values});
const settings=(id,values,at)=>sanitizeEvent(rawSettings(id,values,at),c,NOW);
const miss=(catalog,wordId,i)=>sanitizeEvent({id:'settings-run'+i+':a0',type:'attempt',at:NOW-DAY+i,runId:'settings-run'+i,index:0,qid:question(catalog,wordId,'meaning').id,answer:'wrong'},catalog,NOW);
function plain(v){if(v instanceof Set)return [...v].map(plain);if(Array.isArray(v))return v.map(plain);if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).map(([k,v])=>[k,plain(v)]));return v;}

test('daily count helpers accept only numbers in the bounded integer ranges',()=>{
 assert.deepEqual(NEW_WORD_GOALS,[10,20,30,50]);assert.deepEqual(REVIEW_LIMITS,[20,50,100,200,500]);
 assert.equal(NEW_WORD_GOAL_MIN,1);assert.equal(NEW_WORD_GOAL_MAX,200);assert.equal(REVIEW_LIMIT_MIN,1);assert.equal(REVIEW_LIMIT_MAX,1000);
 for(const value of [1,17,25,199,200])assert.equal(isValidNewWordGoal(value),true,String(value));
 for(const value of [1,37,201,999,1000])assert.equal(isValidReviewLimit(value),true,String(value));
 for(const value of [undefined,null,true,false,'17','37',{},[],new Number(17),NaN,Infinity,-Infinity,0,-1,1.5,Number.MAX_SAFE_INTEGER]){
  assert.equal(isValidNewWordGoal(value),false);assert.equal(isValidReviewLimit(value),false);
 }
 assert.equal(isValidNewWordGoal(201),false);assert.equal(isValidReviewLimit(1001),false);
 assert.deepEqual([1,19,20,29,30,200].map(goalForNewWords),[5,5,10,10,15,15]);
 for(const value of [undefined,NaN,Infinity,0,-1,2.5,201,'30'])assert.equal(goalForNewWords(value),10);
});

test('sanitizing and folding custom settings retain valid values and ignore invalid overwrites',()=>{
 for(const [newWords,reviewLimit]of [[1,1],[17,37],[200,1000]]){
  const event=settings('valid-'+newWords,{newWords,reviewLimit});
  assert.equal(event.newWords,newWords);assert.equal(event.reviewLimit,reviewLimit);
  const state=derive(c,[event],NOW);assert.equal(state.newWords,newWords);assert.equal(state.reviewLimit,reviewLimit);
 }
 for(const bad of [NaN,Infinity,-Infinity,0,-1,1.5,'17',null,true]){
  const clean=settings('invalid',{newWords:bad,reviewLimit:bad});
  assert.equal(Object.hasOwn(clean,'newWords'),false);assert.equal(Object.hasOwn(clean,'reviewLimit'),false);
  // Folding also validates raw records, independently of the HTTP sanitizer.
  const state=derive(c,[settings('chosen',{newWords:17,reviewLimit:37}),rawSettings('later',{newWords:bad,reviewLimit:bad},NOW-1000)],NOW);
  assert.equal(state.newWords,17);assert.equal(state.reviewLimit,37);
 }
 const state=derive(c,[settings('chosen',{newWords:200,reviewLimit:1000}),rawSettings('too-large',{newWords:201,reviewLimit:1001},NOW-1000)],NOW);
 assert.equal(state.newWords,200);assert.equal(state.reviewLimit,1000);
});

test('custom review caps retain the oldest due words, including both range endpoints',()=>{
 const events=ids.slice(0,50).map((id,i)=>miss(c,id,i));
 for(const limit of [1,7,37]){
  const state=derive(c,[settings('cap-'+limit,{reviewLimit:limit},NOW-2*DAY),...events],NOW);
  assert.deepEqual(state.dueWords,ids.slice(0,limit));assert.equal(state.deferredWords,50-limit);
 }
 const large=fixture(1002),all=Object.keys(large.words),largeEvents=all.map((id,i)=>miss(large,id,i));
 const state=derive(large,[rawSettings('max-cap',{reviewLimit:1000},NOW-2*DAY),...largeEvents],NOW);
 assert.equal(state.dueWords.length,1000);assert.equal(state.deferredWords,2);
 assert.equal(derive(c,[settings('v1-cap',{reviewLimit:1},NOW-2*DAY),...events],NOW,{algorithm:1}).dueWords.length,50);
});

test('daily plans use the exact custom pace and remain finite for invalid direct inputs',()=>{
 const state=derive(c,[settings('plan',{newWords:17,reviewLimit:37})],NOW),book=c.books[0];
 const p=dailyPlan(book,{...state,newToday:5},NOW);
 assert.equal(p.perDay,17);assert.equal(p.newWords,12);assert.equal(p.finishDate,addDays(p.today,Math.ceil((60-12)/17)));
 for(const count of [1,200])assert.equal(dailyPlan(book,{...state,newWords:count},NOW).perDay,count);
 for(const bad of [undefined,NaN,Infinity,0,-1,2.5,201,'17']){
  const plan=dailyPlan(book,{...state,newWords:bad},NOW);
  assert.equal(plan.perDay,DEFAULT_NEW_WORD_GOAL);assert.ok(Number.isFinite(plan.minutes));assert.match(plan.finishDate,/^\d{4}-\d{2}-\d{2}$/);
 }
});

test('custom settings agree in full, memory and stored incremental derivations',()=>{
 const first=[settings('first',{newWords:25,reviewLimit:37},NOW-2*DAY),...ids.slice(0,50).map((id,i)=>miss(c,id,i))];
 const base=deriveIncremental(c,first,NOW-10000);
 for(const snapshot of [base.snapshot,JSON.parse(JSON.stringify(packSnapshot(base.snapshot)))]){
  const resumed=deriveIncremental(c,first,NOW,snapshot);assert.equal(resumed.mode,'incremental');assert.equal(resumed.state.newWords,25);assert.equal(resumed.state.reviewLimit,37);
  for(const at of [NOW,NOW+DAY]){
   const all=[...first,settings('next',{newWords:13,reviewLimit:9},NOW-1000),rawSettings('bad-next',{newWords:200.5,reviewLimit:1001},NOW-500)];
   const r=deriveIncremental(c,all,at,snapshot);assert.equal(r.mode,'incremental');assert.deepEqual(plain(r.state),plain(derive(c,all,at)));
  }
 }
});

test('invalid cached daily counts force reconstruction even with a matching stored checksum',()=>{
 const events=[settings('cache',{newWords:17,reviewLimit:37})],base=deriveIncremental(c,events,NOW);
 for(const [field,bad]of [['newWords',NaN],['newWords',1.5],['newWords',201],['newWords','17'],['reviewLimit',0],['reviewLimit',1001],['reviewLimit',Infinity],['reviewLimit','37']]){
  const memory={...base.snapshot,fold:{...base.snapshot.fold,[field]:bad}};
  const stored=JSON.parse(JSON.stringify(packSnapshot(base.snapshot)));stored.fold[field]=bad;stored.check=hash(JSON.stringify(stored.fold));
  for(const snapshot of [memory,stored]){const r=deriveIncremental(c,events,NOW,snapshot);assert.equal(r.mode,'full',field+' '+String(bad));assert.equal(r.state.newWords,17);assert.equal(r.state.reviewLimit,37);}
 }
});

test('old preset-only caches rebuild while old minute-goal defaults still restore',()=>{
 const events=[rawSettings('old-custom',{newWords:25,reviewLimit:37})],base=deriveIncremental(c,events,NOW);
 const old={...base.snapshot,v:4,fold:{...base.snapshot.fold,newWords:0,reviewLimit:100}};
 const r=deriveIncremental(c,events,NOW,old);assert.equal(r.mode,'full');assert.equal(r.state.newWords,25);assert.equal(r.state.reviewLimit,37);
 assert.equal(derive(c,[],NOW).newWords,DEFAULT_NEW_WORD_GOAL);assert.equal(derive(c,[],NOW).reviewLimit,DEFAULT_REVIEW_LIMIT);
 for(const [goal,count]of [[5,10],[10,20],[15,30]]){
  const history=[settings('legacy-'+goal,{goal})],initial=deriveIncremental(c,history,NOW);
  assert.equal(initial.snapshot.fold.newWords,0);
  for(const snapshot of [initial.snapshot,JSON.parse(JSON.stringify(packSnapshot(initial.snapshot)))]){const restored=deriveIncremental(c,history,NOW,snapshot);assert.equal(restored.mode,'incremental');assert.equal(restored.state.newWords,count);}
 }
});
