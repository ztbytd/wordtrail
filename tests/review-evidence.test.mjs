import test from 'node:test';
import assert from 'node:assert/strict';
import {createReview,createBlindContextReview,validateReviewEvidence,EVIDENCE_PROMPT,BLIND_CONTEXT_PROMPT,applyReview,draftEntries} from '../scripts/draft-content.mjs';

const entry={id:'abbreviation',word:'abbreviation',status:'draft',senses:[{id:'abbreviation',meaning:'缩写',contexts:[{cloze:'Many students find this ____ hard to remember.',translation:'很多学生觉得这个缩写难记。'},{cloze:'The teacher explained every ____ in the reading passage.',translation:'老师解释了文章中的所有缩写。'}],distractors:['sentence','method','decision']}]};
const matrix=()=>entry.senses.flatMap(s=>s.contexts.flatMap((c,index)=>s.distractors.map(d=>({sense:s.id,context:index+1,distractor:d,filled:c.cloze.replace('____',d),plausible:false,reason:'测试桩判定，不代表语言审校'}))));

test('evidence is a complete context by distractor matrix with program-checked replacement sentences',()=>{
 assert.equal(validateReviewEvidence(entry,{matrix:matrix()}).length,6);
 const good=matrix();
 for(const invalid of [undefined,[],good.slice(1),[...good,good[0]],[good[0],good[0],...good.slice(2)],[{...good[0],filled:'A different sentence.'},...good.slice(1)],[{...good[0],plausible:'false'},...good.slice(1)],[{...good[0],reason:''},...good.slice(1)]])assert.throws(()=>validateReviewEvidence(entry,{matrix:invalid}),/矩阵/);
});

test('empty issues cannot bypass missing matrix evidence; a format retry is explicit',async()=>{
 const calls=[],review=createReview(async messages=>{calls.push(structuredClone(messages));return '{"issues":[]}';},{requireEvidence:true});
 await assert.rejects(review(entry),/cover every context-option/);assert.equal(calls.length,3);assert.equal(calls[1][0].content,BLIND_CONTEXT_PROMPT);assert.match(calls[2].at(-1).content,/complete, consistent matrix/);
 assert.equal(/\p{Script=Han}/u.test(JSON.stringify(calls[1])),false);
});

test('any plausible counterexample automatically becomes a distractor issue even when model issues is empty',async()=>{
 const qa=[],review=createBlindContextReview(async messages=>{const payload=JSON.parse(messages[1].content);return JSON.stringify({matrix:payload.contexts.flatMap(context=>context.options.map(option=>({context:context.id,option:option.id,filled:context.cloze.replace('____',option.word),plausible:['abbreviation','sentence'].includes(option.word),reason:['abbreviation','sentence'].includes(option.word)?'This sentence has an ordinary natural reading.':'This collocation has an unnatural meaning.'})))});},{onEvidence:result=>qa.push(result)}),issues=await review(entry);
 assert.equal(issues.length,2);assert.equal(issues[0].type,'distractor');assert.match(issues[0].detail,/sentence 也能填/);assert.equal(applyReview(entry,issues).entry,null);
 assert.equal(qa[0].matrix.length,8);assert.equal(qa[0].humanReviewed,false);
});

test('exact sense references are filled with display text and legacy review remains compatible',async()=>{
 const referenced={...entry,senses:[{...entry.senses[0],distractors:['sentence_ref','method','decision']}]},expected=matrix().map(row=>row.distractor==='sentence'?{...row,distractor:'sentence_ref'}:row);
 assert.equal(validateReviewEvidence(referenced,{matrix:expected},{words:{sentence_ref:{word:'sentence'}}}).length,6);
 assert.deepEqual(await createReview(async()=>'{"issues":[]}')(entry),[]);
});

test('all structurally valid semantic failures retain editable candidates without claiming review',async()=>{
 const candidates=[],issues=[{sense:'abbreviation',context:1,type:'distractor',detail:'sentence is a natural alternative'}];
 const result=await draftEntries([{word:'abbreviation'}],{request:async()=>JSON.stringify(entry),review:async()=>issues,attempts:2,onCandidate:candidate=>candidates.push(candidate)});
 assert.equal(result.accepted.length,0);assert.equal(candidates.length,2);assert.deepEqual(candidates.map(candidate=>candidate.attempt),[1,2]);
 for(const candidate of candidates){assert.equal(candidate.qaOutcome,'model-rejected');assert.equal(candidate.entry.status,'draft');assert.equal(candidate.humanReviewed,false);assert.equal(candidate.entry.senses[0].contexts.length,2);assert.match(candidate.errors[0],/sentence/);}
 assert.match(EVIDENCE_PROMPT,/牵强拟人/);assert.match(EVIDENCE_PROMPT,/不得写进issues/);
});
