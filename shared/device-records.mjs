import {mergeEvents,sanitizeEvent} from './core.mjs';
import {preparePractice} from './practice.mjs';
import {sanitizeDraftRecord,draftRecordForRun,mergeDraftRecords} from './drafts.mjs';

// Claim one guest session for the first account that signs in. Account records
// are persisted before the guest copy is removed, so retries remain lossless.
export function adoptGuestRecords(storage,userId,catalog){
 if(!userId)return {adopted:false};
 const guest=JSON.parse(storage.getItem('wordtrail:events:guest')||'null');
 if(guest?.schema!==1||!Array.isArray(guest.events)||!guest.events.length)return {adopted:false};
 const scope=encodeURIComponent(userId),generation=guest.events[0].id;
 const claim=JSON.parse(storage.getItem('wordtrail:guest-claim')||'null');
 if(claim?.generation===generation&&claim.owner!==scope)return {adopted:false};
 const eventKey='wordtrail:events:'+scope,draftKey='wordtrail:draft:'+scope;
 const saved=JSON.parse(storage.getItem(eventKey)||'null');
 const events=mergeEvents(saved?.schema===1?saved.events:[],guest.events.map(e=>sanitizeEvent(e,catalog)));
 const ownDrafts=JSON.parse(storage.getItem(draftKey)||'{}');
 const guestDrafts=JSON.parse(storage.getItem('wordtrail:draft:guest')||'{}');
 const drafts={...guestDrafts,...ownDrafts};
 const recordKey='wordtrail:draft-records:'+scope;
 const ownRecords=JSON.parse(storage.getItem(recordKey)||'[]'),guestRecords=JSON.parse(storage.getItem('wordtrail:draft-records:guest')||'[]');
 const records=[];
 for(const value of [...(Array.isArray(ownRecords)?ownRecords:[]),...(Array.isArray(guestRecords)?guestRecords:[])])records.push(sanitizeDraftRecord(value,catalog));
 for(const source of [ownDrafts,guestDrafts])for(const run of Object.values(source||{})){
  if(!run?.queue||records.some(record=>record.runId===run.id))continue;
  try{records.push(sanitizeDraftRecord(draftRecordForRun(preparePractice(catalog,run,events)),catalog));}catch{}
 }
 storage.setItem('wordtrail:guest-claim',JSON.stringify({owner:scope,generation}));
 storage.setItem(eventKey,JSON.stringify({schema:1,version:catalog.version,events,ack:Array.isArray(saved?.ack)?saved.ack:[]}));
 storage.setItem(draftKey,JSON.stringify(drafts));
 storage.setItem(recordKey,JSON.stringify(mergeDraftRecords(records)));
 storage.removeItem('wordtrail:events:guest');
 storage.removeItem('wordtrail:draft:guest');
 storage.removeItem('wordtrail:draft-records:guest');
 // The guest derivation snapshot no longer matches any records.
 storage.removeItem('wordtrail:snapshot:guest');
 return {adopted:true};
}
