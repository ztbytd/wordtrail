// Content quality checks run on the built catalog (see docs/product-plan.md 2.3).
// Errors block the build; warnings only go into content-report.md for editors.
import {optionReference,normalize} from '../shared/core.mjs';
const BLANK='____';
export const RULES={leak:'答案泄露',duplicate:'重复例句',whitespace:'空格',punctuation:'中英文标点混用',fullwidth:'全角字母或数字',distractor:'干扰项与答案同义',length:'例句长度',ending:'句末标点',similar:'相似语境','distractor-pos':'干扰项词性不一致','distractor-unit':'干扰项是同单元目标词',scope:'超纲词'};
const tokens=text=>(String(text).match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)||[]).map(t=>t.toLowerCase());
// The word itself, its listed forms and the regular inflections.
export function inflections(word,forms=[],{kind='word',caseSensitive=false,pos}={}){
 const key=value=>caseSensitive?String(value).normalize('NFKC').trim().replace(/\s+/g,' '):normalize(value),w=key(word),set=new Set([w,...forms.map(key)]);
 // Phrase inflection belongs in explicit forms (takes off / took off), and
 // abbreviations must never gain invented -s/-ed/-ing spellings.
 if(kind!=='word'||/\s/.test(w)||pos&&['adv.','prep.','conj.','pron.','det.','num.','abbr.','interj.','aux.','art.'].includes(pos))return set;
 for(const suffix of ['s','es','ed','ing'])set.add(w+suffix);
 if(w.endsWith('e')){set.add(w+'d');set.add(w.slice(0,-1)+'ing');}
 if(/[^aeiou]y$/.test(w)){set.add(w.slice(0,-1)+'ies');set.add(w.slice(0,-1)+'ied');}
 return set;
}
const escaped=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
function present(text,forms,caseSensitive){
 const normalized=String(text).normalize('NFKC').replace(/\s+/g,' ');
 return [...forms].filter(form=>new RegExp('(^|[^A-Za-z0-9])'+escaped(form)+'(?=$|[^A-Za-z0-9])',caseSensitive?'':'i').test(normalized));
}
function stems(t){
 const out=[t];
 for(const [suffix,rep] of [['ies','y'],['ied','y'],['ing',''],['ing','e'],['ed',''],['ed','e'],['es',''],['s',''],['ly','']])if(t.endsWith(suffix)&&t.length>suffix.length+2)out.push(t.slice(0,-suffix.length)+rep);
 return out;
}
const clozeKey=s=>s.toLowerCase().replace(/[^a-z_' ]/g,' ').replace(/\s+/g,' ').trim();
function overlap(a,b){const x=new Set(tokens(a)),y=new Set(tokens(b));if(!x.size||!y.size)return 0;let n=0;for(const t of x)if(y.has(t))n++;return n/(x.size+y.size-n);}

export function checkContent(c,{basicWords=null,focusIds=null}={}){
 const errors=[],warnings=[],notes=[];
 const add=(list,rule,id,message)=>list.push({rule,id,message});
 const words=Object.values(c.words),byText=new Map();
 for(const w of words){const k=w.word.toLowerCase();(byText.get(k)||byText.set(k,[]).get(k)).push(w);}
 let allowed=null;
 if(basicWords){allowed=new Set([...basicWords].map(t=>t.toLowerCase()));for(const w of words){for(const t of inflections(w.word,[...(w.forms||[]),...(w.variants||[])],w))for(const token of tokens(t))allowed.add(token);for(const d of w.distractors)for(const token of tokens(optionReference(c,d).word))allowed.add(token);}}
 else notes.push('未提供基础词表 content/basic-words.txt，已跳过超纲词检查。');
 const seen=new Map(),focus=focusIds?new Set(focusIds):null;
 if(focus)for(const w of words)if(!focus.has(w.id))for(const [index,ctx] of w.contexts.entries())seen.set(clozeKey(ctx.cloze),w.id+' 语境'+(index+1));
 for(const w of words){
  if(focus&&!focus.has(w.id))continue;
  const own=inflections(w.word,[...(w.forms||[]),...(w.variants||[])],w);
  for(const [i,ctx] of w.contexts.entries()){
   const where='语境'+(i+1)+'：',cloze=ctx.cloze,tr=ctx.translation;
   const leaked=present(cloze.replace(BLANK,' '),own,w.caseSensitive);
   if(leaked.length)add(errors,'leak',w.id,where+'例句其他位置出现答案 '+leaked.join(', '));
   const inTranslation=present(tr,own,w.caseSensitive);
   if(inTranslation.length)add(errors,'leak',w.id,where+'译文出现答案 '+inTranslation.join(', '));
   if(/^\s|\s$|\s{2,}/.test(cloze)||/^\s|\s$/.test(tr))add(errors,'whitespace',w.id,where+'首尾空格或连续空格');
   if(/[　-〿＀-￯一-鿿]/.test(cloze))add(errors,'punctuation',w.id,where+'英文例句含中文或全角字符');
   if(/[,!?;:()]|(?<!\d)\.(?!\d)/.test(tr))add(errors,'punctuation',w.id,where+'译文含英文标点');
   if(/[０-９Ａ-Ｚａ-ｚ]/.test(tr))add(errors,'fullwidth',w.id,where+'译文含全角字母或数字');
   const n=cloze.trim().split(/\s+/).length;
   if(n<6||n>18)add(warnings,'length',w.id,where+'例句 '+n+' 个词，建议 6–18 个');
   const end=cloze.trim().replace(/["']$/,'').slice(-1),trEnd=tr.trim().replace(/[”’]$/,'').slice(-1);
   if(!'.?!'.includes(end)||!'。？！'.includes(trEnd))add(warnings,'ending',w.id,where+'例句或译文缺少句末标点');
   else if((end==='?')!==(trEnd==='？'))add(warnings,'ending',w.id,where+'例句与译文的问号不一致');
   const key=clozeKey(cloze);
   if(seen.has(key))add(errors,'duplicate',w.id,where+'与 '+seen.get(key)+' 的例句相同');else seen.set(key,w.id+' 语境'+(i+1));
   if(allowed){const out=[...new Set(tokens(cloze.replace(BLANK,' ')).filter(t=>!stems(t).some(s=>allowed.has(s))))];if(out.length)add(warnings,'scope',w.id,where+'不在已学词和基础词表中 '+out.join(', '));}
  }
  for(let i=0;i<w.contexts.length;i++)for(let j=i+1;j<w.contexts.length;j++){const r=overlap(w.contexts[i].cloze,w.contexts[j].cloze);if(r>=.7)add(warnings,'similar',w.id,'语境'+(i+1)+'与语境'+(j+1)+'用词重合 '+Math.round(r*100)+'%');}
  for(const d of w.distractors){
   const ref=optionReference(c,d),senses=c.words[ref.id]?[c.words[ref.id]]:byText.get(normalize(ref.word))||[];
   if(senses.some(s=>s.meaning===w.meaning))add(errors,'distractor',w.id,'干扰项 '+d+' 的释义与答案相同');
   if(w.pos){const pos=[...new Set(senses.map(s=>s.pos).filter(Boolean))];if(pos.length&&!pos.includes(w.pos))add(warnings,'distractor-pos',w.id,'干扰项 '+d+' 的词性 '+pos.join('/')+' 与答案 '+w.pos+' 不一致');}
  }
 }
 for(const b of c.books)for(const u of b.units){
  const inUnit=new Set(u.words.map(id=>c.words[id]?.word.toLowerCase()).filter(Boolean));
  for(const id of u.words){const w=c.words[id];if(!w||focus&&!focus.has(id))continue;for(const d of w.distractors){const text=optionReference(c,d).word.toLowerCase();if(text!==w.word.toLowerCase()&&inUnit.has(text))add(warnings,'distractor-unit',id,'干扰项 '+d+' 也是 '+b.id+'/'+u.id+' 的目标词，学过后容易被直接排除');}}
 }
 return {errors,warnings,notes};
}

export function renderReport(result,{contentVersion=''}={}){
 const lines=['# 内容校验报告','','内容版本：'+(contentVersion||'-'),'','错误 '+result.errors.length+' 条，警告 '+result.warnings.length+' 条。错误会阻止构建，警告供编辑逐条处理。',''];
 for(const note of result.notes)lines.push('> '+note,'');
 for(const [title,list] of [['错误',result.errors],['警告',result.warnings]]){
  lines.push('## '+title+'（'+list.length+'）','');
  if(!list.length){lines.push('无。','');continue;}
  const groups=new Map();for(const item of list)(groups.get(item.rule)||groups.set(item.rule,[]).get(item.rule)).push(item);
  for(const [rule,items] of groups){lines.push('### '+(RULES[rule]||rule)+'（'+items.length+'）','');for(const item of items)lines.push('- `'+item.id+'` '+item.message);lines.push('');}
 }
 return lines.join('\n');
}
