const distractorMeanings=Object.freeze({
 borrow:'借入；借用',
 invite:'邀请',
 independent:'独立的；自主的',
 careful:'小心的；仔细的',
 expensive:'昂贵的',
 resemble:'像；与……相似',
 omit:'省略；遗漏',
 restrict:'限制；约束',
 discard:'丢弃；抛弃'
});

// Labels change the presentation only; stored answers remain the original word IDs.
export function meaningChoices(catalog,question){
 if(!Array.isArray(question?.options))throw new Error('题目缺少选项');
 return question.options.map(value=>{
  const label=value===question.answer?question.meaning:catalog.words[value]?.meaning??catalog.meanings?.[value]??distractorMeanings[value];
  if(typeof label!=='string'||!label.trim())throw new Error('缺少中文释义：'+value);
  return {value,label};
 });
}
