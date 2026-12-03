export const SKILLS = ['meaning','context','spelling','listening'];
export const SKILL_LABELS={meaning:'认义',context:'语境',spelling:'拼写',listening:'听辨'};
const DAY=86400000;
export const THEMES=['system','light','dark'];
export function normalize(text){return String(text??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');}
const normalizeCase=text=>String(text??'').normalize('NFKC').trim().replace(/\s+/g,' ');
export const LEGACY_DISTRACTOR_MEANINGS=Object.freeze({borrow:'借入；借用',invite:'邀请',independent:'独立的；自主的',careful:'小心的；仔细的',expensive:'昂贵的',resemble:'像；与……相似',omit:'省略；遗漏',restrict:'限制；约束',discard:'丢弃；抛弃'});
// New distractors name a sense, independently of its displayed spelling. The
// small legacy gloss table keeps the original trial's external choices valid.
export function optionReference(c,id){
 const target=Object.hasOwn(c.words,id)?id:Object.hasOwn(c.aliases||{},id)?c.aliases[id]:id,w=Object.hasOwn(c.words,target)?c.words[target]:null;
 const gloss=c.optionGlosses?.[target];
 return w?{id:target,word:w.word,meaning:w.meaning}:gloss?{id:target,word:gloss.word,meaning:gloss.meaning}:{id,word:id,...(c.meanings?.[id]??LEGACY_DISTRACTOR_MEANINGS[id])&&{meaning:c.meanings?.[id]??LEGACY_DISTRACTOR_MEANINGS[id]}};
}
// Selection tags are an in-memory UI protocol. Wire records keep the readable
// spelling for older clients, with the explicit sense ID as additive evidence.
export function choiceAnswer(c,q,answer,senseId){
 const tagged=q.skill!=='spelling'&&typeof answer==='string'&&answer.startsWith('@sense:'),rawId=tagged?answer.slice(7):senseId;
 if(rawId===undefined)return {answer};
 if(q.skill==='spelling'||typeof rawId!=='string'||!rawId||rawId.length>100||/[\s|]/.test(rawId))throw new Error('选项义项无效');
 const ref=optionReference(c,rawId);if(!Object.hasOwn(c.words,ref.id)&&!isText(ref.meaning))throw new Error('选项义项不存在');
 if(senseId!==undefined&&optionReference(c,senseId).id!==ref.id)throw new Error('选项义项不一致');
 if(!tagged&&normalizeCase(answer)!==normalizeCase(ref.word))throw new Error('选项文本与义项不一致');
 return {answer:ref.word,answerSenseId:ref.id};
}
export function parseWords(text){const words={};for(const [index,line] of text.split(/\r?\n/).entries()){if(!line.trim()||line.startsWith('#'))continue;const p=line.split('|');if(p.length!==7)throw new Error('词条字段错误，行 '+(index+1));const [word,meaning,a,ta,b,tb,ds]=p;words[word]={id:word,word,meaning,senseId:word+':1',contexts:[{cloze:a,translation:ta},{cloze:b,translation:tb}],distractors:ds.split(',')};}return words;}
export function validateCatalog(c){
 const errors=[];
 for(const b of c.books){
  if(!b.id||!b.name)errors.push('词书缺少名称或ID');
  if(b.access!==undefined&&!['free','premium'].includes(b.access))errors.push(b.id+' 词书权限只能是 free 或 premium');
  if(!Array.isArray(b.units)||!b.units.length){errors.push(b.id+' 词书缺少单元');continue;}
  const seen=new Set(),sealed=new Set(Array.isArray(b.sealedPartialUnits)?b.sealedPartialUnits:[]);
  if(b.sealedPartialUnits!==undefined&&(!Array.isArray(b.sealedPartialUnits)||sealed.size!==b.sealedPartialUnits.length||b.sealedPartialUnits.some(id=>typeof id!=='string'||!b.units.some(unit=>unit.id===id&&unit.words.length>=1&&unit.words.length<20))))errors.push(b.id+' 已冻结短单元列表无效');
  for(const [index,u] of b.units.entries()){
   if(!Array.isArray(u.words)||!u.words.length||u.words.length>20||(index<b.units.length-1&&u.words.length!==20&&!sealed.has(u.id)))errors.push(b.id+'/'+u.id+'需20个目标词义，末单元或已冻结短单元可为1至20个');
   for(const id of u.words||[]){if(seen.has(id))errors.push('词书重复词条 '+id);seen.add(id);if(!c.words[id])errors.push('缺少词条 '+id);else if(c.words[id].retired)errors.push('词书引用了已退役词条 '+id);}
  }
 }
 for(const w of Object.values(c.words)){
  if(w.contexts.length<2)errors.push(w.id+'缺少复习语境');
  for(const ctx of w.contexts)if((ctx.cloze.match(/____/g)||[]).length!==1||!ctx.translation)errors.push(w.id+'例句结构错误');
  const refs=w.distractors.map(id=>optionReference(c,id)),accepted=new Set([w.word,...(w.variants||[])].map(normalize));
  if(refs.length<3||new Set(refs.map(ref=>ref.id)).size!==refs.length||new Set(refs.map(ref=>normalize(ref.word))).size!==refs.length||refs.some(ref=>ref.id===w.id||accepted.has(normalize(ref.word))))errors.push(w.id+'选项结构错误');
  for(const ref of refs)if(!isText(ref.meaning))errors.push(w.id+' 干扰项缺少义项或中文释义 '+ref.id);
 }
 return errors;
}
export function hash(s){let n=2166136261;for(const c of s)n=Math.imul(n^c.charCodeAt(0),16777619);return n>>>0;}
export function shuffled(list,seed){return [...list].map((v,i)=>({v,n:hash(seed+':'+i+':'+String(v.id??v))})).sort((a,b)=>a.n-b.n).map(x=>x.v);}
export function lessonsFor(book){return book.units.flatMap((u,ui)=>[...Array.from({length:Math.ceil(u.words.length/5)},(_,li)=>li),4,5].map(li=>{
 const words=li<4?u.words.slice(li*5,li*5+5):u.words,questionCount=li<4?words.length*2:Math.min(10,words.length);
 return {id:book.id+'.'+u.id+'.'+li,bookId:book.id,unitIndex:ui,unitName:u.name,index:li,kind:li<4?'new':li===4?'unit-review':'checkpoint',title:li<4?['新词初识','词义与搭配','理解与回忆','词汇应用'][li]:li===4?'混合巩固':'阶段检测',words,questionCount,minutes:li<4?Math.max(1,Math.ceil(words.length*.8)):Math.max(1,Math.ceil(questionCount*.5))};
}));}
// The variant picks a context. With two contexts this is the original 0/1 rule,
// so recorded question IDs keep resolving to the same sentence. Senses with more
// than three distractors show a seeded draw of three; with exactly three the
// options are the same as before.
export function question(c,wordId,skill,variant=0,seed=''){
 const w=c.words[wordId];if(!w||!SKILLS.includes(skill))throw new Error('未知题目');
 const v=variant%w.contexts.length,ctx=w.contexts[v],ds=w.distractors.length>3?shuffled(w.distractors,seed+wordId+skill+':d').slice(0,3):w.distractors;
 // Shuffle the legacy strings first so every previously published question
 // keeps its seeded choice order. IDs and labels are additive parallel data.
 const options=shuffled([{id:w.word,ref:{id:wordId,word:w.word,meaning:w.meaning}},...ds.map(id=>({id,ref:optionReference(c,id)}))],seed+wordId+skill),optionRefs=options.map(option=>option.ref);
 const answerAliases=Object.entries(c.aliases||{}).filter(([from,to])=>to===wordId&&!Object.hasOwn(c.words,from)).map(([from])=>from);
 return {id:wordId+'|'+skill+'|'+v,wordId,skill,variant:v,word:w.word,meaning:w.meaning,cloze:ctx.cloze,translation:ctx.translation,answer:w.word,answerId:wordId,answerValue:'@sense:'+wordId,...answerAliases.length&&{answerAliases},...w.kind&&{kind:w.kind},...w.caseSensitive!==undefined&&{caseSensitive:w.caseSensitive},...w.phonetic&&{phonetic:{...w.phonetic}},...w.variants?.length&&{variants:[...w.variants]},options:optionRefs.map(ref=>ref.word),optionRefs};
}
// A removed or renamed sense ID is looked up in c.aliases (old ID -> new ID), so
// records made with the old ID resolve to the new sense and its question ID.
export function questionById(c,id,seed=''){const parts=typeof id==='string'?id.split('|'):[];if(parts.length!==3)return null;let [word,skill,v]=parts;const aliased=!Object.hasOwn(c.words,word)&&Object.hasOwn(c.aliases||{},word);if(aliased)word=c.aliases[word];const w=Object.hasOwn(c.words,word)?c.words[word]:null;if(!w||!SKILLS.includes(skill)||!/^(0|[1-9]\d{0,2})$/.test(v??'')||(!aliased&&Number(v)>=w.contexts.length))return null;return question(c,word,skill,Number(v),seed);}
export const CONTENT_STATUSES=['draft','reviewed','published'];
const ENTRY_ID=/^[A-Za-z][A-Za-z0-9_'-]{0,89}$/;
const ENTRY_KINDS=new Set(['word','phrase','abbreviation']);
const isText=value=>typeof value==='string'&&value.trim()!=='';
const validPhonetic=value=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length>0&&Object.entries(value).every(([key,text])=>['us','uk'].includes(key)&&isText(text));
// JSON entries: one headword with one or more senses. The first sense ID equals
// the headword and later ones are `headword~N`, so IDs recorded before this
// format keep working. Returns error strings; an empty list means valid.
export function validateEntries(entries){
 if(!Array.isArray(entries))return ['词条数据必须是数组'];
 const errors=[],senseIds=new Set(),entryIds=new Set();
 for(const e of entries){
  const name=typeof e?.id==='string'?e.id:'(缺少ID)';
  if(!e||typeof e!=='object'||!ENTRY_ID.test(e.id??'')){errors.push(name+' 词条ID无效');continue;}
  if(entryIds.has(e.id))errors.push(name+' 词条重复');entryIds.add(e.id);
  if(!isText(e.word)||e.word.length>150||/[\u0000-\u001f\u007f]/.test(e.word))errors.push(name+' 缺少单词或显示文本无效');
  if(e.kind!==undefined&&!ENTRY_KINDS.has(e.kind))errors.push(name+' 词条类型无效');
  if(e.caseSensitive!==undefined&&typeof e.caseSensitive!=='boolean')errors.push(name+' 大小写规则无效');
  if(!CONTENT_STATUSES.includes(e.status))errors.push(name+' 状态无效');
  if(e.version!==undefined&&!(Number.isInteger(e.version)&&e.version>0))errors.push(name+' 版本号无效');
  if(e.retired!==undefined&&typeof e.retired!=='boolean')errors.push(name+' 退役标记格式错误');
  if(e.forms!==undefined&&!(Array.isArray(e.forms)&&e.forms.every(isText)))errors.push(name+' 变形格式错误');
  const spellingKey=e.caseSensitive?normalizeCase:normalize;
  if(e.variants!==undefined&&!(Array.isArray(e.variants)&&e.variants.every(isText)&&new Set(e.variants.map(spellingKey)).size===e.variants.length&&!e.variants.some(v=>spellingKey(v)===spellingKey(e.word))))errors.push(name+' 变体拼写格式错误');
  if(e.phonetic!==undefined&&!validPhonetic(e.phonetic))errors.push(name+' 音标格式错误');
  if(!Array.isArray(e.senses)||!e.senses.length){errors.push(name+' 至少需要一个义项');continue;}
  for(const [index,s] of e.senses.entries()){
   const sid=typeof s?.id==='string'?s.id:name+'#'+(index+1);
   if(index===0?s?.id!==e.id:s?.id!==e.id+'~'+(index+1))errors.push(sid+' 义项ID应为 '+(index===0?e.id:e.id+'~'+(index+1)));
   if(senseIds.has(sid))errors.push(sid+' 义项重复');senseIds.add(sid);
   if(!isText(s?.meaning))errors.push(sid+' 缺少释义');
   if(s?.pos!==undefined&&!isText(s.pos))errors.push(sid+' 词性格式错误');
   if(s?.phonetic!==undefined&&!validPhonetic(s.phonetic))errors.push(sid+' 义项音标格式错误');
   if(!Array.isArray(s?.contexts)||s.contexts.length<2)errors.push(sid+' 至少需要2条语境');
   else for(const ctx of s.contexts)if(!isText(ctx?.cloze)||(ctx.cloze.match(/____/g)||[]).length!==1||!isText(ctx.translation)||(ctx.level!==undefined&&!(Number.isInteger(ctx.level)&&ctx.level>0)))errors.push(sid+' 例句结构错误');
   if(!Array.isArray(s?.distractors)||s.distractors.length<3||!s.distractors.every(isText)||new Set(s.distractors.map(normalize)).size!==s.distractors.length||s.distractors.some(d=>d===s.id||(e.id===e.word&&normalize(d)===normalize(e.word))))errors.push(sid+' 干扰项需至少3个且互不相同、不含答案');
   if(s?.collocations!==undefined&&!(Array.isArray(s.collocations)&&s.collocations.every(isText)))errors.push(sid+' 搭配格式错误');
  }
 }
 return errors;
}
// Each sense becomes one catalog word keyed by its sense ID. Optional fields are
// only added when present, so converted entries match the old catalog exactly.
export function entriesToWords(entries,{statuses=['published']}={}){
 const words={};
 for(const e of entries){
  if(!statuses.includes(e.status))continue;
  for(const [index,s] of e.senses.entries())words[s.id]={id:s.id,word:e.word,meaning:s.meaning,senseId:e.id+':'+(index+1),
   contexts:s.contexts.map(ctx=>({cloze:ctx.cloze,translation:ctx.translation,...Number.isInteger(ctx.level)&&{level:ctx.level}})),
   distractors:[...s.distractors],
   ...index>0&&{entryId:e.id},...e.kind&&{kind:e.kind},...e.caseSensitive!==undefined&&{caseSensitive:e.caseSensitive},...s.pos&&{pos:s.pos},...(s.phonetic||e.phonetic)&&{phonetic:{...(s.phonetic||e.phonetic)}},...s.collocations?.length&&{collocations:[...s.collocations]},...e.forms?.length&&{forms:[...e.forms]},...e.variants?.length&&{variants:[...e.variants]},...e.retired===true&&{retired:true}};
 }
 return words;
}
// Retired senses stay in the catalog so old records resolve, but no book may
// teach them. Aliases map an ID that no longer exists to a live sense.
export function validateAliases(aliases,words){
 if(!aliases||typeof aliases!=='object'||Array.isArray(aliases))return ['别名数据必须是对象'];
 const errors=[];
 for(const [from,to] of Object.entries(aliases)){
  if(!/^[^\s|]+$/.test(from))errors.push(from+' 别名ID无效');
  else if(Object.hasOwn(words,from))errors.push(from+' 别名与现有词条冲突');
  if(typeof to!=='string'||!Object.hasOwn(words,to))errors.push(from+' 别名指向不存在的词条 '+to);
  else if(words[to].retired)errors.push(from+' 别名指向已退役词条 '+to);
 }
 return errors;
}
// Placement samples 12 words. Books with up to two units keep the original
// whole-book draw so existing runs and drafts replay unchanged; larger books
// spread the sample across units so the result can place a learner anywhere.
export function placementWords(book,seed){
 const units=book.units;
 if(units.length<=2)return shuffled(units.flatMap(u=>u.words),seed).slice(0,12);
 const slots=units.length>=12?Array.from({length:12},(_,k)=>Math.round(k*(units.length-1)/11)):Array.from({length:12},(_,k)=>k%units.length).sort((a,b)=>a-b);
 const used=new Set(),ids=[];
 for(const [k,unitIndex] of slots.entries()){const pick=shuffled(units[unitIndex].words,seed+':u'+unitIndex+':'+k).find(id=>!used.has(id));if(pick){used.add(pick);ids.push(pick);}}
 // A short final unit may have fewer words than its sample slots. Fill the
 // remaining places without replacing any of the original stratified draws.
 for(const id of shuffled(units.flatMap(unit=>unit.words),seed+':fill')){if(ids.length>=12)break;if(!used.has(id)){used.add(id);ids.push(id);}}
 return ids;
}
// A passed placement recommends the first sampled unit with a miss (at least
// unit 2, matching the original two-unit rule); a failed one starts at unit 1.
export function placementUnit(book,first,pass){
 const last=book.units.length-1;if(!pass)return 0;
 const missed=first.filter(a=>a.skipped||!a.correct||a.hinted).map(a=>book.units.findIndex(u=>u.words.includes(a.qid.split('|')[0]))).filter(i=>i>=0);
 // A historic perfect placement only demonstrated the units it sampled. Later
 // appended courses must not turn it into a pass for the new end of the book.
 const sampled=first.map(a=>book.units.findIndex(u=>u.words.includes(a.qid.split('|')[0]))).filter(i=>i>=0);
 return Math.min(last,Math.max(1,missed.length?Math.min(...missed):Math.max(0,...sampled)));
}
export function makeQueue(c,{kind='lesson',bookId,lessonId,unitIndex=0,wordIds,dueSkills=[],seed='run',variant=0}){
 const b=c.books.find(b=>b.id===bookId);if(!b)throw new Error('未知词书');
 if(kind==='placement'){
  const ids=placementWords(b,seed);
  return ids.map((id,i)=>question(c,id,i%3===0?'spelling':i%3===1?'meaning':'context',0,seed+i));
 }
 if(kind==='challenge')return shuffled(b.units[Math.max(0,unitIndex-1)].words,seed).slice(0,10).map((id,i)=>question(c,id,i%2?'context':'spelling',1,seed+i));
 if(kind==='review'){
  if(!Array.isArray(wordIds||[])||!Array.isArray(dueSkills))throw new Error('复习范围无效');
  const requested=[...new Set(wordIds||[])].filter(id=>typeof id!=='string'||!c.words[id]?.retired);
  if(requested.some(id=>typeof id!=='string'||!c.words[id]))throw new Error('未知复习词条');
  const selected=new Set(requested),targets=new Map();
  for(const [index,row] of dueSkills.entries()){
   if(!selected.has(row?.wordId))continue;
   if(!SKILLS.includes(row.skill))throw new Error('未知复习能力');
   const at=Number.isFinite(row.dueAt)?row.dueAt:Infinity;
   const list=targets.get(row.wordId)||[];list.push({skill:row.skill,at,index});targets.set(row.wordId,list);
  }
  for(const list of targets.values())list.sort((a,b)=>a.at-b.at||a.index-b.index);
  // Keep overdue words ahead of optional early practice; a new random seed must
  // not repeatedly displace the skills with the longest wait.
  const overdue=requested.filter(id=>targets.has(id)).sort((a,b)=>targets.get(a)[0].at-targets.get(b)[0].at||requested.indexOf(a)-requested.indexOf(b));
  const ids=[...overdue,...shuffled(requested.filter(id=>!targets.has(id)),seed)].slice(0,5);
  return ids.flatMap((id,index)=>{
   const skills=[...new Set((targets.get(id)||[]).map(row=>row.skill))];
   if(!skills.length)skills.push('context',index%2?'spelling':'meaning');
   else if(skills.length===1)skills.push(skills[0]==='context'?(index%2?'spelling':'meaning'):'context');
   return skills.map((skill,skillIndex)=>question(c,id,skill,1,seed+index+':'+skillIndex));
  });
 }
 const l=lessonsFor(b).find(l=>l.id===lessonId);if(!l)throw new Error('未知课程');
 if(l.kind==='new')return l.words.flatMap((id,i)=>[question(c,id,'meaning',0,seed+i),question(c,id,['context','spelling','listening','context','spelling'][i],variant,seed+i+'b')]);
 return shuffled(l.words,seed).slice(0,10).map((id,i)=>question(c,id,SKILLS[i%4],1,seed+i));
}
// Variant spellings (colour / color) listed on the entry are also correct.
export function grade(q,answer,answerSenseId){
 if(!q)return false;
 // Tagged choices cannot collide with a different sense's display text. Old
 // event answers remain plain spellings, including on already saved queues.
 if(q.skill!=='spelling'&&answerSenseId!==undefined)return answerSenseId===q.answerId||(q.answerAliases||[]).includes(answerSenseId);
 if(q.skill!=='spelling'&&typeof answer==='string'&&answer.startsWith('@sense:'))return answer==='@sense:'+q.answerId||(q.answerAliases||[]).some(id=>answer==='@sense:'+id);
 const key=q.caseSensitive?normalizeCase:normalize,a=key(answer);
 return a===key(q.answer)||(q.variants||[]).some(v=>key(v)===a);
}
// Optimal string alignment distance: one wrong, missing or extra letter, or two
// neighbouring letters swapped, each count as 1.
export function editDistance(a,b){
 a=[...a];b=[...b];if(Math.abs(a.length-b.length)>2)return 3;
 const d=Array.from({length:a.length+1},(_,i)=>Array.from({length:b.length+1},(_,j)=>i||j?0:0));
 for(let i=0;i<=a.length;i++)d[i][0]=i;for(let j=0;j<=b.length;j++)d[0][j]=j;
 for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++){
  d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])d[i][j]=Math.min(d[i][j],d[i-2][j-2]+1);
 }
 return d[a.length][b.length];
}
// T17: a wrong spelling one edit away from the answer (or a variant) earns one
// more try. Words shorter than three letters never do.
export function isNearMiss(q,answer){const key=q.caseSensitive?normalizeCase:normalize,a=key(answer);if(!a||grade(q,answer))return false;return [q.answer,...(q.variants||[])].some(t=>{t=key(t);return t.length>=3&&editDistance(a,t)===1;});}
export function firstAttempts(rows){const first=new Map();for(const row of [...rows].sort((a,b)=>a.index-b.index))if(!first.has(row.qid))first.set(row.qid,row);return [...first.values()];}
export function mergeEvents(...sets){const map=new Map();for(const events of sets)for(const e of events||[])if(e?.id&&!map.has(e.id))map.set(e.id,e);return [...map.values()].sort((a,b)=>a.at-b.at||(a.type==='attempt'&&b.type==='attempt'&&a.runId===b.runId?a.index-b.index:0)||a.id.localeCompare(b.id));}
export function dayKey(at,timeZone='Asia/Shanghai'){return new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(at));}
export function sanitizeEvent(e,c,now=Date.now()){
 if(!e||typeof e.id!=='string'||e.id.length>130||!/^[a-zA-Z0-9:_-]+$/.test(e.id))throw new Error('无效记录ID');
 const at=Number(e.at);if(!Number.isFinite(at)||at<946684800000||at>now+300000)throw new Error('记录时间无效');
 if(e.type==='settings'){const book=c.books.some(b=>b.id===e.book)?e.book:undefined;const goal=[5,10,15].includes(e.goal)?e.goal:undefined;const theme=THEMES.includes(e.theme)?e.theme:undefined;const reviewLimit=isValidReviewLimit(e.reviewLimit)?e.reviewLimit:undefined;const newWords=isValidNewWordGoal(e.newWords)?e.newWords:undefined;const examDate=e.examDate===''||isDay(e.examDate)?e.examDate:undefined;return {id:e.id,type:e.type,at,...book&&{book},...goal&&{goal},...theme&&{theme},...reviewLimit&&{reviewLimit},...newWords&&{newWords},...examDate!==undefined&&{examDate},onboarded:!!e.onboarded};}
 if(e.type==='attempt'){const q=questionById(c,e.qid);if(!q||typeof e.runId!=='string'||e.runId.length>90||!Number.isSafeInteger(e.index)||e.index<0)throw new Error('题目记录无效');if(e.id!==e.runId+':a'+e.index)throw new Error('作答标识无效');const selected=choiceAnswer(c,q,String(e.answer||'').slice(0,150),e.answerSenseId);const skipped=!!e.skipped,nearMiss=typeof e.nearMiss==='string'?e.nearMiss.slice(0,150):'';return {id:e.id,type:e.type,at,runId:e.runId,index:e.index,qid:q.id,...selected,hinted:!!e.hinted,played:!!e.played,skipped,...nearMiss&&{nearMiss},correct:!skipped&&!nearMiss&&grade(q,selected.answer,selected.answerSenseId),durationMs:Math.max(0,Math.min(Number(e.durationMs)||0,90000))};}
 if(e.type==='run_complete'){if(!['lesson','review','placement','challenge'].includes(e.kind)||typeof e.runId!=='string'||e.runId.length>90||e.id!==e.runId+':complete')throw new Error('课次记录无效');const b=c.books.find(b=>b.id===e.bookId);if(!b)throw new Error('词书不存在');if(e.kind==='lesson'&&!lessonsFor(b).some(l=>l.id===e.lessonId))throw new Error('课程不存在');return {id:e.id,type:e.type,at,runId:e.runId,kind:e.kind,bookId:b.id,lessonId:typeof e.lessonId==='string'?e.lessonId:null,unitIndex:Number.isInteger(e.unitIndex)&&e.unitIndex>=0&&e.unitIndex<b.units.length?e.unitIndex:0,...e.practiceVersion===2?{practiceVersion:2}:{}};}
 // T16: a bookmark turns a word on or off; the latest record for a word wins.
 if(e.type==='bookmark'){let w=e.wordId;if(typeof w==='string'&&!Object.hasOwn(c.words,w)&&Object.hasOwn(c.aliases||{},w))w=c.aliases[w];if(typeof w!=='string'||!Object.hasOwn(c.words,w))throw new Error('收藏记录无效');return {id:e.id,type:e.type,at,wordId:w,on:e.on!==false};}
 throw new Error('未知记录类型');
}
// Learning state is folded from the timeline (mergeEvents order, events up to
// `now`): settings and attempts first, then run completions, then the values
// that depend on the clock (unit unlocks, today's lessons, due list, streak).
// deriveIncremental keeps the folded values as a snapshot and later applies only
// the events that sort after it. Anything that could change an earlier result
// recomputes from the first event: an event sorting inside the snapshot (an
// older record synced from another device, or the clock moving back), an
// attempt for a run whose completion was already counted, other content, or a
// new algorithm version.
// The review algorithm. derive uses DERIVE_VERSION unless told otherwise; version
// 1 is kept so the two can be compared on the same records.
export const DERIVE_VERSION=2;
export const ALGORITHMS=[1,2];
// Daily review limit, counted in words (T14). A word already reviewed today never
// counts twice; past the limit the least overdue words wait for the next day.
export const REVIEW_LIMITS=[20,50,100,200,500];
export const DEFAULT_REVIEW_LIMIT=100;
export const REVIEW_LIMIT_MIN=1,REVIEW_LIMIT_MAX=1000;
export function isValidReviewLimit(value){return Number.isInteger(value)&&value>=REVIEW_LIMIT_MIN&&value<=REVIEW_LIMIT_MAX;}
// Daily new words (T15). Accounts that only ever chose a 5 / 10 / 15 minute goal
// get 10 / 20 / 30 words; the minute goal is still written for older clients.
export const NEW_WORD_GOALS=[10,20,30,50];
export const NEW_WORD_GOAL_MIN=1,NEW_WORD_GOAL_MAX=200,DEFAULT_NEW_WORD_GOAL=20;
export function isValidNewWordGoal(value){return Number.isInteger(value)&&value>=NEW_WORD_GOAL_MIN&&value<=NEW_WORD_GOAL_MAX;}
const GOAL_NEW_WORDS={5:10,10:20,15:30};
export function goalForNewWords(n){if(!isValidNewWordGoal(n))n=DEFAULT_NEW_WORD_GOAL;return n>=30?15:n>=20?10:5;}
// An exam date is a calendar day (YYYY-MM-DD); an empty string clears it.
export function isDay(v){if(typeof v!=='string'||!/^(20\d\d)-\d\d-\d\d$/.test(v))return false;const d=new Date(v+'T00:00:00Z');return !Number.isNaN(d.getTime())&&d.toISOString().slice(0,10)===v;}
// Format 4 may have ignored settings that were not among the shortcut presets.
// Rebuild that derived cache from its unchanged events under the wider ranges.
const SNAPSHOT_FORMAT=5;
const INTERVALS={1:[.25,1,3,7,14,30],2:[.25,1,3,7,14,30,60,120]};
// ±10% of the interval, taken from the event ID so every device agrees.
export function dueJitter(id){return 1+((hash(String(id)+':due')%2001)-1000)/10000;}
// Version 2: a clean answer on a new day climbs one level (intervals up to 120
// days). A miss or hint on a fluent skill drops it two levels instead of starting
// over, at most once a day, and the day counts as practised so a correction the
// same day does not climb back. Other skills start over as in version 1.
function scheduleV2(r,e,correct){
 const day=dayKey(e.at),steps=INTERVALS[2],clean=correct&&!e.hinted;
 if(clean){r.correct++;if(!r.days.has(day)){r.streak++;r.days.add(day);r.level=Math.min(r.level+1,steps.length);}r.status=r.level>=3&&r.days.size>=3&&r.dropDay!==day?'fluent':'learning';}
 else if(r.status==='fluent'||r.dropDay===day){if(r.dropDay!==day){r.level=Math.max(r.level-2,1);r.dropDay=day;}r.streak=0;r.days.add(day);r.status=correct?'learning':'weak';}
 else{r.level=0;r.streak=0;r.days.clear();r.dueAt=e.at+(correct?3600000:600000);r.status=correct?'learning':'weak';return;}
 r.dueAt=e.at+Math.round(steps[r.level-1]*DAY*dueJitter(e.id));
}
// Words whose due skills were answered on a day count toward that day's limit.
function noteReview(f,wordId,at){const day=dayKey(at);if(f.reviewed.day!==day)f.reviewed={day,words:new Set()};f.reviewed.words.add(wordId);}
function emptyFold(c,algorithm=DERIVE_VERSION){return {algorithm,book:c.books[0].id,goal:10,theme:'system',onboarded:false,reviewLimit:DEFAULT_REVIEW_LIMIT,newWords:0,examDate:'',newDays:{},bookmarks:{},reviewed:{day:'',words:new Set()},skills:{},runs:{},completed:{},unlocked:{},recommended:{},learned:new Set(),activeDays:new Set(),doneDays:{},minutes:0,xp:0,seenAttempt:new Set(),seenCompletion:new Set(),completions:new Set(),owned:new Set()};}
// Later events change the copy, never the snapshot it came from; skill records
// and attempt lists are copied the first time they change.
function forkFold(f){return {...f,reviewed:{day:f.reviewed.day,words:new Set(f.reviewed.words)},skills:{...f.skills},runs:{...f.runs},completed:{...f.completed},unlocked:{...f.unlocked},recommended:{...f.recommended},learned:new Set(f.learned),activeDays:new Set(f.activeDays),doneDays:{...f.doneDays},newDays:{...f.newDays},bookmarks:{...f.bookmarks},seenAttempt:new Set(f.seenAttempt),seenCompletion:new Set(f.seenCompletion),completions:new Set(f.completions),owned:new Set()};}
function applyEvents(c,data,events){
 const owned=data.owned;
 for(const e of events){
  if(e.type==='settings'){if(c.books.some(b=>b.id===e.book))data.book=e.book;if([5,10,15].includes(e.goal))data.goal=e.goal;if(e.onboarded)data.onboarded=true;if(THEMES.includes(e.theme))data.theme=e.theme;if(isValidReviewLimit(e.reviewLimit))data.reviewLimit=e.reviewLimit;if(isValidNewWordGoal(e.newWords))data.newWords=e.newWords;if(e.examDate===''||isDay(e.examDate))data.examDate=e.examDate;continue;}
  if(e.type==='bookmark'){if(e.on)data.bookmarks[e.wordId]=e.at;else delete data.bookmarks[e.wordId];continue;}
  if(e.type==='attempt'){
   const q=questionById(c,e.qid);if(!q)continue;const unique=e.runId+':'+e.index;if(data.seenAttempt.has(unique))continue;data.seenAttempt.add(unique);
   const row={...e,qid:q.id,correct:!e.skipped&&!e.nearMiss&&grade(q,e.answer,e.answerSenseId)};
   let rows=data.runs[e.runId];
   if(rows==null){rows=data.runs[e.runId]=[];owned.add('r'+e.runId);}else if(!owned.has('r'+e.runId)){rows=data.runs[e.runId]=[...rows];owned.add('r'+e.runId);}
   rows.push(row);
   if(e.skipped||(q.skill==='listening'&&!e.played))continue;
   const seenOn=dayKey(e.at);data.activeDays.add(seenOn);if(!data.learned.has(q.wordId)){data.learned.add(q.wordId);data.newDays[seenOn]=(data.newDays[seenOn]||0)+1;}data.minutes+=Math.min(e.durationMs||0,90000)/60000;
   const key=q.wordId+'|'+q.skill;let r=data.skills[key];
   if(r==null){r=data.skills[key]={wordId:q.wordId,skill:q.skill,count:0,correct:0,streak:0,level:0,dropDay:'',days:new Set(),lastAt:0,dueAt:0,status:'learning'};owned.add('s'+key);}
   else{if(!owned.has('s'+key)){r=data.skills[key]={...r,days:new Set(r.days)};owned.add('s'+key);}if(r.dueAt<=e.at)noteReview(data,q.wordId,e.at);}
   r.count++;r.lastAt=e.at;
   if(data.algorithm===2){scheduleV2(r,e,row.correct);continue;}
   if(row.correct&&!e.hinted){r.correct++;const day=dayKey(e.at);if(!r.days.has(day)){r.streak++;r.days.add(day);}r.dueAt=e.at+[.25,1,3,7,14,30][Math.min(Math.max(r.streak-1,0),5)]*DAY;r.status=r.streak>=3&&r.days.size>=3?'fluent':'learning';}
   else if(row.correct){r.streak=0;r.days.clear();r.dueAt=e.at+3600000;r.status='learning';}
   else{r.streak=0;r.days.clear();r.dueAt=e.at+600000;r.status='weak';}
  }
 }
 for(const e of events)if(e.type==='run_complete'){
  data.completions.add(e.runId);if(data.seenCompletion.has(e.runId))continue;
  const b=c.books.find(b=>b.id===e.bookId);if(!b)continue;const attempts=data.runs[e.runId]||[];
  let required=2,allowed=b.units.flatMap(u=>u.words),l=null;
  if(e.kind==='review')allowed=Object.keys(c.words);
  else if(e.kind==='lesson'){l=lessonsFor(b).find(x=>x.id===e.lessonId);if(!l)continue;allowed=l.words;required=l.questionCount;}
  else if(e.kind==='placement')required=Math.min(12,allowed.length);else if(e.kind==='challenge'){allowed=b.units[Math.max(0,(e.unitIndex||0)-1)].words;required=Math.min(10,allowed.length);}
  const first=firstAttempts(attempts),last=new Map();for(const a of [...attempts].sort((a,b)=>a.index-b.index))last.set(a.qid,a);
  if(first.length<required||attempts.some(a=>!allowed.includes(a.qid.split('|')[0])))continue;
  if(e.practiceVersion===2&&[...last.values()].some(a=>!a.skipped&&(!a.correct||a.hinted)))continue;
  data.seenCompletion.add(e.runId);const valid=first.filter(a=>!a.skipped&&!(a.qid.includes('|listening|')&&!a.played));const correct=valid.filter(a=>a.correct&&!a.hinted).length;const ratio=valid.length?correct/valid.length:0;
  const pass=ratio>=.8&&valid.length>=Math.ceil(required*.7);
  data.runs[e.runId]={attempts,valid:valid.length,correct,ratio,skipped:first.length-valid.length,kind:e.kind,pass,at:e.at,complete:true,bookId:b.id,lessonId:e.lessonId};
  // Counted per day so today's total follows the clock without a recount.
  if(valid.length){const day=dayKey(e.at);data.activeDays.add(day);data.doneDays[day]=(data.doneDays[day]||0)+1;}
  if(e.kind==='lesson'&&(l.kind!=='checkpoint'||pass)){if(!data.completed[l.id]){data.completed[l.id]=e.at;data.xp+=20;}}
  else if(e.kind==='review'&&valid.length)data.xp+=5;
  if(e.kind==='challenge'&&pass){data.unlocked[b.id]=Math.max(data.unlocked[b.id]||0,e.unitIndex||0);data.recommended[b.id]=e.unitIndex||0;}
  if(e.kind==='placement'){const unit=placementUnit(b,first,pass);data.unlocked[b.id]=Math.max(data.unlocked[b.id]||0,unit);data.recommended[b.id]=unit;}
 }
}
function finishFold(c,f,now){
 const today=dayKey(now);
 // Finishing every lesson of a unit (checkpoint passed) opens the next unit.
 // Unlocks only ever take the larger value, so repeating this is harmless.
 for(const b of c.books){const ls=lessonsFor(b);for(let i=0;i<b.units.length-1;i++)if(ls.filter(l=>l.unitIndex===i).every(l=>f.completed[l.id]))f.unlocked[b.id]=Math.max(f.unlocked[b.id]||0,i+1);}
 const data={algorithm:f.algorithm,book:f.book,goal:f.goal,theme:f.theme,onboarded:f.onboarded,reviewLimit:f.reviewLimit,newWords:isValidNewWordGoal(f.newWords)?f.newWords:GOAL_NEW_WORDS[f.goal]||DEFAULT_NEW_WORD_GOAL,examDate:f.examDate,newToday:f.newDays[today]||0,bookmarks:Object.entries(f.bookmarks).filter(([id])=>c.words[id]&&!c.words[id].retired).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([id])=>id),skills:f.skills,runs:f.runs,completed:f.completed,unlocked:f.unlocked,recommended:f.recommended,learned:f.learned,activeDays:f.activeDays,todayDone:f.doneDays[today]||0,minutes:f.minutes,xp:f.xp};
 // The wrong-word list: words with any skill to consolidate, latest miss first.
 const weakAt={};for(const r of Object.values(f.skills))if(r.status==='weak'&&c.words[r.wordId]&&!c.words[r.wordId].retired)weakAt[r.wordId]=Math.max(weakAt[r.wordId]||0,r.lastAt);
 data.weakWords=Object.keys(weakAt).sort((a,b)=>weakAt[b]-weakAt[a]||a.localeCompare(b));
 const due=Object.values(data.skills).filter(r=>r.dueAt<=now&&!c.words[r.wordId]?.retired).sort((a,b)=>a.dueAt-b.dueAt),words=[...new Set(due.map(r=>r.wordId))];
 // Version 2 caps today's review: words already reviewed today stay, the others
 // fill what is left of the limit, most overdue first; the rest wait.
 const reviewed=f.reviewed.day===today?f.reviewed.words:new Set();let kept=words;
 if(f.algorithm===2){let room=Math.max(0,f.reviewLimit-reviewed.size);kept=words.filter(id=>{if(reviewed.has(id))return true;if(room<=0)return false;room--;return true;});}
 const keep=new Set(kept);data.due=due.filter(r=>keep.has(r.wordId));data.dueWords=kept;data.deferredWords=words.length-kept.length;data.reviewedToday=reviewed.size;
 data.streak=0;let cursor=new Date(today+'T12:00:00+08:00').getTime();if(!data.activeDays.has(today))cursor-=DAY;while(data.activeDays.has(dayKey(cursor))){data.streak++;cursor-=DAY;}
 return data;
}
// Identifies the content a snapshot was folded with. Client catalogs gain words
// as shards load, so the word count is part of it.
function foldKey(c,algorithm){return [algorithm,c.contentVersion??'',Object.keys(c.words).length,Object.keys(c.aliases||{}).length,c.books.map(b=>b.id+':'+b.units.length).join(',')].join('|');}
// Hash of the event IDs in timeline order; a snapshot continues only when the
// first `count` events are exactly the ones it folded.
function digestIds(timeline,from,to,h=2166136261){for(let i=from;i<to;i++){const id=String(timeline[i].id);for(let j=0;j<id.length;j++)h=Math.imul(h^id.charCodeAt(j),16777619);h=Math.imul(h^10,16777619);}return h>>>0;}
function resumeFold(c,snap,timeline,key){
 if(!snap||snap.v!==SNAPSHOT_FORMAT||snap.key!==key)return null;
 const count=snap.count;if(!Number.isSafeInteger(count)||count<0||count>timeline.length)return null;
 const digest=digestIds(timeline,0,count);if(digest!==snap.digest)return null;
 const fold=snap.packed?(hash(JSON.stringify(snap.fold))===snap.check?unpackFold(c,snap.fold,timeline.slice(0,count)):null):snap.fold;
 // Zero is only the legacy sentinel for deriving words from the minute goal.
 if(!fold||!isValidReviewLimit(fold.reviewLimit)||!(fold.newWords===0||isValidNewWordGoal(fold.newWords)))return null;
 return fold?{fold,count,digest}:null;
}
// Stored form of a snapshot (plain JSON, with a checksum). Attempt rows are not
// stored: they are rebuilt from the events the snapshot covers.
export function packSnapshot(snapshot){
 if(!snapshot||snapshot.packed)return snapshot||null;
 const f=snapshot.fold;
 const fold={algorithm:f.algorithm,book:f.book,goal:f.goal,theme:f.theme,onboarded:f.onboarded,reviewLimit:f.reviewLimit,newWords:f.newWords,examDate:f.examDate,newDays:f.newDays,bookmarks:f.bookmarks,reviewed:{day:f.reviewed.day,words:[...f.reviewed.words]},completed:f.completed,unlocked:f.unlocked,recommended:f.recommended,doneDays:f.doneDays,minutes:f.minutes,xp:f.xp,learned:[...f.learned],activeDays:[...f.activeDays],seenCompletion:[...f.seenCompletion],completions:[...f.completions],
  skills:Object.values(f.skills).map(r=>({...r,days:[...r.days]})),
  runs:Object.entries(f.runs).filter(([,run])=>!Array.isArray(run)).map(([id,{attempts,...run}])=>[id,run])};
 return {v:snapshot.v,key:snapshot.key,count:snapshot.count,digest:snapshot.digest,packed:true,check:hash(JSON.stringify(fold)),fold};
}
function unpackFold(c,p,prefix){
 const list=v=>{if(!Array.isArray(v))throw new Error('快照无效');return v;};
 const map=v=>{if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('快照无效');return {...v};};
 const f=emptyFold(c,p.algorithm);
 Object.assign(f,{book:p.book,goal:p.goal,theme:p.theme,onboarded:p.onboarded,reviewLimit:p.reviewLimit,newWords:p.newWords,examDate:String(p.examDate??''),newDays:map(p.newDays),bookmarks:map(p.bookmarks),reviewed:{day:String(map(p.reviewed).day??''),words:new Set(list(p.reviewed.words))},minutes:p.minutes,xp:p.xp,completed:map(p.completed),unlocked:map(p.unlocked),recommended:map(p.recommended),doneDays:map(p.doneDays),
  learned:new Set(list(p.learned)),activeDays:new Set(list(p.activeDays)),seenCompletion:new Set(list(p.seenCompletion)),completions:new Set(list(p.completions))});
 for(const r of list(p.skills))f.skills[r.wordId+'|'+r.skill]={wordId:r.wordId,skill:r.skill,count:r.count,correct:r.correct,streak:r.streak,level:r.level,dropDay:r.dropDay,days:new Set(list(r.days)),lastAt:r.lastAt,dueAt:r.dueAt,status:r.status};
 for(const e of prefix)if(e.type==='attempt'){
  const q=questionById(c,e.qid);if(!q)continue;const unique=e.runId+':'+e.index;if(f.seenAttempt.has(unique))continue;f.seenAttempt.add(unique);
  (f.runs[e.runId]??=[]).push({...e,qid:q.id,correct:!e.skipped&&!e.nearMiss&&grade(q,e.answer,e.answerSenseId)});
 }
 for(const [id,run] of list(p.runs))f.runs[id]={attempts:f.runs[id]||[],valid:run.valid,correct:run.correct,ratio:run.ratio,skipped:run.skipped,kind:run.kind,pass:run.pass,at:run.at,complete:run.complete,bookId:run.bookId,lessonId:run.lessonId};
 f.owned=null;return f;
}
// Returns {state, snapshot, mode}. Pass the previous snapshot (in memory, or
// stored with packSnapshot) to apply only newer events; the state is always
// exactly what a full derivation of the same events gives.
export function deriveIncremental(c,events,now=Date.now(),snapshot=null,{algorithm=DERIVE_VERSION}={}){
 if(!ALGORITHMS.includes(algorithm))throw new Error('未知复习算法');
 const timeline=mergeEvents(events).filter(e=>Number.isFinite(e.at)&&e.at<=now),key=foldKey(c,algorithm);
 let resumed=null;
 if(snapshot)try{resumed=resumeFold(c,snapshot,timeline,key);}catch{resumed=null;}
 if(resumed&&timeline.slice(resumed.count).some(e=>e.type==='attempt'&&resumed.fold.completions.has(e.runId)))resumed=null;
 let fold,start=0,digest=2166136261;
 if(resumed){({fold,digest}=resumed);start=resumed.count;if(start<timeline.length)fold=forkFold(fold);}
 else fold=emptyFold(c,algorithm);
 if(start<timeline.length)applyEvents(c,fold,timeline.slice(start));
 fold.owned=null;
 return {mode:resumed?'incremental':'full',state:finishFold(c,fold,now),snapshot:{v:SNAPSHOT_FORMAT,key,count:timeline.length,digest:digestIds(timeline,start,timeline.length,digest),fold}};
}
export function derive(c,events,now=Date.now(),options){return deriveIncremental(c,events,now,null,options).state;}
export function nextLesson(c,state,bookId){const b=c.books.find(b=>b.id===bookId);const ls=lessonsFor(b);const preferred=state.recommended[bookId]||0;return ls.find(l=>l.unitIndex>=preferred&&l.unitIndex<=(state.unlocked[bookId]||0)&&!state.completed[l.id])||ls.find(l=>!state.completed[l.id]&&l.unitIndex<=(state.unlocked[bookId]||0))||ls[ls.length-1];}
export function runSummary(c,events,run){const rows=events.filter(e=>e.type==='attempt'&&e.runId===run.id).sort((a,b)=>a.index-b.index);const first=firstAttempts(rows),last=new Map();for(const row of rows)last.set(row.qid,row);const valid=first.filter(e=>!e.skipped&&!(e.qid.includes('|listening|')&&!e.played));const weak=valid.filter(e=>!grade(questionById(c,e.qid),e.answer,e.answerSenseId)||e.hinted);return {total:first.length,valid:valid.length,correct:valid.filter(e=>grade(questionById(c,e.qid),e.answer,e.answerSenseId)&&!e.hinted).length,weak:[...new Set([...last.values()].filter(e=>!e.skipped&&(!e.correct||e.hinted)).map(e=>questionById(c,e.qid)?.wordId??e.qid.split('|')[0]))],corrected:weak.filter(e=>{const a=last.get(e.qid);return a.correct&&!a.hinted;}).length,skipped:first.length-valid.length};}
