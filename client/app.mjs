import {preparePractice,nextPracticeStep} from '../shared/practice.mjs';
import {adoptGuestRecords} from '../shared/device-records.mjs';
import {sanitizeDraftRecord,draftRecordForRun,draftRecordKey,mergeDraftRecords,draftsFromRecords} from '../shared/drafts.mjs';
import {requestJSON,readLastSession,rememberSession,normalizeBasePath} from './network.mjs';
import {loadDeviceState,saveDeviceState,storageScope} from './storage.mjs';
import {createSpeechController} from './audio.mjs';
import {createNavigation} from './navigation.mjs';
import {SKILLS,SKILL_LABELS,lessonsFor,makeQueue,mergeEvents,sanitizeEvent,runSummary,goalForNewWords,grade,isNearMiss} from '../shared/core.mjs';
import {createState} from './state.mjs';
import {createComponents} from './components.mjs';
import {createHomePage} from './pages/home.mjs';
import {createLibraryPages} from './pages/library.mjs';
import {createCoursesPage} from './pages/courses.mjs';
import {createPracticePages} from './pages/practice.mjs';
import {createReviewPage} from './pages/review.mjs';
import {createProfilePage} from './pages/profile.mjs';
import {createCatalogLoader,readRecords} from './catalog.mjs';
const config=window.WORDTRAIL_CONFIG||{},basePath=normalizeBasePath(config.basePath),localAuth=config.authMode==='local';
// The page embeds only the catalog index; word shards are loaded before the app
// mounts (current book first) and C gains each further shard as it arrives.
const catalogLoader=createCatalogLoader({index:window.WORDTRAIL_CATALOG_INDEX,fetch:(url,options)=>fetch(url,options),basePath});
const C=catalogLoader.C;
const contentReady=catalogLoader.boot((()=>{try{localStorage.getItem('wordtrail-check');return localStorage;}catch{return null;}})());
const recordShards=userIds=>[...new Set(userIds)].flatMap(userId=>catalogLoader.forRecords(readRecords(storage,userId)));
const apiRequest=(url,options={})=>requestJSON(fetch,url,{...options,basePath});
const {createApp,h,reactive,computed,onMounted,Button,Popup,Search,Progress,Tabbar,TabbarItem,ConfigProvider,Icon,Field}=window.WTUi;
const uid=()=>crypto.randomUUID();
const {s,state,book,lessons,activeLesson,currentQ,progressCount,snapshots}=createState({C,computed,reactive});
let syncPromise=null,sessionPromise=null,syncTimer=null,storage=null,lastPopup='',popupReturnFocus=null;
const {names,icon,button,primary,textButton,bar,cover,dashboardHeader,sectionTitle,weekStrip,heading}=createComponents({Button,Icon,Progress,h});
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
 const saved=saveDeviceState(storage,s.identity?.signedIn?s.identity.userId:null,{events:s.events,ack:s.ack,draftRecords:s.draftRecords,snapshot:snapshots.get()},C,s.protectedKeys);
 s.localError=!saved||s.storageUnavailable?'此浏览器暂时无法保存离线进度。':s.localReadIssue?'部分旧记录无法读取，原始记录已保留。':'';
 if(schedule)scheduleSync();return saved&&!s.storageUnavailable;
}
function hydrate(identity){
 const data=loadDeviceState(storage,identity.signedIn?identity.userId:null,C);snapshots.set(data.snapshot);
 s.events=data.events;s.ack=data.ack;s.draftRecords=data.draftRecords;s.drafts=data.drafts;s.draftAck={};s.protectedKeys=data.protectedKeys;s.localReadIssue=!!data.issues.length;
 const scope=storageScope(identity.signedIn?identity.userId:null);s.storageKey='wordtrail:events:'+scope;s.draftKey='wordtrail:draft:'+scope;s.now=Date.now();
 persistLocal({schedule:false,stamp:false});
}
function addEvent(e){const clean=sanitizeEvent({id:uid(),at:Date.now(),...e},C);s.events=mergeEvents(s.events,[clean]);s.now=Date.now();persistLocal();void sync();return clean;}
function setPreferences(extra={}){addEvent({type:'settings',book:state.value.book,goal:state.value.goal,onboarded:true,...extra});}
function openLibrary(){s.libraryFrom=['home','review','profile'].includes(s.view)?s.view:'home';s.query='';s.libraryChoice=book.value.id;go('library');}
// A book's shard is loaded before the book becomes current; already loaded
// shards switch synchronously.
function withBook(id,then){if(catalogLoader.hasBook(id))return then();catalogLoader.loadBook(id).then(then,()=>flash('词书下载失败，联网后重试。'));}
function chooseBook(id){if(id===book.value.id){go(s.libraryFrom);return;}withBook(id,()=>{setPreferences({book:id});go(s.libraryFrom);});}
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
   const shards=catalogLoader.forRecords({records:remote.drafts});if(!catalogLoader.has(shards)){await catalogLoader.load(shards);if(!current())return;}
   s.ack=[...new Set([...s.ack,...remote.accepted])];acceptRemoteDrafts(remote.drafts);remaining=remaining.slice(batch.length);persistLocal({schedule:false,stamp:false});
  }
  let cursor=null;
  do{
   const remote=await apiRequest('/api/state'+(cursor?'?cursor='+encodeURIComponent(cursor):''),{expectedUserId:userId});
   if(!current())return;
   // Records from another device may use a book this device has not loaded yet.
   const shards=catalogLoader.forRecords({events:remote.events,records:remote.drafts});if(!catalogLoader.has(shards)){await catalogLoader.load(shards);if(!current())return;}
   // Records of a type this version does not know (from a newer device) are left on the server.
   const events=remote.events.flatMap(event=>{try{return [sanitizeEvent(event,C)];}catch{return [];}});s.events=mergeEvents(events,s.events);s.ack=[...new Set([...s.ack,...events.map(e=>e.id)])];acceptRemoteDrafts(remote.drafts);cursor=remote.nextCursor;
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
  const shards=recordShards([null,identity.userId]);if(!catalogLoader.has(shards))await catalogLoader.load(shards);
  if(identity.signedIn)try{adoptGuestRecords(storage,identity.userId,C);}catch{s.localReadIssue=true;}
  const run=s.run;s.identity=identity;rememberSession(storage,identity);hydrate(identity);
  if(changed){s.run=null;s.summary=null;speech.stop();go(state.value.onboarded?'home':'onboarding',{replace:true});}
  else if(run){const winner=s.drafts[run.bookId];if(winner?.id===run.id){if(runFingerprint(winner)!==runFingerprint(run)){s.run=winner;resetQuestion();if(['exercise','intro'].includes(s.view))go(winner.preview?'intro':'exercise',{replace:true});}else s.run=run;}else{s.run=null;go('home',{replace:true});}}
  s.bookChoice=state.value.book;s.goalChoice=state.value.newWords;s.syncError='';void sync();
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
 s.identity=readLastSession(storage);hydrate(s.identity);s.bookChoice=state.value.book;s.goalChoice=state.value.newWords;s.ready=true;
 navigation.init(state.value.onboarded?'home':'onboarding');
 window.addEventListener('online',()=>void reconnect());
 document.addEventListener('visibilitychange',()=>{if(document.hidden){speech.stop();persistLocal();}else{s.now=Date.now();void reconnect();}});
 window.addEventListener('pagehide',()=>{speech.stop();persistLocal();});
 window.addEventListener('storage',event=>{if(event.key===s.storageKey||event.key==='wordtrail:draft-records:'+storageScope(s.identity?.userId)){
  // Another tab may have switched to a book whose shards this tab has not loaded.
  const userId=s.identity?.signedIn?s.identity.userId:null;
  void catalogLoader.load(recordShards([userId])).then(()=>{
   if((s.identity?.signedIn?s.identity.userId:null)!==userId)return;
   const data=loadDeviceState(storage,userId,C);s.events=mergeEvents(s.events,data.events);s.ack=[...new Set([...s.ack,...data.ack])];acceptRemoteDrafts(data.draftRecords);scheduleSync();
  },()=>{});
 }});
 setInterval(()=>{s.now=Date.now();void reconnect();},60000);
 if('serviceWorker'in navigator){
  navigator.serviceWorker.register(basePath+'/sw.js',{scope:basePath+'/'}).catch(()=>{});
  // Shards fetched before the first service worker took control are requested
  // once more through it, so they are cached for offline use.
  navigator.serviceWorker.addEventListener?.('controllerchange',()=>void catalogLoader.warm());
 }
 void reconnect();
}
function canStart(l){if(l.unitIndex>(state.value.unlocked[l.bookId]||0))return false;if(l.index===0||state.value.completed[l.id])return true;const all=lessonsFor(C.books.find(b=>b.id===l.bookId));return all.filter(x=>x.unitIndex===l.unitIndex&&x.index<l.index).every(x=>state.value.completed[x.id]);}
function createRun({kind='lesson',lessonId,unitIndex=0,wordIds}={}){
 if(s.drafts[book.value.id]){resume();flash('已恢复这本词书尚未完成的练习。');return;}
 const id='r_'+uid();const queue=makeQueue(C,{kind,bookId:book.value.id,lessonId,unitIndex,wordIds,dueSkills:state.value.due,seed:id});if(!queue.length){flash('先完成一小课，再来复习。');return;}
 s.run={id,kind,lessonId,unitIndex,bookId:book.value.id,queue,baseCount:queue.length,practiceVersion:2,index:0,startedAt:Math.max(Date.now(),(s.draftRecords.find(record=>record.bookId===book.value.id)?.startedAt||0)+1),preview:kind==='lesson'&&lessons.value.find(l=>l.id===lessonId)?.kind==='new'};s.summary=null;resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');
}
function resetQuestion(){speech.stop();s.answer=s.run?.input||'';s.checked=false;s.nearMiss='';s.hinted=!!s.run?.hinted;s.played=!!s.run?.played;s.questionStart=Date.now();const existing=s.events.find(e=>e.id===s.run?.id+':a'+s.run?.index);if(existing){s.answer=existing.answer;s.checked=true;s.hinted=existing.hinted;s.played=existing.played;}}
function startLesson(l){if(!canStart(l)){flash('先完成前面的课程，也可以在单元页挑战进入。');go('courses');return;}createRun({lessonId:l.id,unitIndex:l.unitIndex});}
function resume(){s.run=s.drafts[book.value.id]||s.run;if(!s.run)return;s.run=preparePractice(C,s.run,s.events);resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');}
function startPlacement(){withBook(s.bookChoice,()=>{setPreferences({book:s.bookChoice,newWords:s.goalChoice,goal:goalForNewWords(s.goalChoice)});createRun({kind:'placement'});});}
function startDirect(){withBook(s.bookChoice,()=>{setPreferences({book:s.bookChoice,newWords:s.goalChoice,goal:goalForNewWords(s.goalChoice)});go('home');});}
function startReview(){const allowed=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));const due=state.value.dueWords.filter(w=>allowed.has(w));const learned=[...state.value.learned].filter(w=>allowed.has(w));createRun({kind:'review',wordIds:due.length?due:learned});}
// T16 bookmarks and focused practice (bookmarks or the wrong-word list).
function isBookmarked(wordId){return state.value.bookmarks.includes(wordId);}
function toggleBookmark(wordId){const on=!isBookmarked(wordId);addEvent({type:'bookmark',wordId,on});flash(on?'已收藏':'已取消收藏');}
function bookmarkButton(wordId,size){const on=isBookmarked(wordId);return button(icon(on?'starred':'star',size),()=>toggleBookmark(wordId),{class:['bookmark-button app-button',on?'is-marked':''],'aria-pressed':on,'aria-label':(on?'取消收藏 ':'收藏 ')+C.words[wordId].word});}
function startFocus(ids){if(ids.length)createRun({kind:'review',wordIds:ids});}
function say(text,rate=.85,questionAudio=false){speech.speak(text,{rate,questionAudio,context:{runId:s.run?.id,index:s.run?.index}});}
function submit(skip=false){const q=currentQ.value;if(!q||s.checked)return;if(q.skill==='listening'&&!s.played&&!skip){flash('先播放音频，或暂时跳过听辨。');return;}if(!s.answer&&!skip)return;
 // T17: one letter off earns one more try; the attempt still counts as wrong (and as hinted for older versions).
 if(!skip&&q.skill==='spelling'&&!s.nearMiss&&isNearMiss(q,s.answer)){s.nearMiss=s.answer;return;}
 const near=!skip&&q.skill==='spelling'?s.nearMiss:'';
 addEvent({type:'attempt',id:s.run.id+':a'+s.run.index,runId:s.run.id,index:s.run.index,qid:q.id,answer:s.answer,hinted:s.hinted||!!near,...near&&{nearMiss:near},played:s.played,skipped:skip,durationMs:Date.now()-s.questionStart});s.checked=true;persistLocal();requestAnimationFrame(()=>document.querySelector('.practice-submit')?.focus({preventScroll:true}));}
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
const {home}=createHomePage({activeLesson,bar,book,button,cover,dashboardHeader,go,h,icon,lessons,openLibrary,primary,progressCount,resume,s,sectionTitle,startLesson,state,textButton,weekStrip});
const {courseRow,courses}=createCoursesPage({bar,book,button,canStart,cover,createRun,dashboardHeader,go,h,icon,lessons,progressCount,resume,s,startLesson,state,textButton});
const {bookGroupRows,library,onboarding}=createLibraryPages({C,Search,book,button,chooseBook,cover,go,h,icon,localAuth,openAuth,primary,s,startDirect,startPlacement,state,textButton});
const {intro,exercise,summary}=createPracticePages({C,Field,advance,book,button,currentQ,dashboardHeader,exitRun,go,h,icon,lessons,openHint,openPopup,persistLocal,primary,resetQuestion,s,say,sectionTitle,state,submit,textButton});
function openHint(){s.hinted=true;s.run.hinted=true;persistLocal();openPopup('hint');}
const {review}=createReviewPage({C,Search,book,bookmarkButton,button,dashboardHeader,go,h,icon,openPopup,primary,resume,s,say,sectionTitle,startFocus,startReview,state,textButton});
const {profile}=createProfilePage({book,button,h,icon,localAuth,logout,openAuth,openPopup,s,sectionTitle,setPreferences,state,textButton,weekStrip});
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
  h('div',{class:'word-detail-title'},[h('h2',C.words[s.wordId].word),button(icon('audio'),()=>say(C.words[s.wordId].word),{'aria-label':'朗读单词'}),bookmarkButton(s.wordId)]),h('p',C.words[s.wordId].meaning),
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
const app=createApp({setup(){onMounted(initialize);return()=>(applyTheme(state.value.theme),h(ConfigProvider,{class:['w2-phone app-shell',s.view==='exercise'?'is-practicing':['home','courses','intro','summary','review','profile'].includes(s.view)?'is-dashboard':'']},()=>[
 s.view==='onboarding'?h('header',{class:'w2-top'},[h('div',{class:'w2-brand'},[h('span',{class:'w2-brand-mark'},[icon('book',16)]),'词途']),h('span',{class:'w2-streak'},[icon('fire',15),state.value.streak?'连续 '+state.value.streak+' 天':'今天开始'])]):null,
 !s.ready?h('main',{class:'w2-main loading-view'},[h('p','正在读取学习记录…')]):h('main',{class:['w2-main','view-'+s.view]},[s.localError?h('p',{class:'inline-warning'},s.localError):null,...screens[s.view]()]),
 s.ready&&['home','review','profile'].includes(s.view)?h('div',{class:'w2-navbar'},[h(Tabbar,{modelValue:{home:0,review:1,profile:2}[s.view],'onUpdate:modelValue':i=>go(['home','review','profile'][i]),fixed:false,border:false,safeAreaInsetBottom:true,'aria-label':'主导航'},()=>[['学习','home'],['复习','review'],['我的','user']].map(([name,key],i)=>h(TabbarItem,{name:i},{default:()=>name,icon:()=>icon(key,20)})))]):null,
 s.notice?h('div',{class:'app-toast',role:'status'},s.notice):null,popup()
 ]));}});
// Mount only after the shards the stored records need are in C.
contentReady.then(()=>app.mount('#app'),()=>{const root=document.getElementById('app');if(root)root.textContent='词库下载失败，请联网后刷新重试。';});
