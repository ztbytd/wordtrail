import test from 'node:test';
import assert from 'node:assert/strict';
import {
 buildCandidateBank,compactGenerationMessages,compactGenerationSchema,
 normalizeBatch,checkReadyDraft,prepareCompactReview,parseCompactReview,
 compactReviewSchema,COMPACT_PROTOCOL_HASH
} from '../scripts/vocabulary-batch-protocol.mjs';

const item={id:'speed_lexeme',word:'accelerate',hint:'v. 加速；加快',reference:{referenceMeanings:['加速；加快'],source:'not-for-prompt'},sourceRefs:[{secretSourceMetadata:'must-not-send'}]};
const publishedBase={contexts:[{cloze:'Please ____ this item before the meeting.',translation:'请在会议前处理这个物品。'},{cloze:'We must ____ the document before lunch.',translation:'我们必须在午饭前处理这份文件。'}],distractors:['contain','define','identify']};
const verb=(id,meaning,extra={})=>({...publishedBase,id,word:id,pos:'v.',meaning,...extra});
const publishedWords={
 contain:verb('contain','包含；含有'),define:verb('define','定义；明确'),identify:verb('identify','识别；确认'),recommend:verb('recommend','推荐；建议'),
 purchase:verb('purchase','购买'),hire:verb('hire','雇用；租用'),determine:verb('determine','决定；确定'),deliver:verb('deliver','递送；发表'),
 apartment:{...publishedBase,id:'apartment',word:'apartment',pos:'n.',meaning:'公寓'}
};
function rawEntry(id=item.id){return {id,phonetic:{us:'/əkˈseləreɪt/',uk:'/əkˈseləreɪt/'},forms:['accelerates','accelerated','accelerating'],sense:{pos:'v.',meaning:'加速；加快',contexts:[
 {cloze:"Press this pedal to ____, increasing the car's speed.",translation:'踩下这个踏板，让汽车加速。'},
 {cloze:'The train began to ____ and soon reached a higher speed.',translation:'火车开始加速，很快达到了更高的速度。'},
 {cloze:'The runner needed to ____ to reach the finish line sooner.',translation:'那名跑步者需要加速，才能更早到达终点。'}
 ],distractors:['contain','define','identify'],collocations:['accelerate growth']}};}
const bank=()=>buildCandidateBank([item],{publishedWords});
const draft=()=>normalizeBatch({entries:[rawEntry()]},[item],{publishedWords,candidateBank:bank()})[0];
const responseFor=prepared=>({rows:prepared.manifest.rows.map(row=>({id:row.id,chosen:[row.expectedChoiceId],reason:''}))});

test('bank is deterministic, published-only and excludes all target spellings and variants',()=>{
 const words={...publishedWords,
  target:verb('accelerate','使加速'),homograph:verb('accelerate','促进'),variant:verb('speedup','加快'),
  inverseVariant:verb('hasten','催促',{variants:['accelerate']}),
  referenceOnly:verb('referenceOnly','参考释义',{status:'draft'}),
  glossOnly:{id:'glossOnly',word:'glossOnly',pos:'v.',meaning:'只有参考释义'},
  empty:verb('empty',' '),englishOnly:verb('englishOnly','undefined'),retired:verb('retired','退役',{retired:true}),
  untyped:verb('untyped','词性缺失',{pos:undefined})
 };
 const a=buildCandidateBank([{...item,variants:['speedup']}],{publishedWords:words,seed:'same'});
 const b=buildCandidateBank([{...item,variants:['speedup']}],{publishedWords:words,seed:'same'});
 assert.deepEqual(a,b);assert.equal(a.length,8);
 assert(a.every(ref=>Object.hasOwn(publishedWords,ref.id)&&ref.pos==='v.'));
 assert.equal(new Set(a.map(ref=>ref.word)).size,a.length);
 assert.equal(new Set(a.map(ref=>ref.meaning)).size,a.length);
});

