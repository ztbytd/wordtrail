// Small shared view helpers used across pages. Moved verbatim from app.mjs; dependencies arrive through ctx.
export function createComponents(ctx){
const {Button,Icon,Progress,h}=ctx;
const names={book:'description',home:'apps-o',review:'replay',user:'user-o',check:'success',back:'arrow-left',next:'arrow',close:'cross',audio:'volume-o',flag:'flag-o',calendar:'calendar-o',search:'search',hint:'bulb-o',cloud:'cloud-o',lock:'lock',course:'notes-o',edit:'edit',clock:'clock-o',fire:'fire-o',help:'question-o',report:'comment-o',download:'down',settings:'setting-o',star:'star-o',starred:'star'};
const icon=(name,size=18)=>h(Icon,{name:names[name]||name,size,class:'app-icon','aria-hidden':'true'});
function button(label,onClick,opts={}){return h(Button,{class:'app-button cursor-interaction',onClick,...opts},()=>label);}
const primary=(label,onClick,disabled=false)=>button(label,onClick,{type:'primary',block:true,disabled,class:'w2-primary app-button'});
const textButton=(label,onClick)=>button(label,onClick,{class:'w2-text-button app-button'});
const bar=(value)=>h(Progress,{percentage:Math.max(0,Math.min(100,value)),showPivot:false,strokeWidth:4,color:'var(--w2-blue)',trackColor:'var(--w2-track)'});
function cover(b,small=false){return h('div',{class:['w2-cover',b.color==='slate'?'w2-cover-six':'',small?'is-small':''],'aria-hidden':'true'},[h('span',{class:'w2-cover-label'},'CET'),h('span',{class:'w2-cover-number'},b.cover),h('span',{class:'w2-cover-bottom'},'词途')]);}
function dashboardHeader(title,back,side){return h('div',{class:'dashboard-header'},[
 h('div',{class:'dashboard-title'},[back?button(icon('back',21),back,{class:'dashboard-back app-button','aria-label':'返回'}):null,h('h1',title)]),side||null
 ]);}
function sectionTitle(title,action){return h('div',{class:'dashboard-section-title'},[h('h2',title),action||null]);}
function weekStrip(activity){return h('div',{class:'activity-week'},activity.days.map(day=>h('div',{class:['activity-day',day.today?'is-today':''],'aria-label':day.key+'，'+day.attempts+' 次练习'},[
 h('span',day.label),h('span',{class:['activity-mark',day.active?'is-active':'']},day.active?icon('check',16):h('span',{class:'activity-empty'},'—'))
 ])));}
function heading(title,back){return h('div',{class:'w2-library-head'},[back?button(icon('back'),back,{class:'w2-back app-button','aria-label':'返回'}):null,h('h1',title)]);}
return {names,icon,button,primary,textButton,bar,cover,dashboardHeader,sectionTitle,weekStrip,heading};
}
