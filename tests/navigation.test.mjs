import test from 'node:test';
import assert from 'node:assert/strict';
import {createNavigation} from '../client/navigation.mjs';

function setup({initialState=null,initialView='home',initialPopup='',initialContext=null}={}){
 const entries=[structuredClone(initialState)],listeners=new Set(),calls=[],applications=[],pending=[];
 let index=0,current={view:initialView,popup:initialPopup,context:initialContext},backCalls=0;
 const fire=state=>{for(const listener of [...listeners])listener({state});};
 const history={
  get state(){return entries[index];},
  replaceState(...args){calls.push({method:'replace',args});entries[index]=structuredClone(args[0]);},
  pushState(...args){calls.push({method:'push',args});entries.splice(index+1);entries.push(structuredClone(args[0]));index++;},
  back(){backCalls++;if(index>0)pending.push(()=>{index--;fire(entries[index]);});},
  forward(){if(index+1<entries.length)pending.push(()=>{index++;fire(entries[index]);});}
 };
 const host={history,addEventListener:(type,listener)=>{if(type==='popstate')listeners.add(listener);},removeEventListener:(type,listener)=>{if(type==='popstate')listeners.delete(listener);}};
 const controller=createNavigation({host,read:()=>current,apply:(state,options)=>{current={view:state.view,popup:state.popup,context:state.context};applications.push({state,options});}});
 return {controller,host,history,calls,applications,listeners,entries,get current(){return current;},get backCalls(){return backCalls;},setCurrent:state=>{current=state;},fire,flush(){while(pending.length)pending.shift()();}};
}