test('bank cap, same-pos supply and batch size fail before a request',()=>{
 assert.throws(()=>buildCandidateBank(Array.from({length:6},(_,i)=>({...item,id:'item'+i,word:'word'+i})),{publishedWords}),/1 至 5/);
 assert.throws(()=>buildCandidateBank([item],{publishedWords,maxCandidates:25}),/24/);
 assert.throws(()=>buildCandidateBank([{...item,hint:'adv. 在国外'}],{publishedWords}),/候选不足/);
 assert.throws(()=>buildCandidateBank([{...item,hint:''}],{publishedWords}),/词性参考/);
 assert.throws(()=>buildCandidateBank([item],{publishedWords:{only:publishedWords.contain}}),/候选不足/);
});

test('generation messages include only the current references and a bounded candidate bank',()=>{
 const messages=compactGenerationMessages([item],{publishedWords,candidateBank:bank()});
 const payload=JSON.parse(messages[1].content);
 assert.deepEqual(payload.words[0].reference,{pos:'v.',meanings:['加速；加快'],notes:'v. 加速；加快'});
 assert.equal(payload.bank.length,8);
 assert(!JSON.stringify(messages).includes('secretSourceMetadata'));
 assert(!JSON.stringify(messages).includes('not-for-prompt'));
 assert(!JSON.stringify(messages).includes('sourceRefs'));
 assert(!JSON.stringify(messages).includes('apartment'));
 assert(Buffer.byteLength(JSON.stringify(messages),'utf8')<5000);
 const schema=compactGenerationSchema([item],{publishedWords,candidateBank:bank()});
 assert.equal(schema.properties.entries.maxItems,1);
 assert.deepEqual(schema.properties.entries.items.properties.id.enum,[item.id]);
 assert.equal(schema.properties.entries.items.properties.sense.properties.contexts.minItems,3);
 assert.equal(schema.properties.entries.items.properties.sense.properties.distractors.maxItems,3);
});
test('an explicit taught sense overrides broad dictionary meanings in the actual model payload',()=>{
 const narrow={...item,meaning:'打败；战胜',hint:'v. 仅讲战胜对手，不取敲打义',reference:{referenceMeanings:['v. 打败；敲打；搅拌']}};
 const payload=JSON.parse(compactGenerationMessages([narrow],{publishedWords,candidateBank:bank()})[1].content);
 assert.equal(payload.words[0].reference.taughtMeaning,'打败；战胜');assert.deepEqual(payload.words[0].reference.meanings,['打败；战胜']);assert.equal(payload.words[0].reference.notes,narrow.hint);
});

test('explicit per-word pools retain the exact published union and travel with each requested word',()=>{
 const a={...item,candidateIds:['contain','define','identify','determine']};
 const b={...item,id:'abandon',word:'abandon',candidateIds:['recommend','purchase','hire','deliver']};
 const candidates=buildCandidateBank([a,b],{publishedWords,seed:'curated'});
 assert.deepEqual(candidates.map(ref=>ref.id).sort(),[...a.candidateIds,...b.candidateIds].sort());
 const payload=JSON.parse(compactGenerationMessages([a,b],{publishedWords,candidateBank:candidates})[1].content);
 assert.deepEqual(payload.words[0].allowedDistractors,a.candidateIds);
 assert.deepEqual(payload.words[1].allowedDistractors,b.candidateIds);
 const second=rawEntry(b.id);second.sense.distractors=['recommend','purchase','hire'];
 assert.equal(normalizeBatch({entries:[rawEntry(),second]},[a,b],{publishedWords,candidateBank:candidates}).length,2);
 const escaped=rawEntry();escaped.sense.distractors=['contain','define','recommend'];
 assert.throws(()=>normalizeBatch({entries:[escaped,second]},[a,b],{publishedWords,candidateBank:candidates}),/子池外/);
 const trimmed=candidates.filter(ref=>ref.id!=='determine');
 assert.throws(()=>compactGenerationMessages([a,b],{publishedWords,candidateBank:trimmed}),/不在银行/);
});

