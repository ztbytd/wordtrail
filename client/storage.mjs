import {mergeEvents,sanitizeEvent} from '../shared/core.mjs';
import {preparePractice} from '../shared/practice.mjs';
import {sanitizeDraftRecord,draftRecordForRun,mergeDraftRecords,draftsFromRecords} from '../shared/drafts.mjs';

export const storageScope=userId=>userId?encodeURIComponent(userId):'guest';
export function loadDeviceState(storage,userId,catalog){
 const scope=storageScope(userId),issues=[],protectedKeys=[];
 function recover(key,raw){
  issues.push(key);
  if(raw===null)return;
  try{storage.setItem('wordtrail:recovery:'+scope+':'+key.split(':')[1],raw);}catch{protectedKeys.push(key);}
 }
 function read(key,fallback){const raw=storage.getItem(key);if(!raw)return fallback;try{return JSON.parse(raw);}catch{recover(key,raw);return fallback;}}
 const eventKey='wordtrail:events:'+scope,recordKey='wordtrail:draft-records:'+scope,draftKey='wordtrail:draft:'+scope;
 const saved=read(eventKey,null),events=[];
 if(saved?.schema===1&&Array.isArray(saved.events)){
  let invalid=false;for(const event of saved.events)try{events.push(sanitizeEvent(event,catalog));}catch{invalid=true;}
  if(invalid)recover(eventKey,JSON.stringify(saved));
 }else if(saved)recover(eventKey,JSON.stringify(saved));
 const rows=mergeEvents(events),ids=new Set(rows.map(event=>event.id)),ack=Array.isArray(saved?.ack)?saved.ack.filter(id=>ids.has(id)):[];
 const storedRecords=read(recordKey,[]),records=[];let invalidRecord=false;
 if(Array.isArray(storedRecords))for(const record of storedRecords)try{records.push(sanitizeDraftRecord(record,catalog));}catch{invalidRecord=true;}
 else invalidRecord=true;
 if(invalidRecord)recover(recordKey,JSON.stringify(storedRecords));
 const legacy=read(draftKey,{}),drafts=legacy?.queue?{[legacy.bookId]:legacy}:legacy;
 if(drafts&&typeof drafts==='object')for(const [bookId,raw] of Object.entries(drafts)){
  if(records.some(record=>record.bookId===bookId))continue;
  try{
   if(!catalog.books.some(book=>book.id===bookId)||!raw||!Array.isArray(raw.queue))throw new Error('draft');
   const run=preparePractice(catalog,raw,rows);
   records.push(sanitizeDraftRecord(draftRecordForRun(run),catalog));
  }catch{recover(draftKey,JSON.stringify(legacy));}
 }
 let combined=mergeDraftRecords(records);
 combined=combined.map(record=>{
  const complete=rows.find(event=>event.type==='run_complete'&&event.runId===record.runId);
  return complete&&record.status==='active'?draftRecordForRun(record.run,'completed',Math.max(complete.at,record.changedAt)):record;
 });
 return {events:rows,ack,draftRecords:combined,drafts:draftsFromRecords(combined,rows),issues,protectedKeys};
}

export function saveDeviceState(storage,userId,{events,ack,draftRecords},catalog,protectedKeys=[]){
 const scope=storageScope(userId),protectedSet=new Set(protectedKeys);
 const entries=[
  ['wordtrail:events:'+scope,{schema:1,version:catalog.version,events,ack}],
  ['wordtrail:draft-records:'+scope,draftRecords],
  ['wordtrail:draft:'+scope,draftsFromRecords(draftRecords,events)]
 ];
 let complete=true;
 for(const [key,value] of entries){if(protectedSet.has(key)){complete=false;continue;}try{storage.setItem(key,JSON.stringify(value));}catch{complete=false;}}
 return complete;
}
