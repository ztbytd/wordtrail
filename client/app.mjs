import {learningActivity,formatMinutes} from '../shared/activity.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {preparePractice,nextPracticeStep,practiceProgress} from '../shared/practice.mjs';
import {adoptGuestRecords} from '../shared/device-records.mjs';
import {sanitizeDraftRecord,draftRecordForRun,draftRecordKey,mergeDraftRecords,draftsFromRecords} from '../shared/drafts.mjs';
import {requestJSON,readLastSession,rememberSession,normalizeBasePath} from './network.mjs';
import {loadDeviceState,saveDeviceState,storageScope} from './storage.mjs';
import {createSpeechController} from './audio.mjs';
import {createNavigation} from './navigation.mjs';
import {SKILLS,SKILL_LABELS,lessonsFor,makeQueue,questionById,grade,derive,nextLesson,mergeEvents,sanitizeEvent,runSummary,dayKey} from '../shared/core.mjs';
const C=window.WORDTRAIL_CONTENT;
const config=window.WORDTRAIL_CONFIG||{},basePath=normalizeBasePath(config.basePath),localAuth=config.authMode==='local';
const apiRequest=(url,options={})=>requestJSON(fetch,url,{...options,basePath});
const {createApp,h,reactive,computed,onMounted,Button,Popup,Search,Progress,Tabbar,TabbarItem,ConfigProvider,Icon,Field}=window.WTUi;
const uid=()=>crypto.randomUUID();
const s=reactive({ready:false,view:'home',events:[],ack:[],identity:null,syncing:false,syncError:'',syncedAt:0,localError:'',bookChoice:C.books[0].id,goalChoice:10,query:'',libraryFrom:'home',libraryChoice:C.books[0].id,expanded:0,drafts:{},run:null,answer:'',checked:false,hinted:false,played:false,playing:false,audioError:'',feedbackMessage:'',feedbackText:'',popup:'',wordId:null,summary:null,reviewScope:'all',notice:'',questionStart:0,storageKey:'',draftKey:'',now:Date.now()});
const state=computed(()=>derive(C,s.events,s.now));
const book=computed(()=>C.books.find(b=>b.id===((s.view==='exercise'||s.view==='intro')&&s.run?s.run.bookId:state.value.book))||C.books[0]);
const lessons=computed(()=>lessonsFor(book.value));
const activeLesson=computed(()=>nextLesson(C,state.value,book.value.id));
const currentQ=computed(()=>s.run?s.run.queue[s.run.index]:null);
const progressCount=computed(()=>lessons.value.filter(l=>state.value.completed[l.id]).length);
Object.assign(s,{draftRecords:[],draftAck:{},protectedKeys:[],localReadIssue:false,storageUnavailable:false,reviewQuery:'',reviewFilter:'all',authMode:'login',authEmail:'',authPassword:'',authConfirm:'',authBusy:false,authError:'',accountError:''});
let syncPromise=null,sessionPromise=null,syncTimer=null,storage=null,lastPopup='',popupReturnFocus=null;
const names={book:'description',home:'apps-o',review:'replay',user:'user-o',check:'success',back:'arrow-left',next:'arrow',close:'cross',audio:'volume-o',flag:'flag-o',calendar:'calendar-o',search:'search',hint:'bulb-o',cloud:'cloud-o',lock:'lock',course:'notes-o',edit:'edit',clock:'clock-o',fire:'fire-o',help:'question-o',report:'comment-o',download:'down',settings:'setting-o'};
const icon=(name,size=18)=>h(Icon,{name:names[name]||name,size,class:'app-icon','aria-hidden':'true'});
function button(label,onClick,opts={}){return h(Button,{class:'app-button cursor-interaction',onClick,...opts},()=>label);}
const primary=(label,onClick,disabled=false)=>button(label,onClick,{type:'primary',block:true,disabled,class:'w2-primary app-button'});
const textButton=(label,onClick)=>button(label,onClick,{class:'w2-text-button app-button'});
const bar=(value)=>h(Progress,{percentage:Math.max(0,Math.min(100,value)),showPivot:false,strokeWidth:4,color:'var(--w2-blue)',trackColor:'var(--w2-track)'});
// Theme: 'light' / 'dark' pin color-scheme on <html>; 'system' restores the
// stylesheet default (light dark). The choice is mirrored to localStorage so
// the inline script in index.html can apply it before first paint.
function applyTheme(theme){
 const value=theme==='light'||theme==='dark'?theme:'';const root=document.documentElement;
 if(root.style.colorScheme===value)return;root.style.colorScheme=value;
 try{localStorage.setItem('wordtrail-theme',value||'system');}catch{}
}
function flash(text){s.notice=text;setTimeout(()=>{if(s.notice===text)s.notice='';},4500);}
const speech=createSpeechController({synth:window.speechSynthesis,Utterance:window.SpeechSynthesisUtterance,
 onState:patch=>Object.assign(s,patch),onPlayed:context=>{
  if(s.view==='exercise'&&s.run?.id===context?.runId&&s.run.index===context.index){s.played=true;s.run.played=true;persistLocal();}
 }});
function routeContext(){return {wordId:s.wordId,runId:s.run?.id||(s.view==='summary'?s.summary?.run.id:null)||null,index:s.run?.index??null};}
function focusQuestion(){const runId=s.run?.id,index=s.run?.index;requestAnimationFrame(()=>{if(s.view==='exercise'&&!s.popup&&s.run?.id===runId&&s.run?.index===index)document.querySelector('.practice-prompt-zone')?.focus({preventScroll:true});});}
const navigation=createNavigation({host:window,read:()=>({view:s.view,popup:s.popup,context:routeContext()}),apply:target=>{
 const allowed=['onboarding','home','library','courses','intro','exercise','summary','review','profile'];
 let view=allowed.includes(target.view)?target.view:'home',popup=target.popup;
 if(['exercise','intro'].includes(view)&&(!s.run||target.context?.runId!==s.run.id))view='home';
 if(view==='intro'&&s.run&&!s.run.preview)view='exercise';
 if(view==='summary'&&(!s.summary||target.context?.runId!==s.summary.run.id))view='home';
 if(['hint','exit','explanation','feedback'].includes(popup)&&(view!=='exercise'||target.context?.runId!==s.run?.id||target.context?.index!==s.run?.index))popup='';
 if(popup==='word'){if(C.words[target.context?.wordId])s.wordId=target.context.wordId;else popup='';}
 if(popup==='auth'&&(!localAuth||s.identity?.signedIn))popup='';
 if(!s.popup&&popup)popupReturnFocus={element:document.activeElement,view:s.view,runId:s.run?.id,index:s.run?.index};
 speech.stop();s.view=view;s.popup=popup||'';s.notice='';window.scrollTo({top:0,behavior:'instant'});
 if(view==='exercise'&&!popup)focusQuestion();
 }});
function go(view,options={}){if(['exercise','intro'].includes(s.view)&&s.run)persistLocal();navigation.go(view,{context:view==='summary'?{...routeContext(),runId:s.summary?.run.id}:routeContext(),...options});}
function openPopup(kind){navigation.openPopup(kind,routeContext());}
function closePopup(){navigation.closePopup();}
function scheduleSync(){clearTimeout(syncTimer);syncTimer=setTimeout(()=>void sync(),650);}
function runFingerprint(run){return JSON.stringify([run.id,run.index,run.preview||false,run.input||'',!!run.hinted,!!run.played,run.queue.map(q=>q.id)]);}
function normalizeClosedRecords(){s.draftRecords=s.draftRecords.map(record=>{
 const complete=s.events.find(e=>e.type==='run_complete'&&e.runId===record.runId);
 return complete&&record.status==='active'?draftRecordForRun(record.run,'completed',Math.max(record.changedAt,complete.at)):record;
 });s.drafts=draftsFromRecords(s.draftRecords,s.events);}
