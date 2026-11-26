// Home page. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {formatMinutes,learningActivity} from '../../shared/activity.mjs';
import {dailyPlan,formatDay} from '../../shared/plan.mjs';
export function createHomePage(ctx){
const {activeLesson,bar,book,button,cover,dashboardHeader,go,h,icon,lessons,openLibrary,primary,progressCount,resume,s,sectionTitle,startLesson,state,textButton,weekStrip}=ctx;
function home(){
 const b=book.value,draft=s.drafts[b.id],plan=dailyPlan(b,state.value,s.now),goalPercent=Math.min(100,plan.newDone/plan.perDay*100);
 const planLine=plan.left?'新词 '+plan.newWords+' 个 · 复习 '+plan.review+' 个 · 约 '+plan.minutes+' 分钟':'复习 '+plan.review+' 个 · 约 '+plan.minutes+' 分钟';
 const paceLine=plan.finishDate?'按当前速度，预计 '+formatDay(plan.finishDate,plan.today)+' 学完本书':'本书单词已全部学过';
 const examLine=plan.examDays==null?null:plan.examDays>0?'距考试 '+plan.examDays+' 天'+(plan.finishesBeforeExam===false?'，按当前速度考前学不完':''):plan.examDays===0?'今天考试，加油':null;
 const l=(draft?.lessonId&&lessons.value.find(x=>x.id===draft.lessonId))||activeLesson.value;
 const allDone=progressCount.value===lessons.value.length;
 const activity=learningActivity(s.events,s.now);
 const taskTitle=draft?(draft.kind==='review'?'巩固已学单词':draft.kind==='placement'?'学习起点摸底':draft.kind==='challenge'?'单元挑战':l.title):allDone?'复习已学内容':l.title;
 const taskMeta=draft?'已保存至第 '+(draft.index+1)+' 题':allDone?'继续巩固已学单词':l.unitName+' · 约 '+l.minutes+' 分钟';
 return [dashboardHeader('词途',null,h('span',{class:'dashboard-streak'},[icon('fire',15),state.value.streak+' 天'])),
  h('section',{class:'daily-goal-card'},[
   h('div',{class:'daily-goal-ring',role:'progressbar','aria-label':'今日新词进度','aria-valuenow':Math.round(goalPercent),'aria-valuemin':0,'aria-valuemax':100,style:{'--goal-progress':goalPercent+'%'}},[h('span',Math.min(plan.newDone,plan.perDay)+'/'+plan.perDay)]),
   h('div',{class:'daily-goal-copy'},[h('h2','今日计划'),h('p',{class:'daily-plan-line'},planLine),h('p',{class:'daily-plan-pace'},paceLine),examLine?h('p',{class:'daily-plan-exam'},examLine):null]),textButton('调整',()=>go('profile'))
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
return {home};
}