test('curated pools reject short, duplicate, unpublished, wrong-pos and target IDs before a call',()=>{
 const valid=['contain','define','identify','recommend'];
 for(const candidateIds of [null,[],valid.slice(0,3),['contain','contain','define','identify'],['contain','define','identify','unknown'],['contain','define','identify','apartment']]){
  assert.throws(()=>buildCandidateBank([{...item,candidateIds}],{publishedWords}));
 }
 assert.throws(()=>buildCandidateBank([{...item,candidateIds:valid}],{publishedWords:{...publishedWords,recommend:{...publishedWords.recommend,status:'draft'}}}),/已发布/);
 assert.throws(()=>buildCandidateBank([{...item,candidateIds:valid}],{publishedWords:{...publishedWords,recommend:{...publishedWords.recommend,meaning:''}}}),/已发布/);
 const knownTarget={...publishedWords,target_other_sense:verb('accelerate','促进')};
 assert.throws(()=>buildCandidateBank([{...item,candidateIds:['contain','define','identify','target_other_sense']}],{publishedWords:knownTarget}),/目标/);
});

test('explicit candidate union cannot exceed the configured or global bank cap',()=>{
 const words=Object.fromEntries(Array.from({length:25},(_,i)=>['candidate'+i,verb('candidate'+i,'候选释义'+i)]));
 const items=Array.from({length:5},(_,i)=>({...item,id:'target'+i,word:'target'+i,candidateIds:Array.from({length:5},(_,j)=>'candidate'+(i*5+j))}));
 assert.throws(()=>buildCandidateBank(items,{publishedWords:words}),/union.*24/);
 const a={...item,candidateIds:['contain','define','identify','determine']};
 const b={...item,id:'abandon',word:'abandon',candidateIds:['recommend','purchase','hire','deliver']};
 assert.throws(()=>buildCandidateBank([a,b],{publishedWords,maxCandidates:7}),/union.*7/);
});

test('mixed explicit and automatic inputs preserve the curated IDs and fill compatible auto choices',()=>{
 const a={...item,candidateIds:['contain','define','identify','determine']};
 const b={...item,id:'abandon',word:'abandon'};
 const candidates=buildCandidateBank([a,b],{publishedWords,seed:'mixed'});
 assert(a.candidateIds.every(id=>candidates.some(ref=>ref.id===id)));assert.equal(candidates.length,8);
 const payload=JSON.parse(compactGenerationMessages([a,b],{publishedWords,candidateBank:candidates})[1].content);
 assert.deepEqual(payload.words[0].allowedDistractors,a.candidateIds);
 assert.deepEqual(new Set(payload.words[1].allowedDistractors),new Set(candidates.map(ref=>ref.id)));
});

test('a batch cannot reuse an unordered distractor triple, including automatic-bank inputs',()=>{
 const a={...item,candidateIds:['contain','define','identify','recommend']};
 const b={...item,id:'abandon',word:'abandon',candidateIds:[...a.candidateIds]};
 const candidates=buildCandidateBank([a,b],{publishedWords});
 const second=rawEntry(b.id);second.sense.distractors=['identify','contain','define'];
 assert.throws(()=>normalizeBatch({entries:[rawEntry(),second]},[a,b],{publishedWords,candidateBank:candidates}),/三元组/);
 second.sense.distractors=['contain','define','recommend'];
 assert.equal(normalizeBatch({entries:[rawEntry(),second]},[a,b],{publishedWords,candidateBank:candidates}).length,2);
 const auto=[item,{...b,candidateIds:undefined}],automaticBank=buildCandidateBank(auto,{publishedWords});
 second.sense.distractors=['identify','define','contain'];
 assert.throws(()=>normalizeBatch({entries:[rawEntry(),second]},auto,{publishedWords,candidateBank:automaticBank}),/三元组/);
});

