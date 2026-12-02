import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {makeQueue,lessonsFor,questionById} from '../shared/core.mjs';
import {sanitizeDraftRecord,draftRecordForRun,draftRecordKey,mergeDraftRecords,draftsFromRecords} from '../shared/drafts.mjs';
import {aliasDraftFixture} from './draft-alias-fixture.mjs';

const c=catalog(),NOW=Date.now(),START=NOW-120000,lessonId=lessonsFor(c.books[0])[0].id;
function run(overrides={}){
 const queue=makeQueue(c,{kind:'lesson',bookId:'cet4',lessonId,seed:'r_draft'});
 return {id:'r_draft',kind:'lesson',bookId:'cet4',lessonId,unitIndex:0,startedAt:START,queue,index:0,baseCount:queue.length,practiceVersion:2,preview:false,input:'',hinted:false,played:false,...overrides};
}
const active=(overrides={},changedAt=START+1000)=>sanitizeDraftRecord(draftRecordForRun(run(overrides),'active',changedAt),c,NOW);

test('snapshots rebuild catalog questions and keep spelling input and correction order',()=>{
 const original=run({index:3,input:'att',hinted:true});original.queue.push({...original.queue[0],answer:'forged',word:'forged',options:['forged']});
 const raw=draftRecordForRun(original,'active',START+1000),clean=sanitizeDraftRecord(raw,c,NOW);
 assert.equal(clean.run.index,3);assert.equal(clean.run.input,'att');assert.equal(clean.run.hinted,true);
 assert.equal(clean.run.queue.length,11);assert.equal(clean.run.queue[10].id,clean.run.queue[0].id);
 assert.equal(clean.run.queue[10].answer,c.words[clean.run.queue[10].wordId].word);
 assert(!clean.run.queue[10].options.includes('forged'));assert.equal(raw.run.queue[10].answer,'forged');
});
test('wire snapshots can use question IDs and all supported run kinds retain their metadata',()=>{
 for(const kind of ['lesson','placement','challenge','review']){
  const unitIndex=kind==='challenge'?1:0,queue=makeQueue(c,{kind,bookId:'cet4',lessonId,unitIndex,wordIds:['sustain','allocate'],seed:'r_'+kind});
  const record=draftRecordForRun(run({id:'r_'+kind,kind,unitIndex,queue,baseCount:queue.length}),'active',START+1000);
  record.run.queue=record.run.queue.map(q=>q.id);const clean=sanitizeDraftRecord(record,c,NOW);
  assert.equal(clean.run.kind,kind);assert.equal(clean.run.queue.length,queue.length);assert(clean.run.queue.every(q=>q.answer&&q.options.length===4));
  assert.equal(clean.run.lessonId,kind==='lesson'?lessonId:null);
 }
});
test('reviews accept up to all four abilities for five words and do not assume ten questions',()=>{
 const words=['sustain','allocate','retain','assess','derive'],queue=words.flatMap(word=>['meaning','context','spelling','listening'].map(skill=>questionById(c,word+'|'+skill+'|1')));
 const record=active({kind:'review',queue,index:12,baseCount:20});assert.equal(record.run.queue.length,20);assert.equal(record.run.baseCount,20);
});
test('snapshots reject inconsistent identity, bounds, foreign questions and malformed state',()=>{
 const raw=draftRecordForRun(run(),'active',START+1000);
 for(const invalid of [
  {...raw,bookId:'missing'}, {...raw,runId:'wrong/id'}, {...raw,changedAt:START-1},
  {...raw,run:{...raw.run,id:'other'}}, {...raw,run:{...raw.run,unitIndex:1}},
  {...raw,run:{...raw.run,index:raw.run.queue.length}}, {...raw,run:{...raw.run,baseCount:0}},
  {...raw,run:{...raw.run,input:'a'.repeat(151)}}, {...raw,run:{...raw.run,hinted:'false'}},
  {...raw,run:{...raw.run,queue:['sustain|meaning|0'],baseCount:1}},
  {...raw,run:{...raw.run,queue:[...raw.run.queue,'attend|spelling|1']}},
  {...raw,run:{...raw.run,queue:['attend|meaning|0|extra'],baseCount:1}}
 ])assert.throws(()=>sanitizeDraftRecord(invalid,c,NOW));
});
test('larger progress wins over a newer but older-position snapshot',()=>{
 const further=active({index:6},START+2000),laterButBehind=active({index:2},START+9000);
 assert.equal(mergeDraftRecords([laterButBehind],[further])[0].run.index,6);
 assert.equal(mergeDraftRecords([further],[laterButBehind])[0].run.index,6);
});
test('closed runs never revive, while a newly started run can supersede the old run',()=>{
 const older=active({index:6},START+8000),stopped=sanitizeDraftRecord(draftRecordForRun(run(),'stopped',START+1000),c,NOW),completed=sanitizeDraftRecord(draftRecordForRun(run(),'completed',START+1000),c,NOW);
 assert.equal(mergeDraftRecords([older,stopped])[0].status,'stopped');assert.equal(mergeDraftRecords([stopped,older,completed])[0].status,'completed');
 const newer=active({id:'r_new',startedAt:START+30000},START+31000);
 assert.equal(mergeDraftRecords([completed],[newer],[older])[0].runId,'r_new');
});
test('equal-time conflicts and run-ID prefixes merge deterministically in ASCII key order',()=>{
 const a=active({input:'alpha'}),b=active({input:'beta'});
 assert.deepEqual(mergeDraftRecords([a,b]),mergeDraftRecords([b,a]));
 const prefix=active({id:'run'}),longer=active({id:'run0'});assert(draftRecordKey(longer)>draftRecordKey(prefix));
 const unicode=active({input:'😅\ue000'});assert.match(draftRecordKey(unicode),/^[\x00-\x7f]+$/);
});
test('draft extraction filters closed and completed-event runs without mutating snapshots',()=>{
 const record=active({index:2,input:'par'});const extracted=draftsFromRecords([record],[]);
 assert.equal(extracted.cet4.input,'par');extracted.cet4.index=4;extracted.cet4.queue[0].options[0]='changed';
 assert.equal(record.run.index,2);assert.notEqual(record.run.queue[0].options[0],'changed');
 assert.deepEqual(draftsFromRecords([record],[{type:'run_complete',runId:record.runId}]),{});
 assert.deepEqual(draftsFromRecords([draftRecordForRun(run(),'stopped',START+1000)],[]),{});
});

