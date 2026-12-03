// Review page. Moved verbatim from app.mjs; dependencies arrive through ctx.
export function createReviewPage(ctx){
const {C,Search,book,bookmarkButton,button,dashboardHeader,go,h,icon,openPopup,primary,resume,s,say,sectionTitle,startFocus,startReview,state,textButton}=ctx;
function review(){
 const scope=new Set(s.reviewScope==='current'?book.value.units.flatMap(u=>u.words):Object.keys(C.words));
 const due=state.value.dueWords.filter(id=>scope.has(id)),learned=[...state.value.learned].filter(id=>scope.has(id));
 const weak=new Set(state.value.weakWords.filter(id=>scope.has(id))),marked=state.value.bookmarks.filter(id=>scope.has(id)),draft=s.drafts[book.value.id];
 const query=s.reviewQuery.trim().toLowerCase(),dueSet=new Set(due),display=(s.reviewFilter==='bookmarked'?marked:learned).filter(id=>(s.reviewFilter==='due'?dueSet.has(id):s.reviewFilter==='weak'?weak.has(id):true)&&(!query||[C.words[id].word,C.words[id].meaning].join(' ').toLowerCase().includes(query))).sort((a,b)=>Number(dueSet.has(b))-Number(dueSet.has(a))||C.words[a].word.localeCompare(C.words[b].word));
 return [dashboardHeader('复习'),
  h('div',{class:'review-scope',role:'group','aria-label':'复习范围'},[['all','全部词书'],['current','当前词书']].map(([key,label])=>button(label,()=>s.reviewScope=key,{class:['review-scope-button app-button',s.reviewScope===key?'is-selected':''],'aria-pressed':s.reviewScope===key}))),
  h('section',{class:'review-focus-card'},[
   h('div',{class:'review-focus-heading'},[h('div',[h('span',{class:'dashboard-eyebrow'},'待复习单词'),h('p',{class:'review-total'},[h('strong',String(due.length)),h('span',' 个')])]),h('span',{class:'review-focus-symbol','aria-hidden':'true'},icon('review',22))]),
   h('div',{class:'review-counts'},[h('span',['已练习 ',h('strong',String(learned.length)),' 词']),h('span',['待巩固 ',h('strong',String(weak.size)),' 词']),h('span',['收藏 ',h('strong',String(marked.length)),' 词'])]),
   primary(draft?(draft.kind==='review'?'继续复习':'继续上次练习'):due.length?'开始复习':learned.length?'巩固已学单词':'去学第一课',()=>draft?resume():learned.length?startReview():go('home')),
   draft&&draft.kind!=='review'?h('p',{class:'review-pending-note'},'完成上次练习后，再开始复习。'):null
  ]),
  learned.length||marked.length?sectionTitle('已学单词',h('span',{class:'dashboard-meta'},learned.length+' 词')):null,
  learned.length||marked.length?h('div',{class:'review-list-tools'},[
   h('label',{for:'review-search',class:'sr-only'},'查找已学单词'),h(Search,{id:'review-search',modelValue:s.reviewQuery,'onUpdate:modelValue':value=>s.reviewQuery=value,clearable:true,placeholder:'查找单词或释义',class:'w2-search review-search','aria-label':'查找已学单词'}),
   h('div',{class:'review-filters',role:'group','aria-label':'单词状态'},[['all','全部'],['due','到期'],['weak','错词本'],['bookmarked','收藏']].map(([key,label])=>button(label,()=>s.reviewFilter=key,{class:['review-filter app-button',s.reviewFilter===key?'is-selected':''],'aria-pressed':s.reviewFilter===key})))
  ]):null,
  ['weak','bookmarked'].includes(s.reviewFilter)&&display.length?h('div',{class:'focus-practice'},[h('span',(s.reviewFilter==='weak'?'错词本 ':'收藏 ')+display.length+' 词 · 每次练 5 个'),textButton('专项练习',()=>startFocus(display))]):null,
  display.length?h('div',{class:'review-word-list'},display.map(id=>h('div',{class:'review-word'},[
   button(h('span',{class:'review-word-copy'},[h('span',{class:'review-word-title'},[h('strong',C.words[id].word),weak.has(id)?h('span',{class:'weak-word-label'},'待巩固'):null]),h('span',{class:'review-word-meaning'},C.words[id].meaning)]),()=>{s.wordId=id;openPopup('word');},{class:'review-word-detail app-button','aria-label':'查看'+C.words[id].word}),
   bookmarkButton(id,19),
   button(icon('audio',19),()=>say(C.words[id].word),{class:'word-audio-button app-button','aria-label':'朗读'+C.words[id].word})
  ]))):h('div',{class:'review-empty'},[h('span',{class:'review-empty-symbol','aria-hidden':'true'},icon(learned.length?'search':'book',22)),h('p',learned.length?'没有符合条件的单词':'完成一课后，在这里温习。'),learned.length?textButton('查看全部',()=>{s.reviewQuery='';s.reviewFilter='all';}):null]),
  s.audioError?h('p',{class:'inline-warning'},s.audioError):null
 ];
}
return {review};
}