test('bank is validated against the published catalog rather than trusted as reference data',()=>{
 const fake=[...bank(),{id:'reference_id',word:'referenceword',pos:'v.',meaning:'仅供参考'}];
 assert.throws(()=>compactGenerationMessages([item],{publishedWords,candidateBank:fake}),/已发布/);
 const changed=bank();changed[0]={...changed[0],meaning:'被参考覆盖'};
 assert.throws(()=>normalizeBatch({entries:[rawEntry()]},[item],{publishedWords,candidateBank:changed}),/不一致/);
});

test('normalization restores requested IDs and draft workflow, never model identity/status',()=>{
 const entry=draft();
 assert.equal(entry.id,item.id);assert.equal(entry.word,item.word);assert.equal(entry.status,'draft');
 assert.equal(entry.senses[0].id,item.id);assert.deepEqual(entry.senses[0].contexts.map(c=>c.level),[1,2,3]);
 assert.equal(entry.humanReviewed,undefined);assert.equal(entry.sourceRefs,undefined);
 const bad=rawEntry();bad.status='published';
 assert.throws(()=>normalizeBatch({entries:[bad]},[item],{publishedWords,candidateBank:bank()}),/未知字段/);
 assert.throws(()=>normalizeBatch({entries:[rawEntry('wrong')]},[item],{publishedWords,candidateBank:bank()}),/未知或重复/);
 assert.throws(()=>normalizeBatch({entries:[]},[item],{publishedWords,candidateBank:bank()}),/条目数/);
});

test('normalization rejects missing contexts, outside-bank IDs, duplicate IDs and wrong pos',()=>{
 const cases=[
  value=>value.sense.contexts.pop(),value=>value.sense.distractors.splice(1,1,'not_published'),
  value=>value.sense.distractors.splice(1,1,'contain'),value=>value.sense.pos='n.'
 ];
 for(const change of cases){const value=rawEntry();change(value);assert.throws(()=>normalizeBatch({entries:[value]},[item],{publishedWords,candidateBank:bank()}));}
});

test('ready checks every meaning option, not a sampled question subset',()=>{
 const entry=draft(),before=structuredClone(entry);
 const passed=checkReadyDraft(entry,{publishedWords,candidateBank:bank()});
 assert.equal(passed.ok,true,passed.errors.join(';'));assert.equal(passed.humanReviewed,false);assert.equal(passed.publicationApproved,false);
 assert.deepEqual(entry,before);
 const missing=checkReadyDraft(entry,{publishedWords:{...publishedWords,identify:{...publishedWords.identify,meaning:''}}});
 assert.equal(missing.ok,false);assert(missing.errors.some(e=>/释义/.test(e)));
 const duplicate=checkReadyDraft(entry,{publishedWords:{...publishedWords,identify:{...publishedWords.identify,meaning:publishedWords.define.meaning}}});
 assert.equal(duplicate.ok,false);assert(duplicate.errors.some(e=>/中文释义/.test(e)));
 const wrongPos=checkReadyDraft(entry,{publishedWords:{...publishedWords,identify:{...publishedWords.identify,pos:'n.'}}});
 assert.equal(wrongPos.ok,false);assert(wrongPos.errors.some(e=>/词性/.test(e)));
});

test('unpublished glosses and malformed same-batch references cannot make a draft ready',()=>{
 const entry=draft();entry.senses[0].distractors[0]='dependency';
 const partial={id:'dependency',word:'contain',meaning:'包含；含有',pos:'v.',status:'draft'};
 const result=checkReadyDraft(entry,{publishedWords,batchEntries:[partial]});
 assert.equal(result.ok,false);assert(result.errors.some(e=>/dependency/.test(e)));
 const unpublished=checkReadyDraft(draft(),{publishedWords:{...publishedWords,contain:{...publishedWords.contain,status:'draft'}}});
 assert.equal(unpublished.ok,false);
});

