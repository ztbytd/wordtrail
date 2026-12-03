// Course list page. T19: units fold into groups of ten (the current group opens
// by default), with "jump to current" and a search by unit name or word.
import {GROUP_SIZE,groupOf,unitGroups} from '../../shared/course-groups.mjs';
export function createCoursesPage(ctx){
const {C,Search,bar,book,button,canStart,cover,createRun,dashboardHeader,go,h,icon,lessons,openDictionary,openRedeem,progressCount,resume,s,startLesson,state,textButton,unitLocked}=ctx;
function courseRow(l){
 const draft=s.drafts[book.value.id],done=!!state.value.completed[l.id],available=canStart(l),continuing=draft?.kind==='lesson'&&draft.lessonId===l.id,blocked=!!draft&&!continuing,current=available&&!blocked&&(!done||continuing);
 return button(h('span',{class:'course-row-content'},[
  h('span',{class:['course-node',done?'is-done':current?'is-current':'']},icon(done?'check':current?'course':'lock',18)),
  h('span',{class:'course-row-copy'},[h('strong',l.title),h('span',(l.kind==='new'?l.words.length+' 个词汇':'复习与检测')+' · '+l.minutes+' 分钟')]),
  h('span',{class:['course-row-status',done?'is-done':'']},!available?'待解锁':continuing?'继续':blocked?(done?'稍后复习':'稍后学习'):done?'复习':'开始')
 ]),()=>startLesson(l),{block:true,disabled:!available||blocked,class:['course-row app-button',current?'is-current':'',done?'is-done':''],'aria-label':l.title});
}
// The unit of the first lesson that can be started and is not done yet.
function currentUnit(){
 const l=lessons.value.find(l=>!state.value.completed[l.id]&&canStart(l));
 return l?l.unitIndex:Math.min(state.value.unlocked[book.value.id]||0,book.value.units.length-1);
}
function unitSection(unit,index,draft){
 const unitLessons=lessons.value.filter(l=>l.unitIndex===index),done=unitLessons.filter(l=>state.value.completed[l.id]).length,locked=index>(state.value.unlocked[book.value.id]||0),gated=!!unitLocked?.(book.value.id,index);
 return h('section',{class:'course-unit',id:'course-unit-'+index,role:'region','aria-label':unit.name+'课程'},[
  h('div',{class:'course-unit-header'},[h('span',{class:['unit-number',locked?'is-locked':'']},String(index+1)),h('div',{class:'course-unit-title'},[h('h2',unit.name),h('p',done+' / '+unitLessons.length+' 课 · '+unit.words.length+' 个单词')]),gated?button('兑换码解锁',()=>openRedeem?.(),{size:'small',class:'unit-challenge app-button'}):locked&&!draft?button('挑战进入',()=>createRun({kind:'challenge',unitIndex:index}),{size:'small',class:'unit-challenge app-button'}):null]),
  h('div',{class:'course-unit-list'},unitLessons.map(courseRow))
 ]);
}
function openGroups(current){return s.courseOpen[book.value.id]||[groupOf(current)];}
function toggleGroup(g,current){const open=openGroups(current);s.courseOpen={...s.courseOpen,[book.value.id]:open.includes(g)?open.filter(x=>x!==g):[...open,g]};}
function jumpToCurrent(){
 const current=currentUnit(),g=groupOf(current),open=openGroups(current);
 s.courseQuery='';if(!open.includes(g))s.courseOpen={...s.courseOpen,[book.value.id]:[...open,g]};
 requestAnimationFrame(()=>document.getElementById('course-unit-'+current)?.scrollIntoView({block:'start',behavior:'smooth'}));
}
function groupedUnits(draft){
 const current=currentUnit(),query=s.courseQuery||'';
 const groups=unitGroups(book.value,{current,open:openGroups(current),query,wordOf:id=>C.words[id]?.word??C.optionGlosses?.[id]?.word});
 return [
  h('div',{class:'course-tools'},[
   h('label',{for:'course-search',class:'sr-only'},'查找单元或单词'),
   h(Search,{id:'course-search',modelValue:query,'onUpdate:modelValue':value=>s.courseQuery=value,clearable:true,placeholder:'查找单元或单词',class:'w2-search course-search','aria-label':'查找单元或单词'}),
   textButton('跳到当前',jumpToCurrent)
  ]),
  groups.length?null:h('p',{class:'course-empty',role:'status'},'没有找到匹配的单元'),
  ...groups.map(g=>{
   const unitLessons=lessons.value.filter(l=>l.unitIndex>=g.first&&l.unitIndex<=g.last),done=unitLessons.filter(l=>state.value.completed[l.id]).length;
   return h('section',{class:['course-group',g.current?'is-current':''],key:'group-'+g.index},[
    button(h('span',{class:'course-group-head'},[
     h('span',[h('strong','第 '+(g.first+1)+'–'+(g.last+1)+' 单元'),g.current?h('small',' · 当前'):null]),
     h('small',(query?g.count+' 个匹配 · ':'')+done+' / '+unitLessons.length+' 课'),
     icon(g.open?'back':'next',16)
    ]),()=>{if(!query)toggleGroup(g.index,current);},{class:'course-group-toggle app-button','aria-expanded':g.open,'aria-controls':'course-group-'+g.index}),
    g.open?h('div',{class:'course-group-body',id:'course-group-'+g.index},g.units.map(({unit,index})=>unitSection(unit,index,draft))):null
   ]);
  })
 ];
}
function courses(){
 const draft=s.drafts[book.value.id],many=book.value.units.length>GROUP_SIZE;
 return [dashboardHeader('课程',()=>go('home')),
  h('section',{class:'course-book-summary'},[cover(book.value,true),h('div',[h('h2',book.value.name),h('p','已完成 '+progressCount.value+' / '+lessons.value.length+' 课'),bar(progressCount.value/lessons.value.length*100)]),openDictionary?textButton('查词',openDictionary):null]),
  draft&&draft.kind!=='lesson'?h('section',{class:'course-pending-practice'},[h('span','上次练习还没结束'),button('继续练习',resume,{size:'small',type:'primary',class:'app-button'})]):null,
  ...(many?groupedUnits(draft):book.value.units.map((unit,index)=>unitSection(unit,index,draft))),
  !draft?textButton('重新摸底',()=>createRun({kind:'placement'})):null
 ];
}
return {courseRow,courses,currentUnit};
}
