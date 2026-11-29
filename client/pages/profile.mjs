// Profile page. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {formatMinutes,learningActivity} from '../../shared/activity.mjs';
import {NEW_WORD_GOALS,REVIEW_LIMITS,goalForNewWords,dayKey,isDay} from '../../shared/core.mjs';
export function createProfilePage(ctx){
const {C,book,button,h,icon,localAuth,logout,openAuth,openDevices,openMetrics,openPasswordForm,openPopup,openRedeem,resendVerification,s,sectionTitle,setPreferences,state,textButton,weekStrip}=ctx;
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
  h('section',{class:'learner-identity'},[h('span',{class:'learner-avatar'},icon('user',30)),h('div',[h('h2','学习者'),h('p',localAuth&&s.identity?.email?s.identity.email:s.identity?.signedIn?book.value.name:'登录后可在其他设备同步进度')]),!s.identity?.signedIn?(localAuth?button('登录',()=>openAuth(),{class:'learner-login app-button'}):h('a',{href:'/signin-with-chatgpt?return_to=/',target:'_top',class:'learner-login'},'登录')):null]),
  h('section',{class:'learner-stat-grid'},[[state.value.learned.size,'已练习单词'],[completed,'完成课程'],[state.value.streak,'连续天数']].map(([value,label])=>h('div',[h('strong',String(value)),h('span',label)]))),
  h('section',{class:'activity-card'},[sectionTitle('近7天',h('span',{class:'activity-total'},[h('strong',formatMinutes(activity.totalMinutes)),h('span',' 分钟')])),weekStrip(activity)]),
  h('section',{class:'goal-setting-card'},[sectionTitle('每日新词'),h('div',{class:'goal-options'},NEW_WORD_GOALS.map(n=>button(n+' 个',()=>setPreferences({newWords:n,goal:goalForNewWords(n)}),{class:['goal-button app-button',state.value.newWords===n?'is-selected':''],'aria-pressed':state.value.newWords===n}))) ]),
  h('section',{class:'goal-setting-card review-limit-card'},[sectionTitle('每日复习上限'),h('div',{class:'goal-options'},REVIEW_LIMITS.map(n=>button(String(n),()=>setPreferences({reviewLimit:n}),{class:['goal-button app-button',state.value.reviewLimit===n?'is-selected':''],'aria-pressed':state.value.reviewLimit===n,'aria-label':'每天最多复习 '+n+' 个单词'}))),h('p',{class:'setting-note'},'超出上限的到期单词顺延到之后几天，逾期最久的先复习。')]),
  h('section',{class:'goal-setting-card exam-date-card'},[sectionTitle('考试日期'),h('div',{class:'exam-date-row'},[h('label',{for:'exam-date',class:'sr-only'},'考试日期'),h('input',{id:'exam-date',type:'date',class:'exam-date-input',value:state.value.examDate,min:dayKey(s.now),onChange:event=>{const v=event?.target?.value??'';if(v===''||isDay(v))setPreferences({examDate:v});}}),state.value.examDate?textButton('清除',()=>setPreferences({examDate:''})):null]),h('p',{class:'setting-note'},state.value.examDate?'首页会显示距考试的天数。':'设置后首页会显示倒计时。')]),
  h('section',{class:'goal-setting-card theme-setting-card'},[sectionTitle('外观'),h('div',{class:'goal-options'},[['system','跟随系统'],['light','浅色'],['dark','深色']].map(([value,label])=>button(label,()=>setPreferences({theme:value}),{class:['goal-button app-button',state.value.theme===value?'is-selected':''],'aria-pressed':state.value.theme===value})))]),
  accountCard(),
  entitlementCard(),
  h('section',{class:'milestone-card'},[sectionTitle('学习里程碑'),h('div',{class:'milestone-list'},milestones.map(([label,earned,symbol])=>h('div',{class:['milestone',earned?'is-earned':''],'aria-label':label+(earned?'，已获得':'，未获得')},[h('span',{class:'milestone-symbol'},icon(earned?symbol:'lock',23)),h('span',label)])))]),
  h('div',{class:'learner-settings'},[h('div',{class:'experience-row'},[h('span',[icon('flag',18),'学习经验']),h('strong',state.value.xp+' XP')]),button(h('span',[icon('help',18),'关于词途']),()=>openPopup('about'),{block:true,class:'about-row app-button'}),localAuth&&s.identity?.signedIn?button('退出登录',()=>void logout(),{block:true,loading:s.authBusy,disabled:s.authBusy,class:'about-row account-logout app-button'}):null]),
  localAuth&&s.accountError?h('p',{class:'inline-warning',role:'alert'},s.accountError):null,
  s.syncError&&s.identity?.signedIn?h('p',{class:'inline-warning',role:'status'},s.localError?'云端暂未连接，离线保存也暂不可用。':'进度已暂存，联网后自动保存。'):null
 ];
}
return {profile};
}