test('complete same-batch draft dependencies can be practiced but do not become published bank candidates',()=>{
 const entry=draft();entry.senses[0].distractors[0]='dependency';
 const dependency={...draft(),id:'dependency',word:'enclose',forms:[],senses:[{...draft().senses[0],id:'dependency',meaning:'围住；封入',contexts:[
  {cloze:'They will ____ the garden with a high fence.',translation:'他们将用一道高围栏围住花园。'},
  {cloze:'Please ____ the small card inside this envelope.',translation:'请把这张小卡片装进这个信封。'},
  {cloze:'We must ____ the courtyard before the animals arrive.',translation:'我们必须在动物到来前围住院子。'}
 ]}]};
 const ready=checkReadyDraft(entry,{publishedWords,batchEntries:[dependency]});
 assert.equal(ready.ok,true,ready.errors.join(';'));assert.deepEqual(ready.dependencies,['dependency']);
 const generation=rawEntry();generation.sense.distractors[0]='dependency';
 assert.throws(()=>normalizeBatch({entries:[generation]},[item],{publishedWords,candidateBank:bank()}),/银行外/);
 dependency.senses[0].contexts[0].cloze='They ____.';
 assert.equal(checkReadyDraft(entry,{publishedWords,batchEntries:[dependency]}).ok,false);
});

test('ready gate blocks forms phrases and requested/published ID collisions',()=>{
 const entry=draft();entry.forms.push('more accelerate');
 assert.equal(checkReadyDraft(entry,{publishedWords}).ok,false);
 const collision=checkReadyDraft(draft(),{publishedWords:{...publishedWords,[item.id]:verb('unrelated','其他词')}});
 assert.equal(collision.ok,false);assert(collision.errors.some(e=>/冲突/.test(e)));
});

test('broken transitive batch dependencies and non-Chinese output are not accepted',()=>{
 const entry=draft();entry.senses[0].distractors[0]='dependency';
 const dependency={...draft(),id:'dependency',word:'enclose',forms:[],senses:[{...draft().senses[0],id:'dependency',meaning:'围住；封入',distractors:['leaf','define','identify'],contexts:[
  {cloze:'They will ____ the garden with a high fence.',translation:'他们将用一道高围栏围住花园。'},
  {cloze:'Please ____ the small card inside this envelope.',translation:'请把这张小卡片装进这个信封。'},
  {cloze:'We must ____ the courtyard before the animals arrive.',translation:'我们必须在动物到来前围住院子。'}
 ]}]};
 const leaf={...draft(),id:'leaf',word:'adjust',forms:[],senses:[{...draft().senses[0],id:'leaf',meaning:'调整',contexts:[
  {cloze:'Please ____.',translation:'请调整。'},
  {cloze:'We can ____ the height of the seat.',translation:'我们可以调整座椅的高度。'},
  {cloze:'You should ____ the volume before the meeting.',translation:'你应该在会议前调整音量。'}
 ]}]};
 const result=checkReadyDraft(entry,{publishedWords,batchEntries:[dependency,leaf]});
 assert.equal(result.ok,false);assert(result.errors.some(error=>/同批依赖不可练/.test(error)));
 const english=draft();english.senses[0].meaning='increase speed';assert.equal(checkReadyDraft(english,{publishedWords}).ok,false);
 const translation=draft();translation.senses[0].contexts[0].translation='踩下 pedal 让汽车加速。';assert.equal(checkReadyDraft(translation,{publishedWords}).ok,false);
});

