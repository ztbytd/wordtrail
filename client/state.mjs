// Reactive app state and the values derived from it. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {deriveIncremental,lessonsFor,nextLesson} from '../shared/core.mjs';
export function createState(ctx){
const {C,computed,reactive}=ctx;
// T12: each derivation continues from the previous snapshot and applies only the
// newer events; it recomputes from the start whenever the snapshot cannot be
// continued exactly. Kept outside the reactive state on purpose.
let snapshot=null;
const snapshots={get:()=>snapshot,set:value=>{snapshot=value||null;}};
const s=reactive({ready:false,view:'home',events:[],ack:[],identity:null,syncing:false,syncError:'',syncedAt:0,localError:'',bookChoice:C.books[0].id,goalChoice:20,query:'',libraryFrom:'home',libraryChoice:C.books[0].id,expanded:0,drafts:{},run:null,answer:'',checked:false,hinted:false,played:false,playing:false,audioError:'',feedbackMessage:'',feedbackText:'',popup:'',wordId:null,summary:null,reviewScope:'all',notice:'',questionStart:0,storageKey:'',draftKey:'',now:Date.now()});
const state=computed(()=>{const result=deriveIncremental(C,s.events,s.now,snapshot);snapshot=result.snapshot;return result.state;});
const book=computed(()=>C.books.find(b=>b.id===((s.view==='exercise'||s.view==='intro')&&s.run?s.run.bookId:state.value.book))||C.books[0]);
const lessons=computed(()=>lessonsFor(book.value));
const activeLesson=computed(()=>nextLesson(C,state.value,book.value.id));
const currentQ=computed(()=>s.run?s.run.queue[s.run.index]:null);
const progressCount=computed(()=>lessons.value.filter(l=>state.value.completed[l.id]).length);
Object.assign(s,{draftRecords:[],draftAck:{},protectedKeys:[],localReadIssue:false,storageUnavailable:false,reviewQuery:'',reviewFilter:'all',nearMiss:'',courseQuery:'',courseOpen:{},authMode:'login',authEmail:'',authPassword:'',authConfirm:'',authBusy:false,authError:'',accountError:''});
return {s,state,book,lessons,activeLesson,currentQ,progressCount,snapshots};
}
