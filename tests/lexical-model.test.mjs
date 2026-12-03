import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {validateEntries,entriesToWords,validateCatalog,question,questionById,grade,isNearMiss,sanitizeEvent,derive,runSummary,normalize} from '../shared/core.mjs';
import {draftRecordForRun,sanitizeDraftRecord,draftRecordKey} from '../shared/drafts.mjs';
import {lessonsFor,makeQueue} from '../shared/core.mjs';
import {nextPracticeStep} from '../shared/practice.mjs';
import {questionChoices,meaningChoices} from '../shared/presentation.mjs';
import {wordDetail} from '../shared/word-detail.mjs';
import {checkContent,inflections} from '../scripts/content-checks.mjs';

const NOW=Date.now(),base=catalog();
const contexts=[{cloze:'They can ____ when the time is right.',translation:'时机合适时他们就可以行动。'},{cloze:'We should ____ after the meeting ends.',translation:'会议结束后我们应该行动。'}];
function entry(id,word,overrides={}){return {id,word,status:'published',senses:[{id,meaning:'释义 '+id,contexts:structuredClone(contexts),distractors:['neutral_a','neutral_b','neutral_c']}],...overrides};}
function fixture(){
 const entries=[entry('phrase_take_off','take off',{kind:'phrase',forms:['takes off','took off','taken off','taking off'],variants:['take-off']}),entry('abbr_US','US',{kind:'abbreviation',caseSensitive:true,variants:['U.S.']}),entry('colour_lexeme','colour',{variants:['color']}),
  entry('lead_lexeme','lead',{senses:[{id:'lead_lexeme',meaning:'带领',pos:'v.',phonetic:{us:'/liːd/'},contexts,distractors:['neutral_a','neutral_b','neutral_c']},{id:'lead_lexeme~2',meaning:'铅',pos:'n.',phonetic:{us:'/led/'},contexts,distractors:['neutral_a','neutral_b','neutral_c']}]}),
  entry('neutral_a','dog'),entry('neutral_b','bird'),entry('neutral_c','fish'),entry('neutral_d','horse')];
 for(const e of entries.filter(e=>e.id.startsWith('neutral_')))e.senses[0].distractors=entries.filter(other=>other.id.startsWith('neutral_')&&other.id!==e.id).map(other=>other.id);
 const words={...base.words,...entriesToWords(entries)},c={...base,words};
 return {entries,c};
}

test('phrases, abbreviations, variants and per-sense pronunciations keep stable IDs separate from display',()=>{
 const {entries,c}=fixture();assert.deepEqual(validateEntries(entries),[]);assert.deepEqual(validateCatalog(c),[]);
 const phrase=c.words.phrase_take_off;assert.equal(phrase.word,'take off');assert.equal(phrase.kind,'phrase');assert.deepEqual(phrase.forms,['takes off','took off','taken off','taking off']);
 assert.equal(c.words.abbr_US.caseSensitive,true);assert.deepEqual(c.words['lead_lexeme~2'].phonetic,{us:'/led/'});
 assert.equal(c.words['lead_lexeme~2'].entryId,'lead_lexeme');
 assert.deepEqual(questionById(c,'lead_lexeme~2|listening|1').phonetic,{us:'/led/'});
 const detail=wordDetail(c,null,'lead_lexeme~2');assert.deepEqual(detail.phonetic,{us:'/led/'});assert.deepEqual(detail.senses.map(s=>s.phonetic.us),['/liːd/','/led/']);
 for(const [field,value] of [['id','with space'],['id','pipe|id'],['id','new~id'],['kind','unknown'],['caseSensitive','yes'],['phonetic',{other:'/x/'}],['word','x'.repeat(151)]])assert(validateEntries([{...entries[0],[field]:value}]).length>0,field);
 assert(validateEntries([{...entries[0],senses:[{...entries[0].senses[0],phonetic:[]}]}]).some(e=>e.includes('音标')));
});

test('phrase spelling normalizes spacing and accepted variants without treating all inflections as correct',()=>{
 const {c}=fixture(),q=question(c,'phrase_take_off','spelling');
 assert.equal(q.answer,'take off');assert.equal(q.answerId,'phrase_take_off');assert.equal(q.answerValue,'@sense:phrase_take_off');
 for(const answer of ['take off',' TAKE   OFF ','take-off'])assert(grade(q,answer),answer);
 for(const answer of ['took off','taking off','phrase_take_off','@sense:phrase_take_off'])assert.equal(grade(q,answer),false,answer);
 assert(isNearMiss(q,'take of'));assert.equal(isNearMiss(q,'take off'),false);
 const coloured=question(c,'colour_lexeme','spelling');assert(grade(coloured,'color'));assert(grade(coloured,'COLOUR'));
});