test('init replaces the initial entry, clears a stale popup and leaves the URL argument untouched',()=>{
 const x=setup({initialState:{foreign:true},initialView:'home',initialPopup:'word',initialContext:{bookId:'cet4'}});
 x.controller.init('onboarding');
 assert.equal(x.entries.length,1);assert.deepEqual(x.history.state,{wordtrail:true,view:'onboarding',popup:'',context:{bookId:'cet4'}});
 assert.equal(x.calls[0].method,'replace');assert.equal(x.calls[0].args.length,2);assert.equal(x.calls[0].args[1],'');
 assert.deepEqual(x.applications.at(-1).options,{fromHistory:false});assert.equal(x.listeners.size,1);
});
test('different views push history and Back restores the prior application view',()=>{
 const x=setup();x.controller.init('home');x.controller.go('courses',{context:{bookId:'cet4'}});x.controller.go('library',{context:null});
 assert.equal(x.entries.length,3);assert.equal(x.current.view,'library');
 x.history.back();assert.equal(x.current.view,'library');x.flush();
 assert.deepEqual(x.current,{view:'courses',popup:'',context:{bookId:'cet4'}});assert.deepEqual(x.applications.at(-1).options,{fromHistory:true});
 assert(x.calls.every(call=>call.args.length===2));
});
test('same-view navigation replaces instead of adding duplicate Back stops',()=>{
 const x=setup();x.controller.init('home');x.controller.go('home');x.controller.go('profile');x.controller.go('profile');
 assert.equal(x.entries.length,2);assert.deepEqual(x.calls.map(call=>call.method),['replace','replace','push','replace']);
});
test('explicit replace navigates without creating an additional entry',()=>{
 const x=setup();x.controller.init('onboarding');x.controller.go('home',{replace:true});
 assert.equal(x.entries.length,1);assert.equal(x.history.state.view,'home');
});
test('opening a popup pushes once, replacing its contents does not stack modal entries',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word',{wordId:'attend'});x.controller.openPopup('about');
 assert.equal(x.entries.length,3);assert.equal(x.history.state.popup,'about');assert.deepEqual(x.history.state.context,{wordId:'attend'});
 assert.deepEqual(x.calls.map(call=>call.method),['replace','push','push','replace']);
});
test('closing an app popup waits for popstate before applying the closed view',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word',{wordId:'attend'});
 const before=x.applications.length;x.controller.closePopup();
 assert.equal(x.backCalls,1);assert.equal(x.current.popup,'word');assert.equal(x.applications.length,before);
 x.flush();assert.deepEqual(x.current,{view:'review',popup:'',context:null});assert.equal(x.applications.at(-1).options.fromHistory,true);
});
test('repeated close taps before popstate request only one Back operation',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word');
 x.controller.closePopup();x.controller.closePopup();assert.equal(x.backCalls,1);
 x.flush();assert.equal(x.current.view,'review');assert.equal(x.current.popup,'');
 x.controller.openPopup('about');x.controller.closePopup();assert.equal(x.backCalls,2);x.flush();assert.equal(x.current.view,'review');
});
test('navigating from a popup replaces its entry so Back cannot revive that modal',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word');x.controller.go('courses');
 assert.equal(x.entries.length,3);assert.equal(x.history.state.popup,'');assert.equal(x.current.view,'courses');
 x.history.back();x.flush();assert.equal(x.current.view,'review');assert.equal(x.current.popup,'');
});
test('a same-view go from a popup replaces and closes that popup',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word');x.controller.go('review');
 assert.equal(x.calls.at(-1).method,'replace');assert.equal(x.current.popup,'');assert.equal(x.entries.length,3);
});
test('context is copied and can be explicitly cleared with null',()=>{
 const x=setup(),context={runId:'r_one',index:3};x.controller.init('home');x.controller.go('exercise',{context});context.index=9;
 assert.equal(x.history.state.context.index,3);assert.equal(x.current.context.index,3);
 x.controller.openPopup('hint');assert.deepEqual(x.current.context,{runId:'r_one',index:3});
 x.controller.go('home',{context:null});assert.equal(x.current.context,null);
});
test('a popup without a matching app history entry closes locally without leaving the page',()=>{
 const x=setup({initialState:{external:true},initialView:'review',initialPopup:'word',initialContext:{wordId:'attend'}});
 x.controller.closePopup();assert.equal(x.backCalls,0);assert.equal(x.current.popup,'');assert.deepEqual(x.history.state,{external:true});
});
test('foreign history entries are not applied or intercepted',()=>{
 const x=setup();x.controller.init('home');const before=x.applications.length;
 let prevented=false;x.fire({external:true});
 const handler=[...x.listeners][0];handler({state:null,preventDefault:()=>prevented=true});
 assert.equal(x.applications.length,before);assert.equal(prevented,false);assert.equal(x.current.view,'home');
});
test('browser Forward can restore an application popup through popstate',()=>{
 const x=setup();x.controller.init('home');x.controller.go('review');x.controller.openPopup('word',{wordId:'course'});
 x.history.back();x.flush();assert.equal(x.current.popup,'');x.history.forward();x.flush();
 assert.equal(x.current.view,'review');assert.equal(x.current.popup,'word');assert.deepEqual(x.current.context,{wordId:'course'});
});
test('repeated init registers only one listener',()=>{
 const x=setup();x.controller.init('home');x.controller.init('profile');assert.equal(x.listeners.size,1);assert.equal(x.entries.length,1);
});
test('destroy removes the listener and makes future calls and queued handlers inert',()=>{
 const x=setup();x.controller.init('home');const listener=[...x.listeners][0];x.controller.destroy();const before=x.applications.length,calls=x.calls.length;
 listener({state:{wordtrail:true,view:'courses',popup:'',context:null}});x.controller.go('profile');x.controller.openPopup('about');x.controller.closePopup();x.controller.init('home');
 assert.equal(x.listeners.size,0);assert.equal(x.applications.length,before);assert.equal(x.calls.length,calls);assert.equal(x.backCalls,0);
});
test('history API failures still allow local navigation and popup closing',()=>{
 const x=setup();x.history.replaceState=()=>{throw Error('webview history disabled');};x.history.pushState=x.history.replaceState;
 x.controller.init('home');x.controller.go('profile');assert.equal(x.current.view,'profile');x.controller.openPopup('about');
 x.history.back=()=>{throw Error('back disabled');};x.controller.closePopup();assert.equal(x.current.popup,'');
});
