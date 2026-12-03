// T18 word details: every sense of the entry, its examples, and the learner's own
// record for each skill of the opened sense.
import {SKILLS,SKILL_LABELS,dayKey} from './core.mjs';
import {addDays,formatDay} from './plan.mjs';

export const STATUS_LABELS={fluent:'较熟练',weak:'待巩固',learning:'学习中'};
const senseOrder=(id,root)=>id===root?0:Number(String(id).split('~').pop())||999;

export function dayLabel(at,now=Date.now()){
 const day=dayKey(at),today=dayKey(now);
 if(day===today)return '今天';
 if(day===addDays(today,1))return '明天';
 if(day===addDays(today,-1))return '昨天';
 return formatDay(day,today);
}

export function wordDetail(c,state,wordId,now=Date.now()){
 const w=c.words[wordId];if(!w)return null;
 const root=w.entryId||w.id,head=c.words[root]||w;
 const senses=Object.values(c.words).filter(x=>x.id===wordId||((x.entryId||x.id)===root&&!x.retired)).sort((a,b)=>senseOrder(a.id,root)-senseOrder(b.id,root));
 // Entry-level fields are copied onto every sense; read them from the first sense when present.
 const phonetic=w.phonetic||head.phonetic,forms=head.forms||w.forms||[],variants=head.variants||w.variants||[];
 return {
  id:wordId,word:w.word,kind:w.kind||'word',caseSensitive:!!w.caseSensitive,phonetic:phonetic?{...phonetic}:null,forms:[...forms],variants:[...variants],
  senses:senses.map(x=>({id:x.id,pos:x.pos||'',meaning:x.meaning,...x.phonetic&&{phonetic:{...x.phonetic}},collocations:[...(x.collocations||[])],
   examples:(x.contexts||[]).map(ctx=>({text:ctx.cloze.replace(/_{2,}/g,x.word),translation:ctx.translation}))})),
  skills:SKILLS.map(skill=>{
   const r=state?.skills?.[wordId+'|'+skill];
   if(!r)return {skill,label:SKILL_LABELS[skill],status:'new',statusLabel:'未练习',last:'',due:'',correct:0,count:0};
   return {skill,label:SKILL_LABELS[skill],status:r.status,statusLabel:STATUS_LABELS[r.status]||'学习中',
    last:r.lastAt?dayLabel(r.lastAt,now):'',due:r.dueAt<=now?'已到期':dayLabel(r.dueAt,now),correct:r.correct||0,count:r.count||0};
  })
 };
}