test('case-sensitive abbreviations keep case through grading, near-miss feedback and stored events',()=>{
 const {c}=fixture(),q=question(c,'abbr_US','spelling');
 assert(grade(q,'US'));assert(grade(q,' U.S. '));assert.equal(grade(q,'us'),false);assert.equal(grade(q,'u.s.'),false);
 const miss=question(c,'abbr_US','spelling');assert.equal(isNearMiss(miss,'us'),false);
 const e=sanitizeEvent({id:'r_case:a0',type:'attempt',runId:'r_case',index:0,qid:q.id,answer:'us',at:NOW},c,NOW);
 assert.equal(e.correct,false);assert.equal(derive(c,[e],NOW).skills['abbr_US|spelling'].status,'weak');
 const alternate=entry('case_alias','API',{kind:'abbreviation',caseSensitive:true,variants:['api']});
 assert.deepEqual(validateEntries([alternate]),[]);const c2={...c,words:{...c.words,...entriesToWords([alternate])}};assert(grade(question(c2,'case_alias','spelling'),'api'));
});

test('sense references display the selected sense and cannot collide with another entry display or seed draw',()=>{
 const {c}=fixture();c.words.lex_cat={...c.words.neutral_a,id:'lex_cat',word:'cat',meaning:'猫',distractors:['cat','neutral_b','neutral_c','neutral_d']};
 c.words.cat={...c.words.neutral_a,id:'cat',word:'dog',meaning:'狗'};
 assert.deepEqual(validateEntries([entry('lex_cat','cat',{senses:[{...entry('lex_cat','cat').senses[0],distractors:['cat','neutral_b','neutral_c']} ]})]),[]);
 for(const skill of ['meaning','context','listening'])for(const seed of ['draw-a','draw-b','draw-c','draw-d']){
  const q=question(c,'lex_cat',skill,0,seed),choices=questionChoices(c,q,{meaning:skill==='meaning'});
  assert.equal(choices.length,4);assert.equal(choices.find(choice=>choice.value===q.answerValue).label,skill==='meaning'?'猫':'cat');
  assert(grade(q,'@sense:lex_cat'));assert(grade(q,'cat'),'old display answers remain accepted');
  for(const wrong of ['@sense:cat','@sense:neutral_b','@sense:neutral_c','@sense:lex_cat|extra','@sense:lex_cat '])assert.equal(grade(q,wrong),false,wrong);
  const dog=choices.find(choice=>choice.value==='@sense:cat');if(dog)assert.equal(dog.label,skill==='meaning'?'狗':'dog');
  const event=sanitizeEvent({id:'r_choice:a0',type:'attempt',runId:'r_choice',index:0,qid:q.id,answer:'@sense:cat',played:true,at:NOW},c,NOW);
  assert.equal(event.correct,false,'sanitization seed cannot reinterpret the wrong sense as display text');
  assert.equal(derive(c,[event],NOW).skills['lex_cat|'+skill].status,'weak');
 }
 const q=question(c,'lead_lexeme~2','meaning');assert.equal(meaningChoices(c,q).find(choice=>choice.value===q.answerValue).label,'铅');
 assert.equal(questionById(c,'lead_lexeme~2|meaning|0|forged'),null);
});

test('catalog choices reject missing references, duplicate displayed spellings and accepted variants',()=>{
 const {c}=fixture();
 for(const distractors of [['neutral_a','neutral_b','missing_ref'],['neutral_a','neutral_a','neutral_b'],['neutral_a','neutral_b','colour_lexeme']]){
  const modified={...c,words:{...c.words,colour_lexeme:{...c.words.colour_lexeme,distractors}}};assert(validateCatalog(modified).length>0);
 }
 const homograph={...c,words:{...c.words,second_dog:{...c.words.neutral_a,id:'second_dog'},phrase_take_off:{...c.words.phrase_take_off,distractors:['neutral_a','second_dog','neutral_b']}}};
 assert(validateCatalog(homograph).some(error=>error.includes('选项')));
 const accepted={...c,words:{...c.words,same_variant:{...c.words.neutral_a,id:'same_variant',word:'color'},colour_lexeme:{...c.words.colour_lexeme,distractors:['neutral_a','neutral_b','same_variant']}}};
 assert(validateCatalog(accepted).some(error=>error.includes('选项')));
});

test('quality checks find complete phrase and variant leaks without flagging individual component words',()=>{
 const {c}=fixture(),target=c.words.phrase_take_off,make=over=>({books:[],words:{phrase_take_off:{...target,...over}}});
 const phrase=checkContent(make({contexts:[{cloze:'We can ____ after they take off tomorrow.',translation:'明天可以起飞。'},contexts[1]]}));assert(phrase.errors.some(error=>error.rule==='leak'));
 const inflected=checkContent(make({contexts:[{cloze:'We can ____ once he takes off tomorrow.',translation:'明天可以起飞。'},contexts[1]]}));assert(inflected.errors.some(error=>error.rule==='leak'));
 const variant=checkContent(make({contexts:[{cloze:'We can ____ after the final take-off today.',translation:'今天可以起飞。'},contexts[1]]}));assert(variant.errors.some(error=>error.rule==='leak'));
 const components=checkContent(make({contexts:[{cloze:'We can ____ after we take the coats off.',translation:'我们脱掉外套后就可以行动。'},contexts[1]]}));assert.equal(components.errors.some(error=>error.rule==='leak'),false);
 assert.deepEqual([...inflections('take off',[],{kind:'phrase'})],['take off']);assert.deepEqual([...inflections('US',[],{kind:'abbreviation',caseSensitive:true})],['US']);
 const us={books:[],words:{abbr_US:{...c.words.abbr_US,contexts:[{cloze:'They can help us travel to the ____ tomorrow.',translation:'明天他们可以帮我们前往美国。'},contexts[1]]}}};assert.equal(checkContent(us).errors.some(error=>error.rule==='leak'),false);
 us.words.abbr_US.contexts[0].cloze='They can ____ travel to the US tomorrow.';assert(checkContent(us).errors.some(error=>error.rule==='leak'));
});

