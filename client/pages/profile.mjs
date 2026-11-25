// Profile page. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {formatMinutes,learningActivity} from '../../shared/activity.mjs';
export function createProfilePage(ctx){
const {book,button,h,icon,localAuth,logout,openAuth,openPopup,s,sectionTitle,setPreferences,state,weekStrip}=ctx;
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
return {profile};
}
