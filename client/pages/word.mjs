// T18 word detail sheet: phonetics, every sense with examples (each can be read
// aloud), collocations, forms, and the learner's record for each skill.
import {wordDetail} from '../../shared/word-detail.mjs';
import {pronunciationText} from '../../shared/pronunciation.mjs';
export function createWordPage(ctx){
const {C,book,bookmarkButton,button,createRun,h,icon,primary,resume,s,say,sectionTitle,state}=ctx;
function wordSheet(wordId){
 const d=wordDetail(C,state.value,wordId,s.now);if(!d)return null;
 const phonetics=Object.entries(d.phonetic||{}).map(([k,v])=>h('span',{class:'word-phonetic'},(k==='uk'?'英 ':'美 ')+v));
 const extra=[d.forms.length?'变形：'+d.forms.join('、'):'',d.variants.length?'也写作：'+d.variants.join('、'):''].filter(Boolean).join('　');
 return h('div',{class:'word-detail'},[
  h('div',{class:'word-detail-title'},[
   h('div',{class:'word-detail-head'},[h('h2',d.word),phonetics.length?h('p',{class:'word-phonetics'},phonetics):null]),
   h('div',{class:'word-detail-actions'},[button(icon('audio'),()=>say(pronunciationText(C.words[wordId])),{'aria-label':'朗读单词'}),bookmarkButton(wordId)])
  ]),
  extra?h('p',{class:'word-forms'},extra):null,
  ...d.senses.map((sense,i)=>h('section',{class:['word-sense',sense.id===wordId?'is-current':''],'aria-label':'义项 '+(i+1)},[
   h('p',{class:'word-sense-meaning'},[d.senses.length>1?h('span',{class:'word-sense-index'},String(i+1)):null,sense.pos?h('span',{class:'word-pos'},sense.pos):null,h('span',sense.meaning)]),
   sense.collocations.length?h('p',{class:'word-collocations'},'搭配：'+sense.collocations.join('；')):null,
   ...sense.examples.map(x=>h('div',{class:'example'},[
    h('div',{class:'example-line'},[h('p',x.text),button(icon('audio',17),()=>say(x.text,.9),{class:'example-audio app-button','aria-label':'朗读例句'})]),
    h('p',x.translation)
   ]))
  ])),
  sectionTitle('我的记录'),
  h('div',{class:'skill-records'},d.skills.map(r=>h('div',{class:['skill-record','is-'+r.status]},[
   h('div',{class:'skill-record-head'},[h('span',r.label),h('strong',r.statusLabel)]),
   h('p',r.count?'上次 '+r.last+' · 下次 '+r.due+' · 答对 '+r.correct+' / '+r.count:'还没有练习过')
  ]))),
  // During a lesson the sheet is only for reading; starting a new run would interrupt it.
  s.view!=='exercise'?primary(s.drafts[book.value.id]?'继续上次练习':'练习这个词',()=>{s.drafts[book.value.id]?resume():createRun({kind:'review',wordIds:[wordId]});}):null
 ]);
}
return {wordSheet};
}