test('quality checks resolve distractor POS and meanings by exact sense ID',()=>{
 const {c}=fixture(),target={...c.words.phrase_take_off,pos:'v.',distractors:['lead_lexeme~2','neutral_b','neutral_c']};
 const narrow={books:[],words:{phrase_take_off:target,'lead_lexeme~2':{...c.words['lead_lexeme~2'],contexts:[]}}};
 assert(checkContent(narrow).warnings.some(w=>w.id==='phrase_take_off'&&w.rule==='distractor-pos'));
 narrow.words['lead_lexeme~2'].meaning=target.meaning;assert(checkContent(narrow).errors.some(w=>w.id==='phrase_take_off'&&w.rule==='distractor'));
});

test('unloaded distractor senses keep display text and labels through the lightweight shard glossary',()=>{
 const {c}=fixture(),partial={words:{phrase_take_off:c.words.phrase_take_off},optionGlosses:Object.fromEntries(['neutral_a','neutral_b','neutral_c'].map(id=>[id,{word:c.words[id].word,meaning:c.words[id].meaning}]))};
 const full=question(c,'phrase_take_off','meaning',0,'glossary'),sharded=question(partial,'phrase_take_off','meaning',0,'glossary');
 assert.deepEqual(sharded.options,full.options);assert.deepEqual(sharded.optionRefs,full.optionRefs);assert.deepEqual(meaningChoices(partial,sharded),meaningChoices(c,full));
});

test('selection events keep legacy-readable answer text and additive sense evidence through derivation',()=>{
 const q=question(base,'attend','meaning'),choices=meaningChoices(base,q),oldGrade=answer=>normalize(answer)===normalize(q.answer);
 const events=choices.map((choice,index)=>sanitizeEvent({id:'r_wire:a'+index,type:'attempt',runId:'r_wire',index,qid:q.id,answer:choice.value,at:NOW,played:true},base,NOW));
 for(const event of events){assert(!event.answer.startsWith('@sense:'));assert.equal(oldGrade(event.answer),event.correct);assert.equal(grade(q,event.answer,event.answerSenseId),event.correct);assert.equal(Object.hasOwn(sanitizeEvent({...event,answerSenseId:undefined},base,NOW),'answerSenseId'),false);}
 const correct=events.find(event=>event.correct);assert.equal(runSummary(base,[correct],{id:'r_wire'}).correct,1);
 assert.throws(()=>sanitizeEvent({...correct,answer:'wrong text'},base,NOW),/文本与义项/);
 assert.throws(()=>sanitizeEvent({...correct,answerSenseId:'no_such_sense'},base,NOW),/不存在/);
 const aliased={...base,aliases:{old_attend:'attend'}},legacy={...correct,qid:'old_attend|meaning|0',answerSenseId:'old_attend'};
 assert.equal(sanitizeEvent(legacy,aliased,NOW).answerSenseId,'attend');assert.equal(derive(aliased,[legacy],NOW).skills['attend|meaning'].correct,1);
});

test('draft selection tags become text plus sense ID and advance clears both fields',()=>{
 const lesson=lessonsFor(base.books[0])[0],queue=makeQueue(base,{bookId:'cet4',lessonId:lesson.id}),q=queue[0],run={id:'r_input_ref',kind:'lesson',bookId:'cet4',lessonId:lesson.id,unitIndex:0,startedAt:NOW-10000,queue,index:0,baseCount:queue.length,practiceVersion:2,input:q.answerValue};
 const record=sanitizeDraftRecord(draftRecordForRun(run,'active',NOW-9000),base,NOW);assert.equal(record.run.input,q.answer);assert.equal(record.run.inputSenseId,q.answerId);assert.deepEqual(sanitizeDraftRecord(record,base,NOW),record);
 const plain=sanitizeDraftRecord(draftRecordForRun({...run,input:q.answer},'active',NOW-9000),base,NOW);assert.notEqual(draftRecordKey(record),draftRecordKey(plain));assert.equal(Object.hasOwn(plain.run,'inputSenseId'),false);
 const row=sanitizeEvent({id:run.id+':a0',type:'attempt',runId:run.id,index:0,qid:q.id,answer:q.answerValue,played:true,at:NOW},base,NOW),next=nextPracticeStep(base,record.run,[row]).run;assert.equal(next.input,undefined);assert.equal(next.inputSenseId,undefined);
 assert.throws(()=>sanitizeDraftRecord({...record,run:{...record.run,input:'wrong'}},base,NOW),/文本与义项/);
});
