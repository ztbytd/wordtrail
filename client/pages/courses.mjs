// Course list page. Moved verbatim from app.mjs; dependencies arrive through ctx.
export function createCoursesPage(ctx){
const {bar,book,button,canStart,cover,createRun,dashboardHeader,go,h,icon,lessons,progressCount,resume,s,startLesson,state,textButton}=ctx;
function courseRow(l){
 const draft=s.drafts[book.value.id],done=!!state.value.completed[l.id],available=canStart(l),continuing=draft?.kind==='lesson'&&draft.lessonId===l.id,blocked=!!draft&&!continuing,current=available&&!blocked&&(!done||continuing);
 return button(h('span',{class:'course-row-content'},[
  h('span',{class:['course-node',done?'is-done':current?'is-current':'']},icon(done?'check':current?'course':'lock',18)),
  h('span',{class:'course-row-copy'},[h('strong',l.title),h('span',(l.kind==='new'?'5 个单词':'复习与检测')+' · '+l.minutes+' 分钟')]),
  h('span',{class:['course-row-status',done?'is-done':'']},!available?'待解锁':continuing?'继续':blocked?(done?'稍后复习':'稍后学习'):done?'复习':'开始')
 ]),()=>startLesson(l),{block:true,disabled:!available||blocked,class:['course-row app-button',current?'is-current':'',done?'is-done':''],'aria-label':l.title});
}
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
return {courseRow,courses};
}