function persistLocal({schedule=true,stamp=true}={}){
 if(!storage)return false;
 if(stamp&&s.run){const previous=s.draftRecords.find(r=>r.bookId===s.run.bookId);
  if(previous?.runId!==s.run.id||previous.status!=='active'||runFingerprint(previous.run)!==runFingerprint(s.run)){
   const changedAt=Math.max(Date.now(),previous?.runId===s.run.id?previous.changedAt+1:0);
   s.draftRecords=mergeDraftRecords(s.draftRecords,[draftRecordForRun(s.run,'active',changedAt)]);
  }
 }
 normalizeClosedRecords();
 const saved=saveDeviceState(storage,s.identity?.signedIn?s.identity.userId:null,s,C,s.protectedKeys);
 s.localError=!saved||s.storageUnavailable?'此浏览器暂时无法保存离线进度。':s.localReadIssue?'部分旧记录无法读取，原始记录已保留。':'';
 if(schedule)scheduleSync();return saved&&!s.storageUnavailable;
}
function hydrate(identity){
 const data=loadDeviceState(storage,identity.signedIn?identity.userId:null,C);
 s.events=data.events;s.ack=data.ack;s.draftRecords=data.draftRecords;s.drafts=data.drafts;s.draftAck={};s.protectedKeys=data.protectedKeys;s.localReadIssue=!!data.issues.length;
 const scope=storageScope(identity.signedIn?identity.userId:null);s.storageKey='wordtrail:events:'+scope;s.draftKey='wordtrail:draft:'+scope;s.now=Date.now();
 persistLocal({schedule:false,stamp:false});
}
function addEvent(e){const clean=sanitizeEvent({id:uid(),at:Date.now(),...e},C);s.events=mergeEvents(s.events,[clean]);s.now=Date.now();persistLocal();void sync();return clean;}
function setPreferences(extra={}){addEvent({type:'settings',book:state.value.book,goal:state.value.goal,onboarded:true,...extra});}
function openLibrary(){s.libraryFrom=['home','review','profile'].includes(s.view)?s.view:'home';s.query='';s.libraryChoice=book.value.id;go('library');}
function chooseBook(id){if(id!==book.value.id)setPreferences({book:id});go(s.libraryFrom);}
function pendingDrafts(){return s.draftRecords.filter(record=>s.draftAck[record.bookId]!==draftRecordKey(record));}
function acceptRemoteDrafts(records=[]){
 const clean=records.map(record=>sanitizeDraftRecord(record,C));
 for(const record of clean)s.draftAck[record.bookId]=draftRecordKey(record);
 s.draftRecords=mergeDraftRecords(s.draftRecords,clean);normalizeClosedRecords();
 if(s.run){const winner=s.drafts[s.run.bookId];
  if(!winner||winner.id!==s.run.id){s.run=null;speech.stop();go('home',{replace:true});flash('这次练习已在另一设备更新。');}
  else if(runFingerprint(winner)!==runFingerprint(s.run)){s.run=winner;resetQuestion();if(['exercise','intro'].includes(s.view))go(s.run.preview?'intro':'exercise',{replace:true});}
 }
}
async function sync(){
 if(!s.identity?.signedIn||!s.identity.verified||!navigator.onLine)return;
 if(syncPromise)return syncPromise;
 const userId=s.identity.userId,current=()=>s.identity?.userId===userId&&s.identity?.verified;
 syncPromise=(async()=>{s.syncing=true;s.syncError='';try{
  let remaining=s.events.filter(e=>!s.ack.includes(e.id));
  let snapshots=pendingDrafts();
  while(remaining.length||snapshots.length){
   const batch=remaining.slice(0,200),drafts=snapshots.splice(0,100).map(record=>({...record,run:record.run?{...record.run,queue:record.run.queue.map(q=>q.id)}:null}));
   const remote=await apiRequest('/api/sync',{method:'POST',expectedUserId:userId,body:{events:batch,drafts}});
   if(!current())return;
   s.ack=[...new Set([...s.ack,...remote.accepted])];acceptRemoteDrafts(remote.drafts);remaining=remaining.slice(batch.length);persistLocal({schedule:false,stamp:false});
  }
  let cursor=null;
  do{
   const remote=await apiRequest('/api/state'+(cursor?'?cursor='+encodeURIComponent(cursor):''),{expectedUserId:userId});
   if(!current())return;
   const events=remote.events.map(event=>sanitizeEvent(event,C));s.events=mergeEvents(events,s.events);s.ack=[...new Set([...s.ack,...events.map(e=>e.id)])];acceptRemoteDrafts(remote.drafts);cursor=remote.nextCursor;
   s.now=Date.now();persistLocal({schedule:false,stamp:false});
  }while(cursor);
  s.syncedAt=Date.now();
 }catch(error){if(current()){s.syncError=error.message;if(['SESSION_CHANGED','RELOAD_REQUIRED'].includes(error.code)){s.identity={...s.identity,verified:false};setTimeout(()=>void reconnect(),0);}}}
 finally{s.syncing=false;syncPromise=null;if(s.identity?.verified&&!s.syncError&&(s.events.some(e=>!s.ack.includes(e.id))||pendingDrafts().length))scheduleSync();}
 })();return syncPromise;
}
async function reconnect(){
 if(!navigator.onLine)return;
 if(sessionPromise)return sessionPromise;
 sessionPromise=(async()=>{try{
  const remote=await apiRequest('/api/session',{timeoutMs:3500});
  if(typeof remote.signedIn!=='boolean'||(remote.signedIn&&typeof remote.userId!=='string'))throw new Error('登录状态暂时不可用。');
  const identity={...remote,userId:remote.signedIn?remote.userId:null,verified:true};
  const previousId=s.identity?.signedIn?s.identity.userId:null,changed=previousId!==identity.userId;
  persistLocal({schedule:false});
  if(identity.signedIn)try{adoptGuestRecords(storage,identity.userId,C);}catch{s.localReadIssue=true;}
  const run=s.run;s.identity=identity;rememberSession(storage,identity);hydrate(identity);
  if(changed){s.run=null;s.summary=null;speech.stop();go(state.value.onboarded?'home':'onboarding',{replace:true});}
  else if(run){const winner=s.drafts[run.bookId];if(winner?.id===run.id){if(runFingerprint(winner)!==runFingerprint(run)){s.run=winner;resetQuestion();if(['exercise','intro'].includes(s.view))go(winner.preview?'intro':'exercise',{replace:true});}else s.run=run;}else{s.run=null;go('home',{replace:true});}}
  s.bookChoice=state.value.book;s.goalChoice=state.value.goal;s.syncError='';void sync();
 }catch(error){s.syncError=error.message;}
 finally{sessionPromise=null;}
 })();return sessionPromise;
}
function openAuth(mode='login'){
 if(!localAuth||s.authBusy)return;
 s.authMode=mode==='register'?'register':'login';s.authError='';s.accountError='';openPopup('auth');
}
function changeAuthMode(){if(!s.authBusy){s.authMode=s.authMode==='login'?'register':'login';s.authError='';}}
const authFailure=error=>error.status?error.message:error.code==='TIMEOUT'?'请求较慢，请稍后重试。':'网络暂时不可用，请稍后重试。';
async function submitAuth(){
 if(!localAuth||s.authBusy)return;
 const email=s.authEmail.trim(),password=s.authPassword,register=s.authMode==='register';
 s.authError='';
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){s.authError='请输入有效的邮箱地址。';return;}
 if(!password){s.authError='请输入密码。';return;}
 if(register&&password.length<8){s.authError='密码至少需要 8 位。';return;}
 if(register&&password!==s.authConfirm){s.authError='两次输入的密码不一致。';return;}
 s.authBusy=true;persistLocal({schedule:false});
 try{
  const identity=await apiRequest('/api/auth/'+(register?'register':'login'),{method:'POST',body:{email,password}});
  if(identity?.signedIn!==true||typeof identity.userId!=='string')throw new Error('登录状态暂时不可用。');
  // A session request started before the cookie change must finish before the
  // new identity is read, or its late response could restore the old account.
  if(sessionPromise)await sessionPromise;
  await reconnect();
  if(!s.identity?.verified||!s.identity.signedIn||s.identity.userId!==identity.userId){s.authError='账户已验证，请联网后重试登录。';return;}
  s.authPassword='';s.authConfirm='';s.authEmail=email;s.authError='';s.accountError='';
  if(s.popup==='auth')go(s.view,{replace:true});
 }catch(error){s.authError=authFailure(error);}
 finally{s.authBusy=false;}
}
async function logout(){
 if(!localAuth||s.authBusy||!s.identity?.signedIn)return;
 s.authBusy=true;s.accountError='';persistLocal({schedule:false});
 try{
  await apiRequest('/api/auth/logout',{method:'POST',body:{}});
  if(sessionPromise)await sessionPromise;
  await reconnect();
  if(s.identity?.signedIn){s.accountError='退出尚未完成，请联网后重试。';return;}
  s.authPassword='';s.authConfirm='';s.authError='';
 }catch(error){s.accountError=authFailure(error);}
 finally{s.authBusy=false;}
}
function authForm(){
 const register=s.authMode==='register';
 const field=(id,label,props)=>h('div',{class:'auth-field'},[h('label',{for:id},label),h(Field,{id,border:false,readonly:s.authBusy,...props})]);
 return h('form',{class:'auth-form',onSubmit:event=>{event.preventDefault();void submitAuth();}},[
  field('auth-email','邮箱',{name:'email',type:'email',inputmode:'email',autocomplete:'username',autocapitalize:'off',spellcheck:false,maxlength:254,placeholder:'输入邮箱地址',modelValue:s.authEmail,'onUpdate:modelValue':value=>{s.authEmail=value;s.authError='';}}),
  field('auth-password','密码',{name:'password',type:'password',autocomplete:register?'new-password':'current-password',placeholder:register?'至少 8 位':'输入密码',modelValue:s.authPassword,'onUpdate:modelValue':value=>{s.authPassword=value;s.authError='';}}),
  register?field('auth-confirm','确认密码',{name:'password_confirmation',type:'password',autocomplete:'new-password',placeholder:'再次输入密码',modelValue:s.authConfirm,'onUpdate:modelValue':value=>{s.authConfirm=value;s.authError='';}}):null,
  s.authError?h('p',{class:'auth-error',role:'alert'},s.authError):null,
  button(register?'注册并登录':'登录',undefined,{type:'primary',nativeType:'submit',block:true,loading:s.authBusy,disabled:s.authBusy,class:'w2-primary app-button'}),
  textButton(register?'已有账户？登录':'还没有账户？注册',changeAuthMode),
  h('p',{class:'auth-note'},'独立版账户，与原 Sites 账户分开。')
 ]);
}
async function initialize(){
 try{storage=localStorage;storage.getItem('wordtrail-check');}catch{const mem=new Map();storage={getItem:k=>mem.get(k)||null,setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};s.storageUnavailable=true;}
 s.identity=readLastSession(storage);hydrate(s.identity);s.bookChoice=state.value.book;s.goalChoice=state.value.goal;s.ready=true;
 navigation.init(state.value.onboarded?'home':'onboarding');
 window.addEventListener('online',()=>void reconnect());
 document.addEventListener('visibilitychange',()=>{if(document.hidden){speech.stop();persistLocal();}else{s.now=Date.now();void reconnect();}});
 window.addEventListener('pagehide',()=>{speech.stop();persistLocal();});
 window.addEventListener('storage',event=>{if(event.key===s.storageKey||event.key==='wordtrail:draft-records:'+storageScope(s.identity?.userId)){
  const data=loadDeviceState(storage,s.identity?.signedIn?s.identity.userId:null,C);s.events=mergeEvents(s.events,data.events);s.ack=[...new Set([...s.ack,...data.ack])];acceptRemoteDrafts(data.draftRecords);scheduleSync();
 }});
 setInterval(()=>{s.now=Date.now();void reconnect();},60000);
 if('serviceWorker'in navigator)navigator.serviceWorker.register(basePath+'/sw.js',{scope:basePath+'/'}).catch(()=>{});
 void reconnect();
}
function cover(b,small=false){return h('div',{class:['w2-cover',b.color==='slate'?'w2-cover-six':'',small?'is-small':''],'aria-hidden':'true'},[h('span',{class:'w2-cover-label'},'CET'),h('span',{class:'w2-cover-number'},b.cover),h('span',{class:'w2-cover-bottom'},'词途')]);}
function canStart(l){if(l.unitIndex>(state.value.unlocked[l.bookId]||0))return false;if(l.index===0||state.value.completed[l.id])return true;const all=lessonsFor(C.books.find(b=>b.id===l.bookId));return all.filter(x=>x.unitIndex===l.unitIndex&&x.index<l.index).every(x=>state.value.completed[x.id]);}
function createRun({kind='lesson',lessonId,unitIndex=0,wordIds}={}){
 if(s.drafts[book.value.id]){resume();flash('已恢复这本词书尚未完成的练习。');return;}
 const id='r_'+uid();const queue=makeQueue(C,{kind,bookId:book.value.id,lessonId,unitIndex,wordIds,dueSkills:state.value.due,seed:id});if(!queue.length){flash('先完成一小课，再来复习。');return;}
 s.run={id,kind,lessonId,unitIndex,bookId:book.value.id,queue,baseCount:queue.length,practiceVersion:2,index:0,startedAt:Math.max(Date.now(),(s.draftRecords.find(record=>record.bookId===book.value.id)?.startedAt||0)+1),preview:kind==='lesson'&&lessons.value.find(l=>l.id===lessonId)?.kind==='new'};s.summary=null;resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');
}
function resetQuestion(){speech.stop();s.answer=s.run?.input||'';s.checked=false;s.hinted=!!s.run?.hinted;s.played=!!s.run?.played;s.questionStart=Date.now();const existing=s.events.find(e=>e.id===s.run?.id+':a'+s.run?.index);if(existing){s.answer=existing.answer;s.checked=true;s.hinted=existing.hinted;s.played=existing.played;}}
function startLesson(l){if(!canStart(l)){flash('先完成前面的课程，也可以在单元页挑战进入。');go('courses');return;}createRun({lessonId:l.id,unitIndex:l.unitIndex});}
function resume(){s.run=s.drafts[book.value.id]||s.run;if(!s.run)return;s.run=preparePractice(C,s.run,s.events);resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');}
function startPlacement(){setPreferences({book:s.bookChoice,goal:s.goalChoice});createRun({kind:'placement'});}
function startDirect(){setPreferences({book:s.bookChoice,goal:s.goalChoice});go('home');}
function startReview(){const allowed=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));const due=state.value.dueWords.filter(w=>allowed.has(w));const learned=[...state.value.learned].filter(w=>allowed.has(w));createRun({kind:'review',wordIds:due.length?due:learned});}
function say(text,rate=.85,questionAudio=false){speech.speak(text,{rate,questionAudio,context:{runId:s.run?.id,index:s.run?.index}});}
function submit(skip=false){const q=currentQ.value;if(!q||s.checked)return;if(q.skill==='listening'&&!s.played&&!skip){flash('先播放音频，或暂时跳过听辨。');return;}if(!s.answer&&!skip)return;addEvent({type:'attempt',id:s.run.id+':a'+s.run.index,runId:s.run.id,index:s.run.index,qid:q.id,answer:s.answer,hinted:s.hinted,played:s.played,skipped:skip,durationMs:Date.now()-s.questionStart});s.checked=true;persistLocal();requestAnimationFrame(()=>document.querySelector('.practice-submit')?.focus({preventScroll:true}));}
function advance(){
 if(!s.checked)return;
 const next=nextPracticeStep(C,s.run,s.events);
 if(next.complete){completeRun();return;}
 s.run=next.run;resetQuestion();persistLocal();window.scrollTo({top:0,behavior:'instant'});focusQuestion();
}
function closeRun(status){const run=s.run;if(!run)return null;s.run=null;s.draftRecords=mergeDraftRecords(s.draftRecords,[draftRecordForRun(run,status)]);normalizeClosedRecords();return run;}
function completeRun(){const run=closeRun('completed');if(!run)return;addEvent({type:'run_complete',id:run.id+':complete',runId:run.id,kind:run.kind,bookId:run.bookId,lessonId:run.lessonId,unitIndex:run.unitIndex,practiceVersion:run.practiceVersion});s.summary={run,stats:runSummary(C,s.events,run),result:state.value.runs[run.id]};persistLocal();go('summary',{replace:true});}
function exitRun(){const saved=persistLocal();go('home',{replace:true});flash(saved?'已保存当前进度，可随时继续。':'离线进度暂未保存，请保持页面打开。');}
function endRun(){closeRun('stopped');persistLocal();go('home',{replace:true});flash('本次练习已结束，已答记录保留。');}
function dashboardHeader(title,back,side){return h('div',{class:'dashboard-header'},[
 h('div',{class:'dashboard-title'},[back?button(icon('back',21),back,{class:'dashboard-back app-button','aria-label':'返回'}):null,h('h1',title)]),side||null
 ]);}