test('near-miss snapshots keep the first spelling through sanitization, merging and extraction',()=>{
 const queue=run().queue,index=queue.findIndex(q=>q.skill==='spelling');
 const plain=active({queue,index,input:'coursz'}),near=active({queue,index,input:'course',nearMiss:'coursz'});
 assert.equal(near.run.nearMiss,'coursz');assert.notEqual(draftRecordKey(plain),draftRecordKey(near));
 assert.deepEqual(mergeDraftRecords([plain,near]),mergeDraftRecords([near,plain]));
 const extracted=draftsFromRecords([near]);assert.equal(extracted.cet4.nearMiss,'coursz');
 for(const value of [123,'x'.repeat(151)])assert.throws(()=>active({queue,index,nearMiss:value}));
 assert.throws(()=>active({queue,index:0,nearMiss:'coursz'}));
});

test('aliases normalize while preserving original positions, merged senses and correction provenance',()=>{
 const {content,run:old,at}=aliasDraftFixture(),raw=draftRecordForRun(old,'active',at+1000);
 const clean=sanitizeDraftRecord(raw,content);
 assert.deepEqual(clean.run.queue.map(q=>q.id),['course|spelling|0','attend|meaning|0','course|spelling|0','course|spelling|0','course|spelling|0']);
 assert.deepEqual(clean.run.sourceQueue,old.queue);assert.equal(clean.run.index,3);assert.equal(clean.run.baseCount,3);
 assert.deepEqual(sanitizeDraftRecord(clean,content),clean);
 const extracted=draftsFromRecords([clean]).cet4;extracted.sourceQueue[0]='changed';assert.equal(clean.run.sourceQueue[0],old.queue[0]);
 assert.equal(Object.hasOwn(active().run,'sourceQueue'),false);
});

test('aliases retain strict qid syntax, source correspondence, original uniqueness and word boundaries',()=>{
 const {content,run:old,at}=aliasDraftFixture(),raw=draftRecordForRun(old,'active',at+1000);
 for(const qid of ['oldcourse|spelling|2|extra','oldcourse|spelling|02','oldcourse|spelling|-1','oldcourse|spelling|1000','fakecourse|spelling|0','course|spelling|2','oldforeign|spelling|0']){
  assert.throws(()=>sanitizeDraftRecord({...raw,run:{...raw.run,queue:[qid],index:0,baseCount:1}},content),qid);
 }
 assert.throws(()=>sanitizeDraftRecord({...raw,run:{...raw.run,queue:['oldcourse|spelling|2','oldcourse|spelling|2'],index:0,baseCount:2}},content));
 assert.throws(()=>sanitizeDraftRecord({...raw,run:{...raw.run,queue:['oldcourse|spelling|2','attend|meaning|0'],index:0,baseCount:1}},content));
 const clean=sanitizeDraftRecord(raw,content);
 for(const sourceQueue of [[],['oldcourse|spelling|2'],[...old.queue.slice(0,-1),'oldcourse|spelling|0|extra'],['attend|meaning|0',...old.queue.slice(1)]])assert.throws(()=>sanitizeDraftRecord({...clean,run:{...clean.run,sourceQueue}},content));
 const challenge={...raw,run:{...raw.run,kind:'challenge',unitIndex:1,lessonId:null}};
 assert.doesNotThrow(()=>sanitizeDraftRecord(challenge,content));
 assert.throws(()=>sanitizeDraftRecord({...challenge,run:{...challenge.run,queue:['oldforeign|spelling|0'],index:0,baseCount:1}},content));
});
