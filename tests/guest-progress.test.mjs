import test from 'node:test';
import assert from 'node:assert/strict';
import {createGuestProgress} from '../client/guest-progress.mjs';

const KEY='wordtrail:guest-progress-reminder:v1';
const lesson={kind:'lesson',id:'first-lesson'};
function fixture({saved=new Map(),identity=null,localAuth=true,storageMode='',unavailable=false}={}){
 const s={identity,storageUnavailable:unavailable,localSaveUnavailable:false,localError:'',events:[{id:'guest-answer',type:'attempt',correct:true}],run:lesson};
 const h=(type,props,children)=>{
  if(children===undefined&&(props==null||typeof props!=='object'||Array.isArray(props))){children=props;props={};}
  return {type,props:props||{},children};
 };
 const writes=[],opened=[];
 const storage={getItem:key=>{if(storageMode==='read-throws')throw new Error('unavailable');return saved.get(key)??null;},setItem:(key,value)=>{if(storageMode==='write-throws')throw new Error('full');writes.push(key);saved.set(key,value);}};
 const getStorage=()=>{if(storageMode==='getter-throws')throw new Error('denied');return storageMode==='none'?null:storage;};
 const helper=createGuestProgress({s,localAuth,getStorage,h,icon:name=>h('Icon',{name}),button:(label,onClick,props)=>h('Button',{...props,onClick},label),openAuth:()=>opened.push('auth')});
 return {...helper,s,saved,writes,opened};
}
function nodes(value){
 if(Array.isArray(value))return value.flatMap(nodes);
 if(!value||typeof value!=='object')return [];
 return [value,...nodes(value.children)];
}
function click(value,label){const action=nodes(value).find(n=>n.type==='Button'&&n.children===label);assert(action);action.props.onClick();}
function copy(value){return nodes(value).filter(n=>n.type==='h2'||n.type==='p').map(n=>n.children).join(' ');}

test('the first completed guest lesson shows one inline reminder and later lessons do not repeat it',()=>{
 const x=fixture();assert.equal(x.s.guestProgressReminder,false);assert.equal(x.guestProgressNotice('summary'),null);
 x.prepareGuestProgressReminder(lesson);assert.equal(x.s.guestProgressReminder,true);assert(x.guestProgressNotice('summary'));
 assert.equal(x.saved.get(KEY),'1');assert.deepEqual(x.writes,[KEY]);
 x.prepareGuestProgressReminder({...lesson,id:'second'});assert.equal(x.s.guestProgressReminder,false);assert.equal(x.guestProgressNotice('summary'),null);
});

test('the persisted marker suppresses the next lesson reminder after refreshing the application',()=>{
 const saved=new Map(),first=fixture({saved});first.prepareGuestProgressReminder(lesson);
 const refreshed=fixture({saved});refreshed.prepareGuestProgressReminder({...lesson,id:'after-refresh'});
 assert.equal(refreshed.s.guestProgressReminder,false);assert.equal(refreshed.guestProgressNotice('summary'),null);assert.deepEqual(refreshed.writes,[]);
 assert(refreshed.guestProgressNotice('onboarding'));
});

test('review, placement, challenge, signed-in accounts and the old Sites mode cannot consume the guest reminder',()=>{
 for(const kind of ['review','placement','challenge',undefined]){
  const x=fixture();x.prepareGuestProgressReminder({kind});assert.equal(x.s.guestProgressReminder,false);assert.equal(x.saved.has(KEY),false);
 }
 for(const config of [{identity:{signedIn:true,userId:'account'}},{localAuth:false}]){
  const x=fixture(config);x.prepareGuestProgressReminder(lesson);assert.equal(x.s.guestProgressReminder,false);assert.equal(x.saved.has(KEY),false);
  assert.equal(x.guestProgressNotice('onboarding'),null);assert.equal(x.guestProgressNotice('summary'),null);
 }
 const x=fixture({identity:{signedIn:true,userId:'account'}});x.prepareGuestProgressReminder(lesson);
 x.s.identity={signedIn:false};x.prepareGuestProgressReminder(lesson);assert(x.guestProgressNotice('summary'));
});

test('dismissal and cancelling a login keep all learning records intact and cannot repeat the summary reminder',()=>{
 for(const label of ['暂时不用','登录保存进度']){
  const saved=new Map([['wordtrail:events:guest','existing-learning-records']]),x=fixture({saved});
  const before=structuredClone(x.s.events);x.prepareGuestProgressReminder(lesson);click(x.guestProgressNotice('summary'),label);
  assert.equal(x.s.guestProgressReminder,false);assert.deepEqual(x.s.events,before);assert.equal(x.s.run,lesson);
  assert.equal(saved.get('wordtrail:events:guest'),'existing-learning-records');assert.deepEqual(x.opened,label==='登录保存进度'?['auth']:[]);
  // Cancelling auth leaves the identity as a guest, but later completion stays quiet.
  x.prepareGuestProgressReminder({...lesson,id:'after-cancel'});assert.equal(x.guestProgressNotice('summary'),null);
 }
});

test('onboarding remains optional and opening its login does not consume the future first-lesson reminder',()=>{
 const x=fixture(),notice=x.guestProgressNotice('onboarding');assert(notice);assert.equal(x.saved.has(KEY),false);
 assert.equal(nodes(notice).filter(n=>n.type==='Button').length,1);click(notice,'登录保存进度');
 assert.deepEqual(x.opened,['auth']);assert.equal(x.saved.has(KEY),false);assert.equal(x.s.events.length,1);
 x.prepareGuestProgressReminder(lesson);assert(x.guestProgressNotice('summary'));
 x.s.identity={signedIn:true,userId:'account'};assert.equal(x.guestProgressNotice('summary'),null);assert.equal(x.guestProgressNotice('onboarding'),null);
});

test('unavailable or full storage cannot cause repeated reminders during one launch',()=>{
 for(const storageMode of ['none','getter-throws','read-throws','write-throws']){
  const x=fixture({storageMode});assert.doesNotThrow(()=>x.prepareGuestProgressReminder(lesson));assert(x.guestProgressNotice('summary'));
  x.dismissGuestProgressReminder();assert.doesNotThrow(()=>x.prepareGuestProgressReminder({...lesson,id:'second'}));
  assert.equal(x.s.guestProgressReminder,false);
 }
});

test('a local persistence failure never presents guest records as safely saved on the device',()=>{
 for(const fault of [{storageUnavailable:true},{localSaveUnavailable:true,localError:'write failed'}]){
  const x=fixture();Object.assign(x.s,fault);x.prepareGuestProgressReminder(lesson);
  for(const mode of ['onboarding','summary']){
   const text=copy(x.guestProgressNotice(mode));assert.match(text,/无法长期保存/);assert.doesNotMatch(text,/只保存在这台设备/);
  }
 }
 const readable=fixture();readable.s.localError='部分旧记录无法读取，原始记录已保留。';readable.prepareGuestProgressReminder(lesson);
 assert.doesNotMatch(copy(readable.guestProgressNotice('summary')),/无法长期保存/);
 assert.match(copy(readable.guestProgressNotice('summary')),/只保存在这台设备/);
});