function sectionTitle(title,action){return h('div',{class:'dashboard-section-title'},[h('h2',title),action||null]);}
function weekStrip(activity){return h('div',{class:'activity-week'},activity.days.map(day=>h('div',{class:['activity-day',day.today?'is-today':''],'aria-label':day.key+'，'+day.attempts+' 次练习'},[
 h('span',day.label),h('span',{class:['activity-mark',day.active?'is-active':'']},day.active?icon('check',16):h('span',{class:'activity-empty'},'—'))
 ])));}
function home(){
 const b=book.value,draft=s.drafts[b.id],target=Math.max(1,Math.round(state.value.goal/5)),goalPercent=Math.min(100,state.value.todayDone/target*100);
 const l=(draft?.lessonId&&lessons.value.find(x=>x.id===draft.lessonId))||activeLesson.value;
 const allDone=progressCount.value===lessons.value.length;
 const activity=learningActivity(s.events,s.now);
 const taskTitle=draft?(draft.kind==='review'?'巩固已学单词':draft.kind==='placement'?'学习起点摸底':draft.kind==='challenge'?'单元挑战':l.title):allDone?'复习已学内容':l.title;
 const taskMeta=draft?'已保存至第 '+(draft.index+1)+' 题':allDone?'继续巩固已学单词':l.unitName+' · 约 '+l.minutes+' 分钟';
 return [dashboardHeader('词途',null,h('span',{class:'dashboard-streak'},[icon('fire',15),state.value.streak+' 天'])),
  h('section',{class:'daily-goal-card'},[
   h('div',{class:'daily-goal-ring',role:'progressbar','aria-label':'今日任务进度','aria-valuenow':Math.round(goalPercent),'aria-valuemin':0,'aria-valuemax':100,style:{'--goal-progress':goalPercent+'%'}},[h('span',state.value.todayDone+'/'+target)]),
   h('div',{class:'daily-goal-copy'},[h('h2','今日任务'),h('p','计划约 '+state.value.goal+' 分钟')]),textButton('调整',()=>go('profile'))
  ]),
  h('section',{class:'study-hero'},[
   h('div',{class:'study-book-heading'},[h('div',{class:'study-book-copy'},[h('span',{class:'dashboard-eyebrow'},'正在学习'),h('h2',b.name),textButton('切换词书',openLibrary)]),cover(b)]),
   h('div',{class:'study-book-progress'},[h('span','课程进度'),h('strong',progressCount.value+' / '+lessons.value.length)]),bar(progressCount.value/lessons.value.length*100),
   h('div',{class:'study-task'},[h('div',[h('h3',taskTitle),h('p',taskMeta)]),h('span',{class:'study-task-icon'},icon(draft?'review':'course',23))]),
   primary(draft?'继续练习':allDone?'去复习':'开始本课',()=>draft?resume():allDone?go('review'):startLesson(l))
  ]),
  h('div',{class:'learning-shortcuts'},[
   button(h('span',{class:'shortcut-content'},[h('span',{class:'shortcut-symbol is-review'},icon('review',22)),h('strong','到期复习'),h('span',{class:'shortcut-value'},[h('b',String(state.value.dueWords.length)),h('span',' 个单词')])]),()=>go('review'),{class:'learning-shortcut app-button','aria-label':'查看到期复习'}),
   button(h('span',{class:'shortcut-content'},[h('span',{class:'shortcut-symbol is-course'},icon('course',22)),h('strong','全部课程'),h('span',{class:'shortcut-value'},[h('b',String(b.units.length)),h('span',' 个单元')])]),()=>go('courses'),{class:'learning-shortcut app-button','aria-label':'全部课程'})
  ]),
  h('section',{class:'activity-card home-activity'},[sectionTitle('近7天',h('span',{class:'activity-total'},[h('strong',formatMinutes(activity.totalMinutes)),h('span',' 分钟')])),weekStrip(activity)]),
  h('div',{class:'home-learning-footnote'},[h('span','本书已练习 '+b.units.flatMap(u=>u.words).filter(id=>state.value.learned.has(id)).length+' 词'),h('span','完成 '+progressCount.value+' 课')])
 ];
}
function courseRow(l){
 const draft=s.drafts[book.value.id],done=!!state.value.completed[l.id],available=canStart(l),continuing=draft?.kind==='lesson'&&draft.lessonId===l.id,blocked=!!draft&&!continuing,current=available&&!blocked&&(!done||continuing);
 return button(h('span',{class:'course-row-content'},[
  h('span',{class:['course-node',done?'is-done':current?'is-current':'']},icon(done?'check':current?'course':'lock',18)),
  h('span',{class:'course-row-copy'},[h('strong',l.title),h('span',(l.kind==='new'?'5 个单词':'复习与检测')+' · '+l.minutes+' 分钟')]),
  h('span',{class:['course-row-status',done?'is-done':'']},!available?'待解锁':continuing?'继续':blocked?(done?'稍后复习':'稍后学习'):done?'复习':'开始')
 ]),()=>startLesson(l),{block:true,disabled:!available||blocked,class:['course-row app-button',current?'is-current':'',done?'is-done':''],'aria-label':l.title});
}
function bookGroupRows(books,selected,onSelect){
 const groups=[...new Set(books.map(b=>b.category))];
 return groups.map(category=>h('section',{class:'book-group'},[
  h('div',{class:'book-group-heading'},[h('h2',category),h('span',books.filter(b=>b.category===category).length+' 本')]),
  h('div',{class:'book-group-list',role:'radiogroup','aria-label':category+'词书'},books.filter(b=>b.category===category).map((b,index,list)=>{
   const ids=b.units.flatMap(u=>u.words),learned=ids.filter(id=>state.value.learned.has(id)).length,chosen=selected===b.id;
   return button(h('span',{class:'book-entry-content'},[
    h('span',{class:'book-entry-main'},[cover(b,true),h('span',{class:'book-entry-copy'},[h('strong',b.name),h('span',{class:'book-entry-description'},b.description)]),h('span',{class:['book-entry-check',chosen?'is-chosen':''],'aria-hidden':'true'},chosen?icon('check',14):null)]),
    h('span',{class:'book-entry-progress'},[h('span',['已练习 ',h('strong',String(learned)),h('span',' / '+ids.length+' 词')]),h('span',{class:'book-entry-track','aria-hidden':'true'},[h('span',{style:{width:learned/ids.length*100+'%'}})])])
   ]),()=>onSelect(b.id),{block:true,role:'radio',tabindex:chosen||(!list.some(item=>item.id===selected)&&index===0)?0:-1,'aria-checked':chosen,'aria-label':'选择'+b.name,onKeydown:event=>{
    const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(step===undefined&&!['Home','End'].includes(event.key))return;event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?list.length-1:(index+step+list.length)%list.length;
    onSelect(list[next].id);event.currentTarget.parentElement.querySelectorAll('[role="radio"]')[next]?.focus();
   },class:['book-entry app-button',chosen?'is-selected':'']});
  }))
 ]));
}
function library(){
 const query=s.query.trim().toLowerCase().replace(/[\s-]/g,'');
 const books=C.books.filter(b=>[b.name,b.code,b.category,b.description].join(' ').toLowerCase().replace(/[\s-]/g,'').includes(query));
 const selected=C.books.find(b=>b.id===s.libraryChoice)||book.value;
 return [h('div',{class:'book-library-top'},[button(icon('back',21),()=>go(s.libraryFrom),{class:'library-back app-button','aria-label':'返回'}),h('h1','选择词书'),h('span',{class:'library-top-spacer','aria-hidden':'true'})]),
  h('label',{for:'book-search',class:'sr-only'},'搜索词书'),h(Search,{id:'book-search',modelValue:s.query,'onUpdate:modelValue':v=>s.query=v,clearable:true,placeholder:'搜索词书',class:'w2-search book-library-search','aria-label':'搜索词书'}),
  ...bookGroupRows(books,s.libraryChoice,id=>s.libraryChoice=id),
  !books.length?h('div',{class:'w2-library-empty'},[icon('search',24),h('h2','没有找到这本词书'),textButton('清空搜索',()=>s.query='')]):null,
  h('div',{class:'book-library-footer'},[primary('使用'+selected.name,()=>chooseBook(s.libraryChoice))])
 ];
}
function heading(title,back){return h('div',{class:'w2-library-head'},[back?button(icon('back'),back,{class:'w2-back app-button','aria-label':'返回'}):null,h('h1',title)]);}
function onboarding(){return [
 h('div',{class:'welcome-copy'},[h('h1','选择词书')]),...bookGroupRows(C.books,s.bookChoice,id=>s.bookChoice=id),
 h('div',{class:'w2-section-head'},[h('h2','每日目标')]),
 h('div',{class:'goal-options'},[5,10,15].map(n=>button(n+' 分钟',()=>s.goalChoice=n,{class:['goal-button app-button',s.goalChoice===n?'is-selected':''],'aria-pressed':s.goalChoice===n}))),
 h('div',{class:'bottom-actions'},[primary('摸底找起点',startPlacement),button('直接开始学习',startDirect,{block:true}),localAuth?textButton('已有账户？登录',()=>openAuth()):null])
 ];}
