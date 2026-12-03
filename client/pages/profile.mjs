// Profile page. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {formatMinutes,learningActivity} from '../../shared/activity.mjs';
import {NEW_WORD_GOALS,REVIEW_LIMITS,NEW_WORD_GOAL_MIN,NEW_WORD_GOAL_MAX,REVIEW_LIMIT_MIN,REVIEW_LIMIT_MAX,isValidNewWordGoal,isValidReviewLimit,goalForNewWords,dayKey,isDay} from '../../shared/core.mjs';
export function calendarDateValue(date){
 if(!date||typeof date.getFullYear!=='function'||Number.isNaN(date.getTime()))return '';
 const value=[date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
 return isDay(value)?value:'';
}
function localDate(value){if(!isDay(value))return null;const [year,month,day]=value.split('-').map(Number);return new Date(year,month-1,day);}
export function createProfilePage(ctx){
const {C,Calendar,Stepper,book,button,closePopup,h,icon,localAuth,logout,openAuth,openDevices,openMetrics,openPasswordForm,openPopup,openRedeem,primary,resendVerification,s,sectionTitle,setPreferences,state,textButton,weekStrip}=ctx;
Object.assign(s,{countSettingType:'newWords',countSettingValue:20,countSettingError:'',examDateChoice:null,examDateMin:null,examDateMax:null});
function openCountSetting(kind){
 s.countSettingType=kind;s.countSettingValue=state.value[kind];s.countSettingError='';openPopup('study-goal');
}
function countSettingTitle(){return s.countSettingType==='reviewLimit'?'每日复习上限':'每日新词';}
function studyGoalSheet(){
 const reviewing=s.countSettingType==='reviewLimit',options=reviewing?REVIEW_LIMITS:NEW_WORD_GOALS,min=reviewing?REVIEW_LIMIT_MIN:NEW_WORD_GOAL_MIN,max=reviewing?REVIEW_LIMIT_MAX:NEW_WORD_GOAL_MAX;
 const choose=value=>{s.countSettingValue=value;s.countSettingError='';};
 const save=()=>{const raw=s.countSettingValue,value=typeof raw==='string'&&!raw.trim()?NaN:Number(raw);if(!(reviewing?isValidReviewLimit(value):isValidNewWordGoal(value))){s.countSettingError='请输入'+min+'–'+max+'之间的整数';return;}setPreferences(reviewing?{reviewLimit:value}:{newWords:value,goal:goalForNewWords(value)});closePopup();};
 return h('div',{class:'study-goal-sheet'},[
  h('div',{class:'study-goal-presets',style:{gridTemplateColumns:'repeat('+options.length+',minmax(0,1fr))'},role:'group','aria-label':'快捷选择'},options.map(value=>button(value+' 个',()=>choose(value),{class:['study-preset app-button',Number(s.countSettingValue)===value?'is-selected':''],'aria-pressed':Number(s.countSettingValue)===value}))),
  h('div',{class:'study-custom-row'},[h('label',{id:'study-count-label'},'自定义'),h(Stepper,{modelValue:s.countSettingValue,'onUpdate:modelValue':choose,min,max,step:1,integer:true,allowEmpty:true,disableInput:false,inputWidth:'64px',buttonSize:'36px',name:'study-count','aria-labelledby':'study-count-label','aria-label':countSettingTitle(),class:'study-count-stepper'})]),
  h('p',{class:'setting-note'},min+'–'+max+' 个／天'),
  s.countSettingError?h('p',{class:'study-setting-error',role:'alert'},s.countSettingError):null,
  primary('保存',save)
 ]);
}
function openExamDate(){
 const today=localDate(dayKey(s.now)),max=new Date(Math.min(today.getFullYear()+10,2099),11,31),current=localDate(state.value.examDate)||today;
 s.examDateMin=today;s.examDateMax=max;s.examDateChoice=current<today?today:current>max?max:current;openPopup('exam-date');
}
function examDateSheet(){
 return h('div',{class:'exam-calendar-sheet'},[h(Calendar,{poppable:false,showTitle:false,showSubtitle:true,switchMode:'year-month',type:'single',defaultDate:s.examDateChoice,minDate:s.examDateMin,maxDate:s.examDateMax,showConfirm:true,confirmText:'保存日期',rowHeight:44,showMark:false,onConfirm:date=>{const value=calendarDateValue(date);if(value){setPreferences({examDate:value});closePopup();}},class:'exam-calendar'})]);
}
function settingRow(label,value,onClick,extra={}){return button(h('span',{class:'study-setting-row-content'},[h('span',label),h('span',{class:'study-setting-value'},[h('span',value),icon('next',15)])]),onClick,{block:true,class:'study-setting-row app-button','aria-label':label+'，'+value,...extra});}
// T23/T24: unlocked books with their end date, the redeem entry, and (for administrators) the data page.
function entitlementCard(){
 if(!localAuth||!s.identity?.signedIn)return null;
 const rows=(s.identity.entitlements||[]).map(item=>h('p',{class:'setting-note',key:item.bookId+item.grantedAt},(C.books.find(b=>b.id===item.bookId)?.name||item.bookId)+(item.expiresAt?' · 有效期至 '+new Date(item.expiresAt).toLocaleDateString('zh-CN'):' · 长期有效')));
 return h('section',{class:'goal-setting-card entitlement-card'},[
  sectionTitle('词书权益'),...rows,
  button('兑换码',()=>openRedeem(),{block:true,class:'about-row account-redeem app-button'}),
  s.identity.role==='admin'?button('数据',()=>void openMetrics(),{block:true,class:'about-row account-metrics app-button'}):null
 ]);
}
// T20: verification status, password change and signed-in devices for local accounts.
function accountCard(){
 if(!localAuth||!s.identity?.signedIn)return null;
 const verified=!!s.identity.emailVerified;
 return h('section',{class:'goal-setting-card account-card'},[
  sectionTitle('账户安全'),
  h('div',{class:'account-email-row'},[h('span',{class:['account-badge',verified?'is-verified':'is-unverified']},verified?'邮箱已验证':'邮箱未验证'),verified?null:textButton('发送验证邮件',()=>void resendVerification())]),
  verified?null:h('p',{class:'setting-note'},'验证后可以用邮件找回密码；不验证也不影响学习。'),
  button('修改密码',()=>openPasswordForm(),{block:true,class:'about-row account-password app-button'}),
  button('登录设备',()=>void openDevices(),{block:true,class:'about-row account-devices app-button'})
 ]);
}
function profile(){
 const completed=Object.keys(state.value.completed).length,activity=learningActivity(s.events,s.now);
 const milestones=[['第一小课',completed>=1,'book'],['温故知新',Object.values(state.value.runs).some(row=>row.complete&&row.kind==='review'),'review'],['三日坚持',state.value.streak>=3,'fire']];
 return [h('h1',{class:'sr-only'},'我的'),
  h('section',{class:['learner-identity',!s.identity?.signedIn?'is-guest':'']},[h('span',{class:'learner-avatar'},icon('user',30)),h('div',[h('h2',s.identity?.signedIn?'学习者':'未登录'),h('p',localAuth&&s.identity?.email?s.identity.email:s.identity?.signedIn?book.value.name:s.storageUnavailable||s.localSaveUnavailable?'当前设备无法保存进度，登录后可存到账号。':'进度只在这台设备，登录后可换设备继续。')]),!s.identity?.signedIn?(localAuth?button('登录保存',()=>openAuth(),{class:'learner-login app-button'}):h('a',{href:'/signin-with-chatgpt?return_to=/',target:'_top',class:'learner-login'},'登录')):null]),
  h('section',{class:'learner-stat-grid'},[[state.value.learned.size,'已练习单词'],[completed,'完成课程'],[state.value.streak,'连续天数']].map(([value,label])=>h('div',[h('strong',String(value)),h('span',label)]))),
  h('section',{class:'activity-card'},[sectionTitle('近7天',h('span',{class:'activity-total'},[h('strong',formatMinutes(activity.totalMinutes)),h('span',' 分钟')])),weekStrip(activity)]),
  h('section',{class:'goal-setting-card study-plan-card'},[sectionTitle('学习计划'),settingRow('每日新词',state.value.newWords+' 个',()=>openCountSetting('newWords')),settingRow('每日复习上限',state.value.reviewLimit+' 个',()=>openCountSetting('reviewLimit')),h('p',{class:'setting-note'},'超出复习上限的单词会顺延。')]),
  h('section',{class:'goal-setting-card exam-date-card'},[sectionTitle('考试日期'),h('div',{class:'exam-date-row'},[button(h('span',{class:'exam-date-content'},[h('span',{class:'exam-date-value'},[icon('calendar',18),h('span',state.value.examDate?state.value.examDate.replace(/-/g,'／'):'选择日期')]),icon('next',15)]),openExamDate,{block:true,class:'study-setting-row exam-date-picker app-button','aria-label':'考试日期，'+(state.value.examDate||'选择日期')}),state.value.examDate?textButton('清除',()=>setPreferences({examDate:''})):null]),h('p',{class:'setting-note'},'首页显示考试倒计时。')]),
  h('section',{class:'goal-setting-card theme-setting-card'},[sectionTitle('外观'),h('div',{class:'goal-options'},[['system','跟随系统'],['light','浅色'],['dark','深色']].map(([value,label])=>button(label,()=>setPreferences({theme:value}),{class:['goal-button app-button',state.value.theme===value?'is-selected':''],'aria-pressed':state.value.theme===value})))]),
  accountCard(),
  entitlementCard(),
  h('section',{class:'milestone-card'},[sectionTitle('学习里程碑'),h('div',{class:'milestone-list'},milestones.map(([label,earned,symbol])=>h('div',{class:['milestone',earned?'is-earned':''],'aria-label':label+(earned?'，已获得':'，未获得')},[h('span',{class:'milestone-symbol'},icon(earned?symbol:'lock',23)),h('span',label)])))]),
  h('div',{class:'learner-settings'},[h('div',{class:'experience-row'},[h('span',[icon('flag',18),'学习经验']),h('strong',state.value.xp+' XP')]),button(h('span',[icon('help',18),'关于词途']),()=>openPopup('about'),{block:true,class:'about-row app-button'}),localAuth&&s.identity?.signedIn?button('退出登录',()=>void logout(),{block:true,loading:s.authBusy,disabled:s.authBusy,class:'about-row account-logout app-button'}):null]),
  localAuth&&s.accountError?h('p',{class:'inline-warning',role:'alert'},s.accountError):null,
  s.syncError&&s.identity?.signedIn?h('p',{class:'inline-warning',role:'status'},s.localError?'云端暂未连接，离线保存也暂不可用。':'进度已暂存，联网后自动保存。'):null
 ];
}
return {profile,studyGoalSheet,countSettingTitle,examDateSheet};
}