test('blind review hides target metadata and Chinese, with opaque IDs and varying answer positions',()=>{
 const entry=draft(),prepared=prepareCompactReview([entry],{publishedWords,seed:'blind-fixed'});
 const payload=JSON.parse(prepared.messages[1].content),serialized=JSON.stringify(prepared.messages);
 assert(!/[\u3400-\u9fff]/u.test(serialized));assert(!serialized.includes(item.id));assert(!serialized.includes('expectedChoiceId'));
 assert(!serialized.includes('entryHash'));assert(!serialized.includes('translation'));assert(!Object.hasOwn(payload,'meaning'));
 assert.equal(payload.rows.length,3);
 assert(payload.rows.every(row=>/^c_[a-f0-9]{24}$/.test(row.id)&&Object.keys(row).join(',')==='id,sentence,choices'));
 assert(payload.rows.flatMap(row=>row.choices).every(choice=>/^o_[a-f0-9]{24}$/.test(choice.id)&&Object.keys(choice).join(',')==='id,word'));
 assert.equal(new Set(payload.rows.flatMap(row=>row.choices.map(choice=>choice.id))).size,12);
 const positions=new Set();for(let i=0;i<8;i++){const next=prepareCompactReview([entry],{publishedWords,seed:'position-'+i});for(const row of next.manifest.rows)positions.add(row.choices.findIndex(c=>c.id===row.expectedChoiceId));}
 assert(positions.size>1);
 assert.deepEqual(prepared,prepareCompactReview([entry],{publishedWords,seed:'blind-fixed'}));
 assert.match(prepared.protocolHash,/^[a-f0-9]{64}$/);assert.equal(prepared.protocolHash,COMPACT_PROTOCOL_HASH);
});

test('normal singleton rows pass and never grant human/publication approval',()=>{
 const prepared=prepareCompactReview([draft()],{publishedWords,seed:'review'}),result=parseCompactReview(JSON.stringify(responseFor(prepared)),prepared.manifest);
 assert.equal(result.ok,true);assert.deepEqual(result.issues,[]);assert.equal(result.judgements.length,3);
 assert.equal(result.humanReviewed,false);assert.equal(result.publicationApproved,false);
 assert.deepEqual(compactReviewSchema().properties.rows.items.required,['id','chosen','reason']);
});

test('multi-answer, no-answer and wrong singleton all fail using local answer mapping',()=>{
 const prepared=prepareCompactReview([draft()],{publishedWords,seed:'anomalies'}),response=responseFor(prepared);
 const [a,b,c]=prepared.manifest.rows;
 response.rows[0].chosen=[a.expectedChoiceId,a.choices.find(choice=>choice.id!==a.expectedChoiceId).id];response.rows[0].reason='Both are ordinary readings.';
 response.rows[1].chosen=[];response.rows[1].reason='No choice fits the sentence.';
 response.rows[2].chosen=[c.choices.find(choice=>choice.id!==c.expectedChoiceId).id];
 const result=parseCompactReview(response,prepared.manifest);
 assert.equal(result.ok,false);assert.deepEqual(result.issues.map(e=>e.type),['multiple-answers','no-answer','wrong-answer']);
 assert(result.issues.every(issue=>issue.entryId===item.id));
});

test('invalid reviews cannot omit or duplicate contexts, invent choices or exceed short reason',()=>{
 const prepared=prepareCompactReview([draft()],{publishedWords,seed:'invalid'});
 const mutations=[
  value=>value.rows.pop(),value=>value.rows.push(value.rows[0]),value=>value.rows[1].id=value.rows[0].id,
  value=>value.rows[0].id='unknown',value=>value.rows[0].chosen=['invented'],
  value=>value.rows[0].chosen.push(value.rows[0].chosen[0]),value=>value.rows[0].reason='x'.repeat(121),
  value=>{value.rows[0].chosen=[];value.rows[0].reason='';},value=>value.rows[0].ignored=true
 ];
 for(const mutate of mutations){const value=responseFor(prepared);mutate(value);assert.throws(()=>parseCompactReview(value,prepared.manifest));}
 assert.throws(()=>parseCompactReview(responseFor(prepared),{...prepared.manifest,protocolHash:'old'}),/manifest/);
});
