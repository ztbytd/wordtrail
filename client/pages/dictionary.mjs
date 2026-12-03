// Search metadata first; load example/quiz payload only after a result is opened.
export function createDictionaryPage(ctx){
const {Search,book,button,dashboardHeader,go,h,openDictionaryWord,s,searchDictionary,textButton}=ctx;
 function dictionary(){return [dashboardHeader('查词',()=>go('courses')),
  h('label',{for:'dictionary-search',class:'sr-only'},'查找词汇'),
  h(Search,{id:'dictionary-search',modelValue:s.dictionaryQuery,'onUpdate:modelValue':value=>searchDictionary(value),clearable:true,placeholder:'单词、短语或中文释义',class:'w2-search','aria-label':'查找词汇'}),
  h('div',{class:'review-scope',role:'group','aria-label':'查词范围'},[['current',book.value.name],['all','全部词书']].map(([value,label])=>button(label,()=>{s.dictionaryScope=value;searchDictionary(s.dictionaryQuery);},{class:['review-scope-button app-button',s.dictionaryScope===value?'is-selected':''],'aria-pressed':s.dictionaryScope===value}))),
  s.dictionaryError?h('p',{role:'alert',class:'inline-warning'},s.dictionaryError):null,
  s.dictionaryLoading?h('p',{role:'status'},'正在查找…'):null,
  h('div',{class:'review-word-list'},s.dictionaryResults.map(entry=>button(h('span',{class:'review-word-copy'},[h('strong',entry.word),h('span',{class:'review-word-meaning'},entry.meaning)]),()=>openDictionaryWord(entry.id),{class:'review-word-detail review-word app-button','aria-label':'查看'+entry.word}))),
  !s.dictionaryLoading&&!s.dictionaryError&&!s.dictionaryResults.length?h('p',{class:'course-empty',role:'status'},s.dictionaryQuery.trim()?'没有找到匹配词汇':'输入单词、短语或中文释义'):null,
  s.dictionaryMore?textButton('加载更多',()=>searchDictionary(s.dictionaryQuery,true)):null
 ];}
return {dictionary};
}
