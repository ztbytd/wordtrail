// Lesson intro, exercise and summary pages. Moved verbatim from app.mjs; dependencies arrive through ctx.
import {practiceProgress} from '../../shared/practice.mjs';
import {questionChoices} from '../../shared/presentation.mjs';
import {lessonsFor,grade} from '../../shared/core.mjs';
import {pronunciationText} from '../../shared/pronunciation.mjs';
import {NORMAL_SPEECH_RATE,SLOW_SPEECH_RATE} from '../speech-options.mjs';
export function createPracticePages(ctx){
const {C,Field,advance,book,button,currentQ,dashboardHeader,exitRun,go,guestProgressNotice,h,icon,lessons,openHint,openPopup,openWord,persistLocal,primary,resetQuestion,s,say,sectionTitle,state,submit,textButton}=ctx;
function intro(){
 const ids=[...new Set(s.run.queue.map(q=>q.wordId))],lesson=lessons.value.find(l=>l.id===s.run.lessonId);
 return [dashboardHeader('本课词汇',exitRun,h('span',{class:'dashboard-meta'},ids.length+' 词')),
  h('div',{class:'intro-heading'},[h('h2',lesson?.title||'认识新词'),h('p',lesson?.unitName||book.value.name)]),
  h('div',{class:'preview-word-list'},ids.map(id=>{const word=C.words[id];return h('div',{class:'preview-word'},[h('div',[h('strong',word.word),h('p',word.meaning)]),button(icon('audio',20),()=>say(pronunciationText(word)),{'aria-label':'朗读'+word.word,class:'word-audio-button app-button'})]);})),
  s.audioError?h('p',{class:'inline-warning'},s.audioError):null,
  h('div',{class:'dashboard-bottom-action'},[primary('开始练习',()=>{s.run.preview=false;persistLocal();resetQuestion();go('exercise',{replace:true});})])
 ];
}
function exercise(){
 const q=currentQ.value;if(!q)return [primary('返回学习',()=>go('home'))];
 const record=s.events.find(e=>e.id===s.run.id+':a'+s.run.index);
 const correct=record?.correct&&!record?.skipped,skipped=record?.skipped;
 const progress=practiceProgress(s.run,s.events);
 const spoken=pronunciationText(q),sentenceAudio=spoken!==q.word;
 const instruction=q.skill==='listening'&&sentenceAudio?'听句子，选出对应的单词':{meaning:'选择正确释义',context:'选择合适的单词',spelling:'拼写单词',listening:'选择你听到的单词'}[q.skill];
 let prompt;
 if(q.skill==='meaning')prompt=h('div',{class:'word-prompt'},[
  h('h1',{class:'practice-word'},q.word),h('div',{class:'word-pronunciation'},[
   button([icon('audio',17),'朗读'],()=>say(spoken),{class:'pronunciation-chip app-button','aria-label':'朗读'+q.word}),
   button([icon('audio',17),'慢读'],()=>say(spoken,SLOW_SPEECH_RATE),{class:'pronunciation-chip app-button','aria-label':'慢速朗读'+q.word})
  ]),s.audioError?h('p',{class:'practice-audio-error'},s.audioError):null
 ]);
 else if(q.skill==='listening')prompt=h('div',{class:'practice-audio'},[
  sentenceAudio?h('p',{class:'spelling-meaning'},q.meaning):null,
  button(icon('audio',38),()=>say(spoken,NORMAL_SPEECH_RATE,true),{class:'practice-speaker app-button','aria-label':s.playing?'正在播放':sentenceAudio?'播放句子':'播放单词'}),
  button([icon('audio',17),'慢速播放'],()=>say(spoken,SLOW_SPEECH_RATE,true),{class:'pronunciation-chip app-button','aria-label':'慢速播放'}),
  s.audioError?h('p',{class:'practice-audio-error'},s.audioError):null
 ]);
 else{const parts=q.cloze.split('____');prompt=h('div',{class:'practice-sentence'},[h('p',{class:'w2-sentence'},[parts[0],h('em','____'),parts[1]]),q.skill==='spelling'?h('p',{class:'spelling-meaning'},q.meaning):null]);}
 const choices=questionChoices(C,q,{meaning:q.skill==='meaning'});
 const answer=q.skill==='spelling'?h(Field,{
  modelValue:s.answer,'onUpdate:modelValue':v=>{if(!s.checked){s.answer=v;s.run.input=v;delete s.run.inputSenseId;persistLocal();}},
  id:'spelling-answer',placeholder:'输入英文单词',readonly:s.checked,autocapitalize:'off',autocomplete:'off',spellcheck:false,
  class:['spelling-field',s.checked?(correct?'is-right':'is-wrong'):s.nearMiss?'is-near':''],'aria-label':'拼写答案',onKeydown:e=>{if(e.key==='Enter'&&!s.checked)submit();}
 }):h('div',{class:'w2-answers',role:'group','aria-label':'答案选项'},choices.map(choice=>{
  const selected=s.answer===choice.value||(!s.answer.startsWith('@sense:')&&s.answer===choice.word),right=s.checked&&!skipped&&choice.value===(q.answerValue??q.answer),wrong=s.checked&&!skipped&&selected&&!correct;
  return button(h('span',{class:'answer-content'},[h('span',{class:'w2-answer-word'},choice.label),(selected||right)?h('span',{class:'answer-indicator'},icon(wrong?'close':'check',16)):null]),()=>{if(!s.checked){s.answer=choice.value;s.run.input=choice.word??choice.value;if(choice.value.startsWith('@sense:'))s.run.inputSenseId=choice.value.slice(7);else delete s.run.inputSenseId;persistLocal();}},
   {block:true,class:['w2-answer app-button',selected?'is-selected':'',right?'is-right':'',wrong?'is-wrong':''],'aria-pressed':selected,'aria-disabled':s.checked,'aria-label':choice.label});
 }));
 return [h('div',{class:'practice-top'},[
  button(icon('back',21),()=>openPopup('exit'),{class:'practice-exit app-button','aria-label':'退出练习'}),
  h('div',{class:'practice-top-progress'},[h('span',{class:'practice-count'},'本课 '+progress.resolved+' / '+progress.total),h('div',{class:'practice-progress',role:'progressbar','aria-label':'本课进度','aria-valuemin':0,'aria-valuemax':100,'aria-valuenow':Math.round(progress.percent)},[h('span',{style:{width:progress.percent+'%'}})])])
 ]),h('section',{class:'practice-content',key:s.run.index},[
  h('div',{class:'practice-prompt-zone',tabindex:-1,'aria-label':'第 '+(s.run.index+1)+' 题，'+instruction},[progress.retrying?h('span',{class:'practice-retry'},[icon('review',14),'再练一次']):null,prompt]),
  h('div',{class:'practice-answer-zone'},[q.skill==='spelling'?h('label',{for:'spelling-answer',class:'practice-instruction'},instruction):h('p',{class:'practice-instruction'},instruction),answer,s.nearMiss&&!s.checked?h('p',{class:'near-miss-note',role:'status','aria-live':'polite'},'很接近了，检查一下拼写再试一次。'):null])
 ]),h('footer',{class:['practice-footer',s.checked?'has-feedback':'']},[
  s.checked?h('div',{class:['practice-feedback',skipped?'is-skipped':correct?'is-success':'is-error'],role:'status','aria-live':'polite'},[
   h('div',{class:'feedback-heading'},[icon(skipped?'review':correct?'check':'close',17),h('strong',skipped?'听力留待下次':correct?'答对了':record?.nearMiss&&grade(q,record.answer)?'改对了，稍后再练一次':'稍后再练一次'),!skipped?textButton('解析',()=>openPopup('explanation')):null,button(icon('flag',17),()=>{s.feedbackText='';s.feedbackMessage='';openPopup('feedback');},{class:'feedback-flag app-button','aria-label':'反馈题目问题'})]),
   !correct&&!skipped?h('p',{class:'feedback-answer'},[h('span','正确答案：'),h('strong',q.skill==='meaning'?q.meaning:q.word+' · '+q.meaning),textButton('查看词条',()=>openWord(q.wordId))]):correct&&record?.hinted?h('p',{class:'feedback-answer'},'稍后独立再练一次'):null
  ]):h('div',{class:'practice-tools'},[
   button([icon('hint',17),'提示'],openHint,{class:'practice-tool app-button','aria-label':'查看提示'}),
   q.skill==='listening'?button('跳过听力',()=>submit(true),{class:'practice-tool app-button'}):null
  ]),
  button(s.checked?'继续':'检查答案',()=>s.checked?advance():submit(),{type:'primary',block:true,disabled:!s.checked&&(!s.answer||(q.skill==='listening'&&!s.played)),class:'practice-submit app-button'})
 ])];
}
function summary(){
 const x=s.summary;if(!x)return [primary('返回学习',()=>go('home'))];
 const {run,stats,result}=x,placement=run.kind==='placement',challenge=run.kind==='challenge',ratio=stats.valid?Math.round(stats.correct/stats.valid*100):0;
 const checkpoint=run.kind==='lesson'&&lessonsFor(C.books.find(b=>b.id===run.bookId)).find(l=>l.id===run.lessonId)?.kind==='checkpoint';
 const firstByQ=new Map();for(const e of s.events.filter(e=>e.type==='attempt'&&e.runId===run.id).sort((a,b)=>a.index-b.index))if(!firstByQ.has(e.qid))firstByQ.set(e.qid,e);
 const missed=new Set([...firstByQ.values()].filter(e=>!e.skipped&&(!e.correct||e.hinted)).map(e=>e.qid.split('|')[0]));
 const wordIds=[...new Set((run.queue||[]).map(q=>q.wordId))].filter(id=>C.words[id]).sort((a,b)=>Number(missed.has(b))-Number(missed.has(a)));
 const title=placement?'找到你的学习起点':challenge?(result?.pass?'挑战通过':'挑战已完成'):checkpoint?(result?.pass?'检测通过':'再巩固一下'):'本课完成';
 return [h('section',{class:'learning-result'},[
  h('span',{class:'result-symbol'},icon('check',33)),h('h1',title),
  placement?h('p','建议从第 '+((state.value.recommended[run.bookId]||0)+1)+' 单元开始'):challenge&&!result?.pass?h('p','先巩固前面的词汇，再来挑战'):checkpoint&&!result?.pass?h('p','首次正确率达到 80% 可通过检测'):null,
  h('div',{class:'result-stat-grid'},[h('div',[h('strong',ratio+'%'),h('span','首次正确率')]),h('div',[h('strong',stats.corrected+' 题'),h('span','纠错完成')])]),
  stats.skipped?h('p',{class:'result-listening-note'},stats.skipped+' 道听力留待下次练习'):null
 ]),guestProgressNotice('summary'),!placement&&wordIds.length?h('section',{class:'result-words','aria-label':'本次单词'},[
  sectionTitle(run.kind==='lesson'?'本课单词':'本次单词',h('span',{class:'dashboard-meta'},missed.size?missed.size+' 个答错过':wordIds.length+' 词')),
  h('div',{class:'preview-word-list'},wordIds.map(id=>{const word=C.words[id];return h('div',{class:'preview-word'},[button(h('span',{class:'preview-word-copy'},[h('strong',[word.word,missed.has(id)?h('span',{class:'weak-word-label'},'答错过'):null]),h('span',{class:'preview-word-meaning'},word.meaning)]),()=>openWord(id),{class:'review-word-detail app-button','aria-label':'查看'+word.word}),button(icon('audio',20),()=>say(pronunciationText(word)),{'aria-label':'朗读'+word.word,class:'word-audio-button app-button'})]);}))
 ]):null,h('div',{class:'dashboard-bottom-action'},[primary(placement?'开始学习':challenge?'返回课程':'完成',()=>go(challenge?'courses':'home'))])];
}
return {intro,exercise,summary};
}
