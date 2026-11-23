import {learningActivity,formatMinutes} from '../shared/activity.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {preparePractice,nextPracticeStep,practiceProgress} from '../shared/practice.mjs';
import {adoptGuestRecords} from '../shared/device-records.mjs';
import {SKILLS,SKILL_LABELS,lessonsFor,makeQueue,questionById,grade,derive,nextLesson,mergeEvents,sanitizeEvent,runSummary,dayKey} from '../shared/core.mjs';
const C=window.WORDTRAIL_CONTENT;
const {createApp,h,reactive,computed,onMounted,Button,Popup,Search,Progress,Tabbar,TabbarItem,ConfigProvider,Icon,Field}=window.WTUi;
const uid=()=>crypto.randomUUID();
const s=reactive({ready:false,view:'home',events:[],ack:[],identity:null,syncing:false,syncError:'',syncedAt:0,localError:'',bookChoice:C.books[0].id,goalChoice:10,query:'',libraryFrom:'home',libraryChoice:C.books[0].id,expanded:0,drafts:{},run:null,answer:'',checked:false,hinted:false,played:false,playing:false,audioError:'',feedbackMessage:'',feedbackText:'',popup:'',wordId:null,summary:null,reviewScope:'all',notice:'',questionStart:0,storageKey:'',draftKey:'',now:Date.now()});
const state=computed(()=>derive(C,s.events,s.now));
const book=computed(()=>C.books.find(b=>b.id===state.value.book)||C.books[0]);
const lessons=computed(()=>lessonsFor(book.value));
const activeLesson=computed(()=>nextLesson(C,state.value,book.value.id));
const currentQ=computed(()=>s.run?s.run.queue[s.run.index]:null);
const progressCount=computed(()=>lessons.value.filter(l=>state.value.completed[l.id]).length);
let syncPromise=null,storage=null,lastPopup='';
const names={book:'description',home:'apps-o',review:'replay',user:'user-o',check:'success',back:'arrow-left',next:'arrow',close:'cross',audio:'volume-o',flag:'flag-o',calendar:'calendar-o',search:'search',hint:'bulb-o',cloud:'cloud-o',lock:'lock',course:'notes-o',edit:'edit',clock:'clock-o',fire:'fire-o',help:'question-o',report:'comment-o',download:'down',settings:'setting-o'};
const icon=(name,size=18)=>h(Icon,{name:names[name]||name,size,class:'app-icon','aria-hidden':'true'});
function button(label,onClick,opts={}){return h(Button,{class:'app-button cursor-interaction',onClick,...opts},()=>label);}
const primary=(label,onClick,disabled=false)=>button(label,onClick,{type:'primary',block:true,disabled,class:'w2-primary app-button'});
const textButton=(label,onClick)=>button(label,onClick,{class:'w2-text-button app-button'});
const bar=(value)=>h(Progress,{percentage:Math.max(0,Math.min(100,value)),showPivot:false,strokeWidth:4,color:'var(--w2-blue)',trackColor:'var(--w2-track)'});
function flash(text){s.notice=text;setTimeout(()=>{if(s.notice===text)s.notice='';},4500);}
function persistLocal(){try{storage.setItem(s.storageKey,JSON.stringify({schema:1,version:C.version,events:s.events,ack:s.ack}));if(s.run)s.drafts[s.run.bookId]=s.run;storage.setItem(s.draftKey,JSON.stringify(s.drafts));}catch{s.localError='此浏览器暂时无法保存离线进度。';}}
function addEvent(e){const clean=sanitizeEvent({id:uid(),at:Date.now(),...e},C);s.events=mergeEvents(s.events,[clean]);s.now=Date.now();persistLocal();void sync();return clean;}
function setPreferences(extra={}){addEvent({type:'settings',book:state.value.book,goal:state.value.goal,onboarded:true,...extra});}
function go(view){s.view=view;s.popup='';s.notice='';window.scrollTo({top:0,behavior:'instant'});}
function openLibrary(){s.libraryFrom=['home','review','profile'].includes(s.view)?s.view:'home';s.query='';s.libraryChoice=book.value.id;go('library');}
function chooseBook(id){if(id!==book.value.id)setPreferences({book:id});go(s.libraryFrom);}
async function sync(){
 if(!s.identity?.signedIn||!navigator.onLine)return;
 if(syncPromise)return syncPromise;
 syncPromise=(async()=>{s.syncing=true;s.syncError='';try{
  const known=new Set(s.ack);let pending=s.events.filter(e=>!known.has(e.id));
  while(pending.length){const batch=pending.slice(0,200);const res=await fetch('/api/sync',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({events:batch})});const payload=await res.json();if(!res.ok)throw new Error(payload.error||'同步失败');s.ack=[...new Set([...s.ack,...payload.accepted])];pending=pending.slice(batch.length);persistLocal();}
  const res=await fetch('/api/state',{cache:'no-store'});if(!res.ok)throw new Error('暂时无法读取云端记录');const remote=await res.json();s.events=mergeEvents(remote.events,s.events);s.ack=[...new Set([...s.ack,...remote.events.map(e=>e.id)])];s.syncedAt=Date.now();s.now=Date.now();persistLocal();
 }catch(e){s.syncError=e.message;}finally{s.syncing=false;syncPromise=null;if(!s.syncError&&s.events.some(e=>!s.ack.includes(e.id)))setTimeout(()=>void sync(),150);}})();return syncPromise;
}
async function reconnect(){
 if(!navigator.onLine)return;
 try{
  const response=await fetch('/api/session',{cache:'no-store'});
  if(!response.ok)throw new Error('session unavailable');
  const identity=await response.json();
  const scope=identity.signedIn?encodeURIComponent(identity.userId):'guest';
  if(s.storageKey!=='wordtrail:events:'+scope){persistLocal();location.reload();return;}
  s.identity=identity;await sync();
 }catch{s.syncError='暂时无法保存进度';}
}
async function initialize(){
 try{storage=localStorage;storage.getItem('wordtrail-check');}catch{const mem=new Map();storage={getItem:k=>mem.get(k),setItem:(k,v)=>mem.set(k,v),removeItem:k=>mem.delete(k)};s.localError='此浏览器暂时无法保存离线进度。';}
 try{const res=await fetch('/api/session',{cache:'no-store'});if(res.ok)s.identity=await res.json();}catch{s.syncError='当前离线，先使用本机记录。';}
 if(s.identity?.signedIn){try{adoptGuestRecords(storage,s.identity.userId,C);}catch{s.localError='部分学习进度暂未接续，稍后会重试。';}}
 const scope=s.identity?.signedIn?encodeURIComponent(s.identity.userId):'guest';s.storageKey='wordtrail:events:'+scope;s.draftKey='wordtrail:draft:'+scope;
 try{const saved=JSON.parse(storage.getItem(s.storageKey)||'null');if(saved?.schema===1){s.events=mergeEvents(saved.events);s.ack=Array.isArray(saved.ack)?saved.ack:[];}}catch{s.localError='部分学习记录暂时无法读取，稍后重新打开时会继续尝试。';}
 try{const saved=JSON.parse(storage.getItem(s.draftKey)||'null');const drafts=saved?.queue?{[saved.bookId]:saved}:saved||{};for(const [id,run] of Object.entries(drafts))if(C.books.some(b=>b.id===id)&&Array.isArray(run.queue)&&run.queue.every(q=>questionById(C,q.id))&&run.index<run.queue.length)s.drafts[id]=run;}catch{}
 await sync();s.bookChoice=state.value.book;s.goalChoice=state.value.goal;s.view=state.value.onboarded?'home':'onboarding';s.ready=true;
 window.addEventListener('online',()=>{void reconnect();});window.addEventListener('visibilitychange',()=>{if(!document.hidden){s.now=Date.now();void reconnect();}});setInterval(()=>{s.now=Date.now();void reconnect();},60000);
 if('serviceWorker'in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
}
function cover(b,small=false){return h('div',{class:['w2-cover',b.color==='slate'?'w2-cover-six':'',small?'is-small':''],'aria-hidden':'true'},[h('span',{class:'w2-cover-label'},'CET'),h('span',{class:'w2-cover-number'},b.cover),h('span',{class:'w2-cover-bottom'},'词途')]);}
function canStart(l){if(l.unitIndex>(state.value.unlocked[l.bookId]||0))return false;if(l.index===0||state.value.completed[l.id])return true;const all=lessonsFor(C.books.find(b=>b.id===l.bookId));return all.filter(x=>x.unitIndex===l.unitIndex&&x.index<l.index).every(x=>state.value.completed[x.id]);}
function createRun({kind='lesson',lessonId,unitIndex=0,wordIds}={}){
 if(s.drafts[book.value.id]){resume();flash('已恢复这本词书尚未完成的练习。');return;}
 const id='r_'+uid();const queue=makeQueue(C,{kind,bookId:book.value.id,lessonId,unitIndex,wordIds,seed:id});if(!queue.length){flash('先完成一小课，再来复习。');return;}
 s.run={id,kind,lessonId,unitIndex,bookId:book.value.id,queue,baseCount:queue.length,practiceVersion:2,index:0,startedAt:Date.now(),preview:kind==='lesson'&&lessons.value.find(l=>l.id===lessonId)?.kind==='new'};s.summary=null;resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');
}
function resetQuestion(){s.answer=s.run?.input||'';s.checked=false;s.hinted=!!s.run?.hinted;s.played=!!s.run?.played;s.playing=false;s.audioError='';s.questionStart=Date.now();if('speechSynthesis'in window)speechSynthesis.cancel();const existing=s.events.find(e=>e.id===s.run?.id+':a'+s.run?.index);if(existing){s.answer=existing.answer;s.checked=true;s.hinted=existing.hinted;s.played=existing.played;}}
function startLesson(l){if(!canStart(l)){flash('先完成前面的课程，也可以在单元页挑战进入。');go('courses');return;}createRun({lessonId:l.id,unitIndex:l.unitIndex});}
function resume(){s.run=s.drafts[book.value.id]||s.run;if(!s.run)return;s.run=preparePractice(C,s.run,s.events);resetQuestion();persistLocal();go(s.run.preview?'intro':'exercise');}
function startPlacement(){setPreferences({book:s.bookChoice,goal:s.goalChoice});createRun({kind:'placement'});}
function startDirect(){setPreferences({book:s.bookChoice,goal:s.goalChoice});go('home');}
function startReview(){const allowed=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));const due=state.value.dueWords.filter(w=>allowed.has(w));const learned=[...state.value.learned].filter(w=>allowed.has(w));createRun({kind:'review',wordIds:due.length?due:learned});}
function say(text,rate=.85,questionAudio=false){
 if(!('speechSynthesis'in window)||!('SpeechSynthesisUtterance'in window)){s.audioError=questionAudio?'此设备无法朗读，可跳过听力。':'此设备暂时无法朗读。';return;}
 const voices=speechSynthesis.getVoices();const english=voices.find(v=>/^en[-_]/i.test(v.lang));if(voices.length&&!english){s.audioError=questionAudio?'此设备没有英语语音，可跳过听力。':'此设备没有可用的英语语音。';return;}
 speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang='en-US';utterance.rate=rate;if(english)utterance.voice=english;s.playing=true;s.audioError='';utterance.onend=()=>{s.playing=false;if(questionAudio){s.played=true;s.run.played=true;persistLocal();}};utterance.onerror=()=>{s.playing=false;s.audioError=questionAudio?'朗读未完成，可重试或跳过听力。':'朗读未完成，请重试。';};speechSynthesis.speak(utterance);
}
function submit(skip=false){const q=currentQ.value;if(!q||s.checked)return;if(q.skill==='listening'&&!s.played&&!skip){flash('先播放音频，或暂时跳过听辨。');return;}if(!s.answer&&!skip)return;addEvent({type:'attempt',id:s.run.id+':a'+s.run.index,runId:s.run.id,index:s.run.index,qid:q.id,answer:s.answer,hinted:s.hinted,played:s.played,skipped:skip,durationMs:Date.now()-s.questionStart});s.checked=true;s.run.answer=s.answer;s.run.checked=true;persistLocal();}
function advance(){
 if(!s.checked)return;
 const next=nextPracticeStep(C,s.run,s.events);
 if(next.complete){completeRun();return;}
 s.run=next.run;resetQuestion();persistLocal();window.scrollTo({top:0,behavior:'instant'});
}
function completeRun(){const run=s.run;addEvent({type:'run_complete',id:run.id+':complete',runId:run.id,kind:run.kind,bookId:run.bookId,lessonId:run.lessonId,unitIndex:run.unitIndex,practiceVersion:run.practiceVersion});s.summary={run,stats:runSummary(C,s.events,run),result:state.value.runs[run.id]};delete s.drafts[run.bookId];s.run=null;persistLocal();go('summary');}
function exitRun(){persistLocal();go('home');flash('已保存当前进度，可随时继续。');}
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
  h('div',{class:'book-group-list',role:'radiogroup','aria-label':category+'词书'},books.filter(b=>b.category===category).map(b=>{
   const ids=b.units.flatMap(u=>u.words),learned=ids.filter(id=>state.value.learned.has(id)).length,chosen=selected===b.id;
   return button(h('span',{class:'book-entry-content'},[
    h('span',{class:'book-entry-main'},[cover(b,true),h('span',{class:'book-entry-copy'},[h('strong',b.name),h('span',{class:'book-entry-description'},b.description)]),h('span',{class:['book-entry-check',chosen?'is-chosen':''],'aria-hidden':'true'},chosen?icon('check',14):null)]),
    h('span',{class:'book-entry-progress'},[h('span',['已练习 ',h('strong',String(learned)),h('span',' / '+ids.length+' 词')]),h('span',{class:'book-entry-track','aria-hidden':'true'},[h('span',{style:{width:learned/ids.length*100+'%'}})])])
   ]),()=>onSelect(b.id),{block:true,role:'radio','aria-checked':chosen,'aria-label':'选择'+b.name,class:['book-entry app-button',chosen?'is-selected':'']});
  }))
 ]));
}
function library(){
 const query=s.query.trim().toLowerCase().replace(/[\s-]/g,'');
 const books=C.books.filter(b=>[b.name,b.code,b.category,b.description].join(' ').toLowerCase().replace(/[\s-]/g,'').includes(query));
 const selected=C.books.find(b=>b.id===s.libraryChoice)||book.value;
 return [h('div',{class:'book-library-top'},[button(icon('back',21),()=>go(s.libraryFrom),{class:'library-back app-button','aria-label':'返回'}),h('h1','选择词书'),h('span',{class:'library-top-spacer','aria-hidden':'true'})]),
  h(Search,{modelValue:s.query,'onUpdate:modelValue':v=>s.query=v,clearable:true,placeholder:'搜索词书',class:'w2-search book-library-search','aria-label':'搜索词书'}),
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
 h('div',{class:'bottom-actions'},[primary('摸底找起点',startPlacement),button('直接开始学习',startDirect,{block:true})])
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
  h('div',{class:'dashboard-bottom-action'},[primary('开始练习',()=>{s.run.preview=false;persistLocal();resetQuestion();go('exercise');})])
 ];
}
function openHint(){s.hinted=true;s.run.hinted=true;persistLocal();s.popup='hint';}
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
  placeholder:'输入英文单词',readonly:s.checked,autocapitalize:'off',autocomplete:'off',spellcheck:false,
  class:['spelling-field',s.checked?(correct?'is-right':'is-wrong'):''],'aria-label':'拼写答案',onKeydown:e=>{if(e.key==='Enter'&&!s.checked)submit();}
 }):h('div',{class:'w2-answers',role:'group','aria-label':'答案选项'},choices.map(choice=>{
  const selected=s.answer===choice.value,right=s.checked&&!skipped&&choice.value===q.answer,wrong=s.checked&&!skipped&&selected&&!correct;
  return button(h('span',{class:'answer-content'},[h('span',{class:'w2-answer-word'},choice.label),(selected||right)?h('span',{class:'answer-indicator'},icon(wrong?'close':'check',16)):null]),()=>{if(!s.checked){s.answer=choice.value;s.run.input=choice.value;persistLocal();}},
   {block:true,class:['w2-answer app-button',selected?'is-selected':'',right?'is-right':'',wrong?'is-wrong':''],'aria-pressed':selected,'aria-disabled':s.checked,'aria-label':choice.label});
 }));
 return [h('div',{class:'practice-top'},[
  button(icon('back',21),()=>s.popup='exit',{class:'practice-exit app-button','aria-label':'退出练习'}),
  h('div',{class:'practice-top-progress'},[h('span',{class:'practice-count'},'本课 '+progress.resolved+' / '+progress.total),h('div',{class:'practice-progress',role:'progressbar','aria-label':'本课进度','aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.round(progress.percent)},[h('span',{style:{width:progress.percent+'%'}})])])
 ]),h('section',{class:'practice-content',key:s.run.index},[
  h('div',{class:'practice-prompt-zone'},[progress.retrying?h('span',{class:'practice-retry'},[icon('review',14),'再练一次']):null,prompt]),
  h('div',{class:'practice-answer-zone'},[h('p',{class:'practice-instruction'},instruction),answer])
 ]),h('footer',{class:['practice-footer',s.checked?'has-feedback':'']},[
  s.checked?h('div',{class:['practice-feedback',skipped?'is-skipped':correct?'is-success':'is-error'],role:'status','aria-live':'polite'},[
   h('div',{class:'feedback-heading'},[icon(skipped?'review':correct?'check':'close',17),h('strong',skipped?'听力留待下次':correct?'答对了':'稍后再练一次'),!skipped?textButton('解析',()=>s.popup='explanation'):null,button(icon('flag',17),()=>{s.feedbackText='';s.feedbackMessage='';s.popup='feedback';},{class:'feedback-flag app-button','aria-label':'反馈题目问题'})]),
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
 const checkpoint=run.kind==='lesson'&&lessons.value.find(l=>l.id===run.lessonId)?.kind==='checkpoint';
 const title=placement?'找到你的学习起点':challenge?(result?.pass?'挑战通过':'挑战已完成'):checkpoint?(result?.pass?'检测通过':'再巩固一下'):'本课完成';
 return [h('section',{class:'learning-result'},[
  h('span',{class:'result-symbol'},icon('check',33)),h('h1',title),
  placement?h('p','建议从第 '+((state.value.recommended[run.bookId]||0)+1)+' 单元开始'):challenge&&!result?.pass?h('p','先巩固前面的词汇，再来挑战'):checkpoint&&!result?.pass?h('p','首次正确率达到 80% 可通过检测'):null,
  h('div',{class:'result-stat-grid'},[h('div',[h('strong',ratio+'%'),h('span','首次正确率')]),h('div',[h('strong',stats.corrected+' 题'),h('span','纠错完成')])]),
  stats.skipped?h('p',{class:'result-listening-note'},stats.skipped+' 道听力留待下次练习'):null
 ]),h('div',{class:'dashboard-bottom-action'},[primary(placement?'开始学习':challenge?'返回课程':'完成',()=>go(challenge?'courses':'home'))])];
}
function review(){
 const scope=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));
 const due=state.value.dueWords.filter(id=>scope.has(id)),learned=[...state.value.learned].filter(id=>scope.has(id)),display=due.length?due:learned;
 const weak=new Set(Object.values(state.value.skills).filter(row=>row.status==='weak'&&scope.has(row.wordId)).map(row=>row.wordId)),draft=s.drafts[book.value.id];
 return [dashboardHeader('复习'),
  h('div',{class:'review-scope',role:'group','aria-label':'复习范围'},[['all','全部词书'],['current','当前词书']].map(([key,label])=>button(label,()=>s.reviewScope=key,{class:['review-scope-button app-button',s.reviewScope===key?'is-selected':''],'aria-pressed':s.reviewScope===key}))),
  h('section',{class:'review-focus-card'},[
   h('div',{class:'review-focus-heading'},[h('div',[h('span',{class:'dashboard-eyebrow'},'待复习单词'),h('p',{class:'review-total'},[h('strong',String(due.length)),h('span',' 个')])]),h('span',{class:'review-focus-symbol'},icon('review',34))]),
   h('div',{class:'review-counts'},[h('span',['已练习 ',h('strong',String(learned.length)),' 词']),h('span',['待巩固 ',h('strong',String(weak.size)),' 词'])]),
   primary(draft?(draft.kind==='review'?'继续复习':'继续上次练习'):due.length?'开始复习':learned.length?'巩固已学单词':'去学第一课',()=>draft?resume():learned.length?startReview():go('home')),
   draft&&draft.kind!=='review'?h('p',{class:'review-pending-note'},'完成上次练习后，再开始复习。'):null
  ]),
  display.length?sectionTitle(due.length?'待复习单词':'已学单词',h('span',{class:'dashboard-meta'},display.length+' 词')):null,
  display.length?h('div',{class:'review-word-list'},display.map(id=>h('div',{class:'review-word'},[
   button(h('span',{class:'review-word-copy'},[h('span',{class:'review-word-title'},[h('strong',C.words[id].word),weak.has(id)?h('span',{class:'weak-word-label'},'待巩固'):null]),h('span',{class:'review-word-meaning'},C.words[id].meaning)]),()=>{s.wordId=id;s.popup='word';},{class:'review-word-detail app-button','aria-label':'查看'+C.words[id].word}),
   button(icon('audio',19),()=>say(C.words[id].word),{class:'word-audio-button app-button','aria-label':'朗读'+C.words[id].word})
  ]))):h('div',{class:'review-empty'},[h('span',{class:'review-empty-symbol'},icon('book',30)),h('p','完成一课后，在这里温习。')]),
  s.audioError?h('p',{class:'inline-warning'},s.audioError):null
 ];
}
function profile(){
 const completed=Object.keys(state.value.completed).length,activity=learningActivity(s.events,s.now);
 const milestones=[['第一小课',completed>=1,'book'],['温故知新',Object.values(state.value.runs).some(row=>row.complete&&row.kind==='review'),'review'],['三日坚持',state.value.streak>=3,'fire']];
 return [dashboardHeader('我的'),
  h('section',{class:'learner-identity'},[h('span',{class:'learner-avatar'},icon('user',30)),h('div',[h('h2','学习者'),h('p',book.value.name)]),!s.identity?.signedIn?h('a',{href:'/signin-with-chatgpt?return_to=/',target:'_top',class:'learner-login'},'登录'):null]),
  h('section',{class:'learner-stat-grid'},[[state.value.learned.size,'已练习单词'],[completed,'完成课程'],[state.value.streak,'连续天数']].map(([value,label])=>h('div',[h('strong',String(value)),h('span',label)]))),
  h('section',{class:'activity-card'},[sectionTitle('近7天',h('span',{class:'activity-total'},[h('strong',formatMinutes(activity.totalMinutes)),h('span',' 分钟')])),weekStrip(activity)]),
  h('section',{class:'goal-setting-card'},[sectionTitle('每日目标'),h('div',{class:'goal-options'},[5,10,15].map(n=>button(n+' 分钟',()=>setPreferences({goal:n}),{class:['goal-button app-button',state.value.goal===n?'is-selected':''],'aria-pressed':state.value.goal===n}))) ]),
  h('section',{class:'milestone-card'},[sectionTitle('学习里程碑'),h('div',{class:'milestone-list'},milestones.map(([label,earned,symbol])=>h('div',{class:['milestone',earned?'is-earned':''],'aria-label':label+(earned?'，已获得':'，未获得')},[h('span',{class:'milestone-symbol'},icon(earned?symbol:'lock',23)),h('span',label)])))]),
  h('div',{class:'learner-settings'},[h('div',{class:'experience-row'},[h('span',[icon('flag',18),'学习经验']),h('strong',state.value.xp+' XP')]),button(h('span',[icon('help',18),'关于词途']),()=>s.popup='about',{block:true,class:'about-row app-button'})]),
  s.syncError&&s.identity?.signedIn?h('p',{class:'inline-warning',role:'status'},'进度已暂存，稍后会自动保存。'):null
 ];
}
async function sendFeedback(){if(!s.feedbackText.trim())return;s.feedbackMessage='正在提交…';try{const res=await fetch('/api/feedback',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:uid(),qid:currentQ.value?.id||'',message:s.feedbackText})});const result=await res.json();if(!res.ok)throw new Error(result.error||'提交失败');s.feedbackMessage='反馈已保存。';s.feedbackText='';}catch(e){s.feedbackMessage=e.message+'；文字仍保留，可以重试。';}}
function popup(){
 if(s.popup)lastPopup=s.popup;const mode=s.popup||lastPopup;
 const q=currentQ.value;
 const titles={word:'词汇详情',feedback:'题目反馈',hint:'提示',explanation:'解析',exit:'先休息一下？',about:'关于词途'};
 let body;
 if(mode==='exit')body=h('div',{class:'exit-sheet'},[h('p','进度会自动保存，下次接着练。'),primary('继续练习',()=>s.popup=''),button('暂时退出',exitRun,{block:true,class:'exit-secondary app-button'})]);
 else if(mode==='hint'&&q)body=h('div',{class:'hint-sheet'},[
  q.skill==='meaning'?h('p',{class:'hint-example'},q.cloze.replace('____',q.word)):q.skill==='listening'?h('p','首字母 '+q.word[0].toUpperCase()+' · '+q.word.length+' 个字母'):h('p',q.translation),
  q.skill==='spelling'||q.skill==='context'?h('p',{class:'hint-letter'},'首字母 '+q.word[0].toUpperCase()):null,
  primary('继续作答',()=>s.popup='')
 ]);
 else if(mode==='explanation'&&q)body=h('div',{class:'explanation-sheet'},[
  h('h3',q.word),h('p',{class:'explanation-meaning'},q.meaning),
  h('p',{class:'explanation-sentence'},q.cloze.replace('____',q.word)),h('p',{class:'explanation-translation'},q.translation)
 ]);
 else if(mode==='word'&&s.wordId)body=h('div',{class:'word-detail'},[
  h('div',{class:'word-detail-title'},[h('h2',C.words[s.wordId].word),button(icon('audio'),()=>say(C.words[s.wordId].word),{'aria-label':'朗读单词'})]),h('p',C.words[s.wordId].meaning),
  h('div',{class:'skill-states'},SKILLS.map(skill=>{const r=state.value.skills[s.wordId+'|'+skill];return h('div',[h('span',SKILL_LABELS[skill]),h('strong',r?r.status==='fluent'?'较熟练':r.status==='weak'?'待巩固':'学习中':'待确认')]);})),
  ...C.words[s.wordId].contexts.map(ctx=>h('div',{class:'example'},[h('p',ctx.cloze.replace('____',C.words[s.wordId].word)),h('p',ctx.translation)]))
 ]);
 else if(mode==='feedback')body=h('div',{class:'feedback-form'},[h(Field,{modelValue:s.feedbackText,'onUpdate:modelValue':v=>s.feedbackText=v,type:'textarea',rows:4,maxlength:1000,placeholder:'描述题目问题',class:'feedback-input','aria-label':'反馈内容'}),primary('提交反馈',()=>void sendFeedback(),!s.feedbackText.trim()),h('p',{role:'status'},s.feedbackMessage)]);
 else body=h('div',{class:'about-copy'},[h('p','当前提供四级、六级课程，各 40 词；后续继续扩充。'),h('p','学习进度自动保存。登录后可在其他设备继续学习。'),h('p','听力朗读使用设备英语语音。')]);
 return h(Popup,{show:!!s.popup,'onUpdate:show':v=>{if(!v)s.popup='';},position:'bottom',round:true,duration:.18,role:'dialog','aria-modal':true,class:'app-popup',style:{width:'min(100%,480px)',left:0,right:0,margin:'auto',maxHeight:'85dvh'},'aria-label':titles[mode]||'详情'},()=>[
  h('div',{class:'sheet-grip','aria-hidden':'true'}),h('div',{class:'w2-sheet-head'},[h('h2',titles[mode]||'详情'),button(icon('close',20),()=>s.popup='',{class:'w2-back app-button','aria-label':'关闭'})]),body
 ]);
}
const screens={onboarding,home,library,courses,intro,exercise,summary,review,profile};
createApp({setup(){onMounted(initialize);return()=>h(ConfigProvider,{class:['w2-phone app-shell',s.view==='exercise'?'is-practicing':['home','courses','intro','summary','review','profile'].includes(s.view)?'is-dashboard':'']},()=>[
 s.view==='onboarding'?h('header',{class:'w2-top'},[h('div',{class:'w2-brand'},[h('span',{class:'w2-brand-mark'},[icon('book',16)]),'词途']),h('span',{class:'w2-streak'},[icon('fire',15),state.value.streak?'连续 '+state.value.streak+' 天':'今天开始'])]):null,
 !s.ready?h('main',{class:'w2-main loading-view'},[h('p','正在读取学习记录…')]):h('main',{class:['w2-main','view-'+s.view]},[s.localError?h('p',{class:'inline-warning'},s.localError):null,...screens[s.view]()]),
 s.ready&&['home','review','profile'].includes(s.view)?h('div',{class:'w2-navbar'},[h(Tabbar,{modelValue:{home:0,review:1,profile:2}[s.view],'onUpdate:modelValue':i=>go(['home','review','profile'][i]),fixed:false,border:false,safeAreaInsetBottom:true,'aria-label':'主导航'},()=>[['学习','home'],['复习','review'],['我的','user']].map(([name,key],i)=>h(TabbarItem,{name:i},{default:()=>name,icon:()=>icon(key,20)})))]):null,
 s.notice?h('div',{class:'app-toast',role:'status'},s.notice):null,popup()
 ]);}}).mount('#app');