function courses(){
 const draft=s.drafts[book.value.id];
 return [dashboardHeader('课程',()=>go('home')),
  h('section',{class:'course-book-summary'},[cover(book.value,true),h('div',[h('h2',book.value.name),h('p','已完成 '+progressCount.value+' / '+lessons.value.length+' 课'),bar(progressCount.value/lessons.value.length*100)])]),
  draft&&draft.kind!=='lesson'?h('section',{class:'course-pending-practice'},[h('span','上次练习还没结束'),button('继续练习',resume,{size:'small',type:'primary',class:'app-button'})]):null,
  ...book.value.units.map((unit,index)=>{
   const unitLessons=lessons.value.filter(l=>l.unitIndex===index),done=unitLessons.filter(l=>state.value.completed[l.id]).length,locked=index>(state.value.unlocked[book.value.id]||0);
   return h('section',{class:'course-unit',role:'region','aria-label':unit.name+'课程'},[
    h('div',{class:'course-unit-header'},[h('span',{class:['unit-number',locked?'is-locked':'']},String(index+1)),h('div',{class:'course-unit-title'},[h('h2',unit.name),h('p',done+' / '+unitLessons.length+' 课 · '+unit.words.length+' 个单词')]),locked&&!draft?button('挑战进入',()=>createRun({kind:'challenge',unitIndex:index}),{size:'small',class:'unit-challenge app-button'}):null]),
    h('div',{class:'course-unit-list'},unitLessons.map(courseRow))
   ]);
  }),!draft?textButton('重新摸底',()=>createRun({kind:'placement'})):null
 ];
}
function intro(){
 const ids=[...new Set(s.run.queue.map(q=>q.wordId))],lesson=lessons.value.find(l=>l.id===s.run.lessonId);
 return [dashboardHeader('本课词汇',exitRun,h('span',{class:'dashboard-meta'},ids.length+' 词')),
  h('div',{class:'intro-heading'},[h('h2',lesson?.title||'认识新词'),h('p',lesson?.unitName||book.value.name)]),
  h('div',{class:'preview-word-list'},ids.map(id=>{const word=C.words[id];return h('div',{class:'preview-word'},[h('div',[h('strong',word.word),h('p',word.meaning)]),button(icon('audio',20),()=>say(word.word),{'aria-label':'朗读'+word.word,class:'word-audio-button app-button'})]);})),
  s.audioError?h('p',{class:'inline-warning'},s.audioError):null,
  h('div',{class:'dashboard-bottom-action'},[primary('开始练习',()=>{s.run.preview=false;persistLocal();resetQuestion();go('exercise',{replace:true});})])
 ];
}
function openHint(){s.hinted=true;s.run.hinted=true;persistLocal();openPopup('hint');}
function exercise(){
 const q=currentQ.value;if(!q)return [primary('返回学习',()=>go('home'))];
 const record=s.events.find(e=>e.id===s.run.id+':a'+s.run.index);
 const correct=record?.correct&&!record?.skipped,skipped=record?.skipped;
 const progress=practiceProgress(s.run,s.events);
 const instruction={meaning:'选择正确释义',context:'选择合适的单词',spelling:'拼写单词',listening:'选择你听到的单词'}[q.skill];
 let prompt;
 if(q.skill==='meaning')prompt=h('div',{class:'word-prompt'},[
  h('h1',{class:'practice-word'},q.word),h('div',{class:'word-pronunciation'},[
   button([icon('audio',17),'朗读'],()=>say(q.word),{class:'pronunciation-chip app-button','aria-label':'朗读'+q.word}),
   button([icon('audio',17),'慢速'],()=>say(q.word,.65),{class:'pronunciation-chip app-button','aria-label':'慢速朗读'+q.word})
  ]),s.audioError?h('p',{class:'practice-audio-error'},s.audioError):null
 ]);
 else if(q.skill==='listening')prompt=h('div',{class:'practice-audio'},[
  button(icon('audio',38),()=>say(q.word,.85,true),{class:'practice-speaker app-button','aria-label':s.playing?'正在播放':'播放单词'}),
  button([icon('audio',17),'慢速播放'],()=>say(q.word,.65,true),{class:'pronunciation-chip app-button','aria-label':'慢速播放'}),
  s.audioError?h('p',{class:'practice-audio-error'},s.audioError):null
 ]);
 else{const parts=q.cloze.split('____');prompt=h('div',{class:'practice-sentence'},[h('p',{class:'w2-sentence'},[parts[0],h('em','____'),parts[1]]),q.skill==='spelling'?h('p',{class:'spelling-meaning'},q.meaning):null]);}
 const choices=q.skill==='meaning'?meaningChoices(C,q):q.options.map(word=>({value:word,label:word}));
 const answer=q.skill==='spelling'?h(Field,{
  modelValue:s.answer,'onUpdate:modelValue':v=>{if(!s.checked){s.answer=v;s.run.input=v;persistLocal();}},
  id:'spelling-answer',placeholder:'输入英文单词',readonly:s.checked,autocapitalize:'off',autocomplete:'off',spellcheck:false,
  class:['spelling-field',s.checked?(correct?'is-right':'is-wrong'):''],'aria-label':'拼写答案',onKeydown:e=>{if(e.key==='Enter'&&!s.checked)submit();}
 }):h('div',{class:'w2-answers',role:'group','aria-label':'答案选项'},choices.map(choice=>{
  const selected=s.answer===choice.value,right=s.checked&&!skipped&&choice.value===q.answer,wrong=s.checked&&!skipped&&selected&&!correct;
  return button(h('span',{class:'answer-content'},[h('span',{class:'w2-answer-word'},choice.label),(selected||right)?h('span',{class:'answer-indicator'},icon(wrong?'close':'check',16)):null]),()=>{if(!s.checked){s.answer=choice.value;s.run.input=choice.value;persistLocal();}},
   {block:true,class:['w2-answer app-button',selected?'is-selected':'',right?'is-right':'',wrong?'is-wrong':''],'aria-pressed':selected,'aria-disabled':s.checked,'aria-label':choice.label});
 }));
 return [h('div',{class:'practice-top'},[
  button(icon('back',21),()=>openPopup('exit'),{class:'practice-exit app-button','aria-label':'退出练习'}),
  h('div',{class:'practice-top-progress'},[h('span',{class:'practice-count'},'本课 '+progress.resolved+' / '+progress.total),h('div',{class:'practice-progress',role:'progressbar','aria-label':'本课进度','aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.round(progress.percent)},[h('span',{style:{width:progress.percent+'%'}})])])
 ]),h('section',{class:'practice-content',key:s.run.index},[
  h('div',{class:'practice-prompt-zone',tabindex:-1,'aria-label':'第 '+(s.run.index+1)+' 题，'+instruction},[progress.retrying?h('span',{class:'practice-retry'},[icon('review',14),'再练一次']):null,prompt]),
  h('div',{class:'practice-answer-zone'},[q.skill==='spelling'?h('label',{for:'spelling-answer',class:'practice-instruction'},instruction):h('p',{class:'practice-instruction'},instruction),answer])
 ]),h('footer',{class:['practice-footer',s.checked?'has-feedback':'']},[
  s.checked?h('div',{class:['practice-feedback',skipped?'is-skipped':correct?'is-success':'is-error'],role:'status','aria-live':'polite'},[
   h('div',{class:'feedback-heading'},[icon(skipped?'review':correct?'check':'close',17),h('strong',skipped?'听力留待下次':correct?'答对了':'稍后再练一次'),!skipped?textButton('解析',()=>openPopup('explanation')):null,button(icon('flag',17),()=>{s.feedbackText='';s.feedbackMessage='';openPopup('feedback');},{class:'feedback-flag app-button','aria-label':'反馈题目问题'})]),
   !correct&&!skipped?h('p',{class:'feedback-answer'},[h('span','正确答案：'),h('strong',q.skill==='meaning'?q.meaning:q.word+' · '+q.meaning)]):correct&&record?.hinted?h('p',{class:'feedback-answer'},'稍后独立再练一次'):null
  ]):h('div',{class:'practice-tools'},[
   button([icon('hint',17),'提示'],openHint,{class:'practice-tool app-button','aria-label':'查看提示'}),
   q.skill==='listening'?button('跳过听力',()=>submit(true),{class:'practice-tool app-button'}):null
  ]),
  button(s.checked?'继续':'检查答案',()=>s.checked?advance():submit(),{type:'primary',block:true,disabled:!s.checked&&(!s.answer||(q.skill==='listening'&&!s.played)),class:'practice-submit app-button'})
 ])];
}
function summary(){
 const x=s.summary;if(!x)return [primary('返回学习',()=>go('home'))];
 const {run,stats,result}=x,placement=run.kind==='placement',challenge=run.kind==='challenge',ratio=stats.valid?Math.round(stats.correct/stats.valid*100):0;
 const checkpoint=run.kind==='lesson'&&lessonsFor(C.books.find(b=>b.id===run.bookId)).find(l=>l.id===run.lessonId)?.kind==='checkpoint';
 const firstByQ=new Map();for(const e of s.events.filter(e=>e.type==='attempt'&&e.runId===run.id).sort((a,b)=>a.index-b.index))if(!firstByQ.has(e.qid))firstByQ.set(e.qid,e);
 const missed=new Set([...firstByQ.values()].filter(e=>!e.skipped&&(!e.correct||e.hinted)).map(e=>e.qid.split('|')[0]));
 const wordIds=[...new Set((run.queue||[]).map(q=>q.wordId))].filter(id=>C.words[id]).sort((a,b)=>Number(missed.has(b))-Number(missed.has(a)));
 const title=placement?'找到你的学习起点':challenge?(result?.pass?'挑战通过':'挑战已完成'):checkpoint?(result?.pass?'检测通过':'再巩固一下'):'本课完成';
 return [h('section',{class:'learning-result'},[
  h('span',{class:'result-symbol'},icon('check',33)),h('h1',title),
  placement?h('p','建议从第 '+((state.value.recommended[run.bookId]||0)+1)+' 单元开始'):challenge&&!result?.pass?h('p','先巩固前面的词汇，再来挑战'):checkpoint&&!result?.pass?h('p','首次正确率达到 80% 可通过检测'):null,
  h('div',{class:'result-stat-grid'},[h('div',[h('strong',ratio+'%'),h('span','首次正确率')]),h('div',[h('strong',stats.corrected+' 题'),h('span','纠错完成')])]),
  stats.skipped?h('p',{class:'result-listening-note'},stats.skipped+' 道听力留待下次练习'):null
 ]),!placement&&wordIds.length?h('section',{class:'result-words','aria-label':'本次单词'},[
  sectionTitle(run.kind==='lesson'?'本课单词':'本次单词',h('span',{class:'dashboard-meta'},missed.size?missed.size+' 个答错过':wordIds.length+' 词')),
  h('div',{class:'preview-word-list'},wordIds.map(id=>{const word=C.words[id];return h('div',{class:'preview-word'},[h('div',[h('strong',[word.word,missed.has(id)?h('span',{class:'weak-word-label'},'答错过'):null]),h('p',word.meaning)]),button(icon('audio',20),()=>say(word.word),{'aria-label':'朗读'+word.word,class:'word-audio-button app-button'})]);}))
 ]):null,h('div',{class:'dashboard-bottom-action'},[primary(placement?'开始学习':challenge?'返回课程':'完成',()=>go(challenge?'courses':'home'))])];
}
function review(){
 const scope=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));
 const due=state.value.dueWords.filter(id=>scope.has(id)),learned=[...state.value.learned].filter(id=>scope.has(id));
 const weak=new Set(Object.values(state.value.skills).filter(row=>row.status==='weak'&&scope.has(row.wordId)).map(row=>row.wordId)),draft=s.drafts[book.value.id];
 const query=s.reviewQuery.trim().toLowerCase(),dueSet=new Set(due),display=learned.filter(id=>(s.reviewFilter==='due'?dueSet.has(id):s.reviewFilter==='weak'?weak.has(id):true)&&(!query||[C.words[id].word,C.words[id].meaning].join(' ').toLowerCase().includes(query))).sort((a,b)=>Number(dueSet.has(b))-Number(dueSet.has(a))||C.words[a].word.localeCompare(C.words[b].word));
 return [dashboardHeader('复习'),
  h('div',{class:'review-scope',role:'group','aria-label':'复习范围'},[['all','全部词书'],['current','当前词书']].map(([key,label])=>button(label,()=>s.reviewScope=key,{class:['review-scope-button app-button',s.reviewScope===key?'is-selected':''],'aria-pressed':s.reviewScope===key}))),
  h('section',{class:'review-focus-card'},[
   h('div',{class:'review-focus-heading'},[h('div',[h('span',{class:'dashboard-eyebrow'},'待复习单词'),h('p',{class:'review-total'},[h('strong',String(due.length)),h('span',' 个')])]),h('span',{class:'review-focus-symbol'},icon('review',34))]),
   h('div',{class:'review-counts'},[h('span',['已练习 ',h('strong',String(learned.length)),' 词']),h('span',['待巩固 ',h('strong',String(weak.size)),' 词'])]),
   primary(draft?(draft.kind==='review'?'继续复习':'继续上次练习'):due.length?'开始复习':learned.length?'巩固已学单词':'去学第一课',()=>draft?resume():learned.length?startReview():go('home')),
   draft&&draft.kind!=='review'?h('p',{class:'review-pending-note'},'完成上次练习后，再开始复习。'):null
  ]),
  learned.length?sectionTitle('已学单词',h('span',{class:'dashboard-meta'},learned.length+' 词')):null,
  learned.length?h('div',{class:'review-list-tools'},[
   h('label',{for:'review-search',class:'sr-only'},'查找已学单词'),h(Search,{id:'review-search',modelValue:s.reviewQuery,'onUpdate:modelValue':value=>s.reviewQuery=value,clearable:true,placeholder:'查找单词或释义',class:'w2-search review-search','aria-label':'查找已学单词'}),
   h('div',{class:'review-filters',role:'group','aria-label':'单词状态'},[['all','全部'],['due','到期'],['weak','待巩固']].map(([key,label])=>button(label,()=>s.reviewFilter=key,{class:['review-filter app-button',s.reviewFilter===key?'is-selected':''],'aria-pressed':s.reviewFilter===key})))
  ]):null,
  display.length?h('div',{class:'review-word-list'},display.map(id=>h('div',{class:'review-word'},[
   button(h('span',{class:'review-word-copy'},[h('span',{class:'review-word-title'},[h('strong',C.words[id].word),weak.has(id)?h('span',{class:'weak-word-label'},'待巩固'):null]),h('span',{class:'review-word-meaning'},C.words[id].meaning)]),()=>{s.wordId=id;openPopup('word');},{class:'review-word-detail app-button','aria-label':'查看'+C.words[id].word}),
   button(icon('audio',19),()=>say(C.words[id].word),{class:'word-audio-button app-button','aria-label':'朗读'+C.words[id].word})
  ]))):h('div',{class:'review-empty'},[h('span',{class:'review-empty-symbol'},icon(learned.length?'search':'book',30)),h('p',learned.length?'没有符合条件的单词':'完成一课后，在这里温习。'),learned.length?textButton('查看全部',()=>{s.reviewQuery='';s.reviewFilter='all';}):null]),
  s.audioError?h('p',{class:'inline-warning'},s.audioError):null
 ];
}
function profile(){
 const completed=Object.keys(state.value.completed).length,activity=learningActivity(s.events,s.now);
 const milestones=[['第一小课',completed>=1,'book'],['温故知新',Object.values(state.value.runs).some(row=>row.complete&&row.kind==='review'),'review'],['三日坚持',state.value.streak>=3,'fire']];
 return [h('h1',{class:'sr-only'},'我的'),
  h('section',{class:'learner-identity'},[h('span',{class:'learner-avatar'},icon('user',30)),h('div',[h('h2','学习者'),h('p',localAuth&&s.identity?.email?s.identity.email:s.identity?.signedIn?book.value.name:'登录后可在其他设备同步进度')]),!s.identity?.signedIn?(localAuth?button('登录',()=>openAuth(),{class:'learner-login app-button'}):h('a',{href:'/signin-with-chatgpt?return_to=/',target:'_top',class:'learner-login'},'登录')):null]),
  h('section',{class:'learner-stat-grid'},[[state.value.learned.size,'已练习单词'],[completed,'完成课程'],[state.value.streak,'连续天数']].map(([value,label])=>h('div',[h('strong',String(value)),h('span',label)]))),
  h('section',{class:'activity-card'},[sectionTitle('近7天',h('span',{class:'activity-total'},[h('strong',formatMinutes(activity.totalMinutes)),h('span',' 分钟')])),weekStrip(activity)]),
  h('section',{class:'goal-setting-card'},[sectionTitle('每日目标'),h('div',{class:'goal-options'},[5,10,15].map(n=>button(n+' 分钟',()=>setPreferences({goal:n}),{class:['goal-button app-button',state.value.goal===n?'is-selected':''],'aria-pressed':state.value.goal===n}))) ]),
  h('section',{class:'goal-setting-card theme-setting-card'},[sectionTitle('外观'),h('div',{class:'goal-options'},[['system','跟随系统'],['light','浅色'],['dark','深色']].map(([value,label])=>button(label,()=>setPreferences({theme:value}),{class:['goal-button app-button',state.value.theme===value?'is-selected':''],'aria-pressed':state.value.theme===value})))]),
  h('section',{class:'milestone-card'},[sectionTitle('学习里程碑'),h('div',{class:'milestone-list'},milestones.map(([label,earned,symbol])=>h('div',{class:['milestone',earned?'is-earned':''],'aria-label':label+(earned?'，已获得':'，未获得')},[h('span',{class:'milestone-symbol'},icon(earned?symbol:'lock',23)),h('span',label)])))]),
  h('div',{class:'learner-settings'},[h('div',{class:'experience-row'},[h('span',[icon('flag',18),'学习经验']),h('strong',state.value.xp+' XP')]),button(h('span',[icon('help',18),'关于词途']),()=>openPopup('about'),{block:true,class:'about-row app-button'}),localAuth&&s.identity?.signedIn?button('退出登录',()=>void logout(),{block:true,loading:s.authBusy,disabled:s.authBusy,class:'about-row account-logout app-button'}):null]),
  localAuth&&s.accountError?h('p',{class:'inline-warning',role:'alert'},s.accountError):null,
  s.syncError&&s.identity?.signedIn?h('p',{class:'inline-warning',role:'status'},s.localError?'云端暂未连接，离线保存也暂不可用。':'进度已暂存，联网后自动保存。'):null
 ];
}
async function sendFeedback(){if(!s.feedbackText.trim())return;if(!s.identity?.signedIn||!s.identity.verified){s.feedbackMessage='请先联网并登录后提交，文字会留在当前页面。';return;}s.feedbackMessage='正在提交…';try{await apiRequest('/api/feedback',{method:'POST',expectedUserId:s.identity.userId,body:{id:uid(),qid:currentQ.value?.id||'',message:s.feedbackText}});s.feedbackMessage='反馈已保存。';s.feedbackText='';}catch(e){s.feedbackMessage=e.message+'；文字仍保留，可以重试。';}}
function popup(){
 if(s.popup)lastPopup=s.popup;const mode=s.popup||lastPopup;
 const q=currentQ.value;
 const titles={word:'词汇详情',feedback:'题目反馈',hint:'提示',explanation:'解析',exit:'先休息一下？',about:'关于词途',auth:s.authMode==='register'?'注册账户':'登录'};
 let body;
 if(mode==='auth')body=authForm();
 else if(mode==='exit')body=h('div',{class:'exit-sheet'},[h('p','暂时退出，下次接着练。结束练习会保留已答记录。'),primary('继续练习',closePopup),button('暂时退出',exitRun,{block:true,class:'exit-secondary app-button'}),textButton('结束本次练习',endRun)]);
 else if(mode==='hint'&&q)body=h('div',{class:'hint-sheet'},[
  q.skill==='meaning'?h('p',{class:'hint-example'},q.cloze.replace('____',q.word)):q.skill==='listening'?h('p','首字母 '+q.word[0].toUpperCase()+' · '+q.word.length+' 个字母'):h('p',q.translation),
  q.skill==='spelling'||q.skill==='context'?h('p',{class:'hint-letter'},'首字母 '+q.word[0].toUpperCase()):null,
  primary('继续作答',closePopup)
 ]);
 else if(mode==='explanation'&&q)body=h('div',{class:'explanation-sheet'},[
  h('h3',q.word),h('p',{class:'explanation-meaning'},q.meaning),
  h('p',{class:'explanation-sentence'},q.cloze.replace('____',q.word)),h('p',{class:'explanation-translation'},q.translation)
 ]);
 else if(mode==='word'&&s.wordId)body=h('div',{class:'word-detail'},[
  h('div',{class:'word-detail-title'},[h('h2',C.words[s.wordId].word),button(icon('audio'),()=>say(C.words[s.wordId].word),{'aria-label':'朗读单词'})]),h('p',C.words[s.wordId].meaning),
  h('div',{class:'skill-states'},SKILLS.map(skill=>{const r=state.value.skills[s.wordId+'|'+skill];return h('div',[h('span',SKILL_LABELS[skill]),h('strong',r?r.status==='fluent'?'较熟练':r.status==='weak'?'待巩固':'学习中':'待确认')]);})),
  ...C.words[s.wordId].contexts.map(ctx=>h('div',{class:'example'},[h('p',ctx.cloze.replace('____',C.words[s.wordId].word)),h('p',ctx.translation)])),
  primary(s.drafts[book.value.id]?'继续上次练习':'练习这个词',()=>{const wordId=s.wordId;s.drafts[book.value.id]?resume():createRun({kind:'review',wordIds:[wordId]});})
 ]);
 else if(mode==='feedback')body=h('div',{class:'feedback-form'},[h('label',{for:'feedback-text',class:'sr-only'},'反馈内容'),h(Field,{id:'feedback-text',modelValue:s.feedbackText,'onUpdate:modelValue':v=>s.feedbackText=v,type:'textarea',rows:4,maxlength:1000,placeholder:'描述题目问题',class:'feedback-input','aria-label':'反馈内容'}),primary('提交反馈',()=>void sendFeedback(),!s.feedbackText.trim()),h('p',{role:'status'},s.feedbackMessage)]);
 else body=h('div',{class:'about-copy'},[h('p','当前提供四级、六级课程，各 40 词；后续继续扩充。'),h('p','学习进度自动保存。登录后可在其他设备继续学习。'),h('p','听力朗读使用设备英语语音。')]);
 return h(Popup,{show:!!s.popup,'onUpdate:show':v=>{if(!v)closePopup();},position:'bottom',round:true,duration:.18,role:'dialog',tabindex:0,'aria-modal':true,class:'app-popup',
 onOpened:()=>{if(s.popup)document.querySelector('.app-popup .w2-sheet-head button')?.focus({preventScroll:true});},
 onClosed:()=>{if(s.popup)return;const previous=popupReturnFocus;popupReturnFocus=null;if(previous?.view===s.view&&previous.runId===s.run?.id&&previous.index===s.run?.index&&previous.element?.isConnected&&previous.element.getClientRects().length)previous.element.focus({preventScroll:true});else if(s.view==='exercise')focusQuestion();},
 onKeydown:event=>{if(event.key==='Escape'){event.preventDefault();closePopup();}else if(event.key==='Tab'){
  const elements=[...event.currentTarget.querySelectorAll('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')].filter(el=>el.getClientRects().length);
  const first=elements[0],last=elements.at(-1);if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
 }},style:{width:'min(100%,480px)',left:0,right:0,margin:'auto',maxHeight:'85dvh'},'aria-label':titles[mode]||'详情'},()=>[
  h('div',{class:'sheet-grip','aria-hidden':'true'}),h('div',{class:'w2-sheet-head'},[h('h2',titles[mode]||'详情'),button(icon('close',20),closePopup,{class:'w2-back app-button','aria-label':'关闭'})]),body
 ]);
}
const screens={onboarding,home,library,courses,intro,exercise,summary,review,profile};
createApp({setup(){onMounted(initialize);return()=>(applyTheme(state.value.theme),h(ConfigProvider,{class:['w2-phone app-shell',s.view==='exercise'?'is-practicing':['home','courses','intro','summary','review','profile'].includes(s.view)?'is-dashboard':'']},()=>[
 s.view==='onboarding'?h('header',{class:'w2-top'},[h('div',{class:'w2-brand'},[h('span',{class:'w2-brand-mark'},[icon('book',16)]),'词途']),h('span',{class:'w2-streak'},[icon('fire',15),state.value.streak?'连续 '+state.value.streak+' 天':'今天开始'])]):null,
 !s.ready?h('main',{class:'w2-main loading-view'},[h('p','正在读取学习记录…')]):h('main',{class:['w2-main','view-'+s.view]},[s.localError?h('p',{class:'inline-warning'},s.localError):null,...screens[s.view]()]),
 s.ready&&['home','review','profile'].includes(s.view)?h('div',{class:'w2-navbar'},[h(Tabbar,{modelValue:{home:0,review:1,profile:2}[s.view],'onUpdate:modelValue':i=>go(['home','review','profile'][i]),fixed:false,border:false,safeAreaInsetBottom:true,'aria-label':'主导航'},()=>[['学习','home'],['复习','review'],['我的','user']].map(([name,key],i)=>h(TabbarItem,{name:i},{default:()=>name,icon:()=>icon(key,20)})))]):null,
 s.notice?h('div',{class:'app-toast',role:'status'},s.notice):null,popup()
 ]));}}).mount('#app');
