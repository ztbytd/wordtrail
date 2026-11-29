// T22: administrator-only data page. The server refuses everyone else (403), so
// this page is a view onto /api/metrics and decides nothing itself.
export function createMetricsPage(ctx){
const {dashboardHeader,go,h,s,sectionTitle}=ctx;
const pct=value=>value==null?'—':Math.round(value*100)+'%';
const cell=(value,head=false)=>h(head?'th':'td',{style:{padding:'4px 8px',textAlign:head?'left':'right',whiteSpace:'nowrap'}},value);
const scroll=table=>h('div',{style:{overflowX:'auto'}},table);
function dailyTable(days){
 const heads=['日期','日活','新增','激活率','次日','7日','30日','课次','分钟','听辨跳过','复习完成'];
 return scroll(h('table',{class:'metrics-table'},[
  h('thead',h('tr',heads.map(label=>cell(label,true)))),
  h('tbody',days.map(day=>h('tr',{key:day.day},[cell(day.day,true),cell(String(day.dau)),cell(String(day.newUsers)),cell(pct(day.activationRate)),cell(pct(day.d1)),cell(pct(day.d7)),cell(pct(day.d30)),cell(String(day.lessons)),cell(String(Math.round(day.studyMinutes))),cell(pct(day.listeningSkipRate)),cell(pct(day.reviewCompletionRate))])))
 ]));
}
function questionTable(items,minimum){
 if(!items.length)return h('p',{class:'setting-note'},'还没有题目达到 '+minimum+' 次首答，暂无排名。');
 const heads=['题目','首答','首次正确率','平均秒数','常选错项'];
 return scroll(h('table',{class:'metrics-table'},[
  h('thead',h('tr',heads.map(label=>cell(label,true)))),
  h('tbody',items.map(item=>h('tr',{key:item.qid},[cell(item.qid,true),cell(String(item.firstAttempts)),cell(pct(item.firstCorrectRate)),cell(item.averageSeconds.toFixed(1)),cell(item.wrongOptions.map(row=>row.option+' '+pct(row.share)).join('，')||'—')])))
 ]));
}
function metrics(){
 const data=s.metrics;
 return [dashboardHeader('数据',()=>go('profile')),
  s.metricsError?h('p',{class:'inline-warning',role:'alert'},s.metricsError):null,
  s.metricsLoading&&!data?h('p',{role:'status'},'正在读取…'):null,
  data?h('section',{class:'goal-setting-card'},[sectionTitle('近 '+data.rangeDays+' 天'),data.days.length?dailyTable(data.days):h('p',{class:'setting-note'},'还没有汇总数据，每日任务运行后会出现在这里。')]):null,
  data?h('section',{class:'goal-setting-card'},[sectionTitle('首次正确率最低的题目'),questionTable(data.questions,data.minQuestionAttempts),h('p',{class:'setting-note'},'只统计每次练习中每题的第一次作答；统计不含任何账号信息。')]):null
 ];
}
return {metrics};
}
