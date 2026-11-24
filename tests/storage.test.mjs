import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {makeQueue} from '../shared/core.mjs';
import {draftRecordForRun} from '../shared/drafts.mjs';
import {loadDeviceState,saveDeviceState} from '../client/storage.mjs';
const c=catalog(),at=Date.now()-10000;
function storage(){const data=new Map();return {data,getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,value)};}
function run(){return {id:'r_storage',kind:'lesson',bookId:'cet4',lessonId:'cet4.campus.0',unitIndex:0,queue:makeQueue(c,{bookId:'cet4',lessonId:'cet4.campus.0'}),index:0,baseCount:10,practiceVersion:2,startedAt:at,input:'att',hinted:true};}
test('a legacy unfinished run migrates with its input and hint state',()=>{
 const s=storage();s.setItem('wordtrail:draft:alice',JSON.stringify({cet4:run()}));
 const loaded=loadDeviceState(s,'alice',c);assert.equal(loaded.drafts.cet4.input,'att');assert(loaded.drafts.cet4.hinted);assert.equal(loaded.draftRecords.length,1);
 assert(saveDeviceState(s,'alice',loaded,c));assert.equal(loadDeviceState(s,'alice',c).drafts.cet4.id,'r_storage');
});
test('completed lessons cannot resurrect from an older local draft',()=>{
 const s=storage(),r=run();
 s.setItem('wordtrail:events:alice',JSON.stringify({schema:1,events:[{id:r.id+':complete',type:'run_complete',runId:r.id,bookId:r.bookId,lessonId:r.lessonId,kind:'lesson',at:Date.now()}],ack:[]}));
 s.setItem('wordtrail:draft:alice',JSON.stringify({cet4:r}));const loaded=loadDeviceState(s,'alice',c);
 assert.equal(loaded.drafts.cet4,undefined);assert.equal(loaded.draftRecords[0].status,'completed');
});
test('damaged records do not erase valid learning and the raw record is retained',()=>{
 const s=storage(),good={id:'settings_storage',type:'settings',at,book:'cet6',goal:15,onboarded:true};
 s.setItem('wordtrail:events:alice',JSON.stringify({schema:1,events:[good,{id:'bad',type:'nonsense'}],ack:['settings_storage','bad']}));
 const loaded=loadDeviceState(s,'alice',c);assert.equal(loaded.events.length,1);assert.deepEqual(loaded.ack,['settings_storage']);assert(loaded.issues.length);assert(s.getItem('wordtrail:recovery:alice:events'));
});
test('corrupt JSON is retained and a failed recovery write protects the original',()=>{
 const s=storage();s.setItem('wordtrail:events:alice','broken');const write=s.setItem;s.setItem=(key,value)=>{if(key.startsWith('wordtrail:recovery:'))throw Error('full');write(key,value);};
 const loaded=loadDeviceState(s,'alice',c);assert.equal(saveDeviceState(s,'alice',loaded,c,loaded.protectedKeys),false);assert.equal(s.getItem('wordtrail:events:alice'),'broken');
});
test('account and guest snapshots stay in separate namespaces',()=>{
 const s=storage(),state={events:[],ack:[],draftRecords:[draftRecordForRun(run())]};
 assert(saveDeviceState(s,'alice',state,c));assert.equal(loadDeviceState(s,'bob',c).draftRecords.length,0);assert.equal(loadDeviceState(s,null,c).draftRecords.length,0);
});
test('reloading a migrated snapshot does not manufacture a newer local revision',()=>{
 const s=storage(),record=draftRecordForRun(run(),'active',at+1000);
 saveDeviceState(s,'alice',{events:[],ack:[],draftRecords:[record]},c);
 assert.equal(loadDeviceState(s,'alice',c).draftRecords[0].changedAt,record.changedAt);
});
