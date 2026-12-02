import {optionReference} from './core.mjs';

// Labels change the presentation only; stored answers remain the original word IDs.
export function questionChoices(catalog,question,{meaning=false}={}){
 if(!Array.isArray(question?.options))throw new Error('题目缺少选项');
 const refs=Array.isArray(question.optionRefs)&&question.optionRefs.length===question.options.length&&question.optionRefs.every((ref,index)=>typeof ref?.id==='string'&&ref.word===question.options[index])?question.optionRefs:null;
 return question.options.map((value,index)=>{
  const ref=refs?.[index],resolved=ref?{...optionReference(catalog,ref.id),...ref}:optionReference(catalog,value);
  const target=ref?ref.id===question.answerId:value===question.answer;
  const label=meaning?(target?question.meaning:resolved.meaning):resolved.word;
  if(typeof label!=='string'||!label.trim())throw new Error('缺少中文释义：'+(ref?.id||value));
  return {value:ref?'@sense:'+ref.id:value,label,...ref&&{word:resolved.word}};
 });
}
export function meaningChoices(catalog,question){return questionChoices(catalog,question,{meaning:true});}
