// Onboarding and word book library pages. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {NEW_WORD_GOALS} from '../../shared/core.mjs';
export function createLibraryPages(ctx){
const {C,Search,book,button,chooseBook,cover,go,h,icon,localAuth,openAuth,primary,s,startDirect,startPlacement,state,textButton}=ctx;
function bookGroupRows(books,selected,onSelect){
 const groups=[...new Set(books.map(b=>b.category))];
 return groups.map(category=>h('section',{class:'book-group'},[
  h('div',{class:'book-group-heading'},[h('h2',category),h('span',books.filter(b=>b.category===category).length+' 本')]),
  h('div',{class:'book-group-list',role:'radiogroup','aria-label':category+'词书'},books.filter(b=>b.category===category).map((b,index,list)=>{
   const ids=b.units.flatMap(u=>u.words),learned=ids.filter(id=>state.value.learned.has(id)).length,chosen=selected===b.id;
   return button(h('span',{class:'book-entry-content'},[
    h('span',{class:'book-entry-main'},[cover(b,true),h('span',{class:'book-entry-copy'},[h('strong',b.name),h('span',{class:'book-entry-description'},b.description)]),h('span',{class:['book-entry-check',chosen?'is-chosen':''],'aria-hidden':'true'},chosen?icon('check',14):null)]),
    h('span',{class:'book-entry-progress'},[h('span',['已练习 ',h('strong',String(learned)),h('span',' / '+ids.length+' 词')]),h('span',{class:'book-entry-track','aria-hidden':'true'},[h('span',{style:{width:learned/ids.length*100+'%'}})])])
   ]),()=>onSelect(b.id),{block:true,role:'radio',tabindex:chosen||(!list.some(item=>item.id===selected)&&index===0)?0:-1,'aria-checked':chosen,'aria-label':'选择'+b.name,onKeydown:event=>{
    const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];
    if(step===undefined&&!['Home','End'].includes(event.key))return;event.preventDefault();
    const next=event.key==='Home'?0:event.key==='End'?list.length-1:(index+step+list.length)%list.length;
    onSelect(list[next].id);event.currentTarget.parentElement.querySelectorAll('[role="radio"]')[next]?.focus();
   },class:['book-entry app-button',chosen?'is-selected':'']});
  }))
 ]));
}
function library(){
 const query=s.query.trim().toLowerCase().replace(/[\s-]/g,'');
 const books=C.books.filter(b=>[b.name,b.code,b.category,b.description].join(' ').toLowerCase().replace(/[\s-]/g,'').includes(query));
 const selected=C.books.find(b=>b.id===s.libraryChoice)||book.value;
 return [h('div',{class:'book-library-top'},[button(icon('back',21),()=>go(s.libraryFrom),{class:'library-back app-button','aria-label':'返回'}),h('h1','选择词书'),h('span',{class:'library-top-spacer','aria-hidden':'true'})]),
  h('label',{for:'book-search',class:'sr-only'},'搜索词书'),h(Search,{id:'book-search',modelValue:s.query,'onUpdate:modelValue':v=>s.query=v,clearable:true,placeholder:'搜索词书',class:'w2-search book-library-search','aria-label':'搜索词书'}),
  ...bookGroupRows(books,s.libraryChoice,id=>s.libraryChoice=id),
  !books.length?h('div',{class:'w2-library-empty'},[icon('search',24),h('h2','没有找到这本词书'),textButton('清空搜索',()=>s.query='')]):null,
  h('div',{class:'book-library-footer'},[primary('使用'+selected.name,()=>chooseBook(s.libraryChoice))])
 ];
}
function onboarding(){return [
 h('div',{class:'welcome-copy'},[h('h1','选择词书')]),...bookGroupRows(C.books,s.bookChoice,id=>s.bookChoice=id),
 h('div',{class:'w2-section-head'},[h('h2','每日新词')]),
 h('div',{class:'goal-options'},NEW_WORD_GOALS.map(n=>button(n+' 个',()=>s.goalChoice=n,{class:['goal-button app-button',s.goalChoice===n?'is-selected':''],'aria-pressed':s.goalChoice===n}))),
 h('div',{class:'bottom-actions'},[primary('摸底找起点',startPlacement),button('直接开始学习',startDirect,{block:true}),localAuth?textButton('已有账户？登录',()=>openAuth()):null])
 ];}
return {bookGroupRows,library,onboarding};
}
