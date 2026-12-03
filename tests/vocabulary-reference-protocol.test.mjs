import test from 'node:test';
import assert from 'node:assert/strict';
import {validateEntries} from '../shared/core.mjs';
import {
 validateReferenceBank,buildReferenceCandidateBank,referenceGenerationMessages,referenceGenerationSchema,
 normalizeReferenceBatch,checkReferenceDraft,checkReferenceClosure,prepareReferenceReview,parseReferenceReview,
 REFERENCE_PROTOCOL_HASH,hasUntranslatedLatin
} from '../scripts/vocabulary-reference-protocol.mjs';

const source=id=>[{sourceId:'official-fixture',scopeId:'fixture',entryId:'row-'+id,page:1}];
const candidate=(id,pos,meaning)=>({id,word:id,pos,meaning,status:'reference',sourceRefs:source(id)});
const bank=[candidate('very','adv.','非常'),candidate('quite','adv.','相当'),candidate('rather','adv.','颇为'),candidate('often','adv.','经常')];
const item={id:'abroad',word:'abroad',pos:'adv.',meaning:'在国外',sourceRefs:source('abroad'),candidateIds:['very','quite','rather','often']};
function raw(id='abroad',meaning='在国外',contexts=[
 ["After leaving her home country, she went ____ to study in Canada.",'她离开祖国，前往加拿大留学。'],
 ['My brother lives ____, so we must cross a border to visit him.','我的兄弟住在国外，所以我们探望他必须越过国境。'],
 ['The company will expand ____ by opening its first office outside its home country.','这家公司将在本国以外开设首个办事处，从而向国外扩展业务。']
]){return {id,phonetic:{us:'/fixture/',uk:'/fixture/'},forms:[],sense:{pos:'adv.',meaning,contexts:contexts.map(([cloze,translation])=>({cloze,translation})),distractors:['very','quite','rather'],collocations:[]}};}
const draft=()=>normalizeReferenceBatch({entries:[raw()]},[item],{referenceBank:bank})[0];
const goodReview=prepared=>({rows:prepared.manifest.rows.map(row=>({id:row.id,chosen:[row.expectedChoiceId],reason:''}))});

test('necessary Chinese X-ray notation is allowed without exempting untranslated Latin words',()=>{
 for(const value of ['X射线','拍X光','X线检查','医生安排拍X光。'])assert.equal(hasUntranslatedLatin(value),false,value);
 for(const value of ['X-ray','hello','X光 hello','EX光','x光','X射线ray'])assert.equal(hasUntranslatedLatin(value),true,value);
 assert.equal(validateReferenceBank([candidate('radiography','n.','X光检查')])[0].meaning,'X光检查');
 assert.throws(()=>validateReferenceBank([candidate('radiography','n.','hello检查')]));
});

test('X射线 meanings and X光 translations pass the reference gate while English and target leakage still fail',()=>{
 const refs=[candidate('thermometer','n.','温度计'),candidate('syringe','n.','注射器'),candidate('stethoscope','n.','听诊器'),candidate('bandage','n.','绷带')];
 const target={id:'x-ray',word:'x-ray',pos:'n.',meaning:'X射线',sourceRefs:source('x-ray')};
 assert.equal(JSON.parse(referenceGenerationMessages([target],{referenceBank:refs})[1].content).words[0].reference.taughtMeaning,'X射线');
 const value=raw('x-ray','X射线',[
  ['The doctor ordered an ____ to check for broken bones.','医生安排拍X光，检查是否有骨折。'],
  ['An ____ can reveal fractures hidden beneath the skin.','X光检查能显示皮肤下面隐藏的骨折。'],
  ['The technician took an ____ of her injured wrist.','技术员给她受伤的手腕拍了X线片。']
 ]);value.sense.pos='n.';value.forms=['x-rays'];value.sense.distractors=['thermometer','syringe','bandage'];
 const entry=normalizeReferenceBatch({entries:[value]},[target],{referenceBank:refs})[0];
 const checked=checkReferenceDraft(entry,{referenceBank:refs,item:target});assert.equal(checked.ok,true,checked.errors.join(';'));assert.equal(checked.requiresClosure,true);
 const english=structuredClone(entry);english.senses[0].contexts[0].translation='医生说 hello 后安排检查。';assert.equal(checkReferenceDraft(english,{referenceBank:refs,item:target}).ok,false);
 const leaked=structuredClone(entry);leaked.senses[0].contexts[0].translation='医生安排了 x-ray 检查。';const blocked=checkReferenceDraft(leaked,{referenceBank:refs,item:target});assert.equal(blocked.ok,false);assert(blocked.errors.some(error=>/答案/.test(error)));
 const englishLeak=structuredClone(entry);englishLeak.senses[0].contexts[0].cloze='The x-ray image shows ____ inside the damaged wrist.';assert(checkReferenceDraft(englishLeak,{referenceBank:refs,item:target}).errors.some(error=>/答案/.test(error)));
 assert.throws(()=>referenceGenerationMessages([{...target,meaning:'X-ray检查'}],{referenceBank:refs}));
});

test('reference candidates require real provenance and cannot impersonate full published words',()=>{
 const before=structuredClone(bank),parsed=validateReferenceBank(bank);
 assert.deepEqual(bank,before);assert(parsed.every(ref=>ref.status==='reference'&&!Object.hasOwn(ref,'contexts')));
 for(const change of [ref=>ref.status='published',ref=>ref.sourceRefs=[],ref=>ref.meaning='',ref=>ref.pos='unknown',ref=>ref.contexts=[]]){
  const changed=structuredClone(bank);change(changed[0]);assert.throws(()=>validateReferenceBank(changed));
 }
 assert.throws(()=>validateReferenceBank([...bank,bank[0]]),/重复/);
});

test('a source-backed adv bank can be built without existing practice contexts',()=>{
 const built=buildReferenceCandidateBank([item],{references:bank,seed:'test'});
 assert.deepEqual(new Set(built.map(ref=>ref.id)),new Set(item.candidateIds));assert(built.every(ref=>ref.sourceRefs[0].sourceId==='official-fixture'));
 const messages=referenceGenerationMessages([item],{referenceBank:built}),payload=JSON.parse(messages[1].content);
 assert.equal(payload.bankIsPublished,false);assert.equal(payload.dependenciesRequireCompleteDrafts,true);assert.deepEqual(payload.words[0].allowedDistractors,item.candidateIds);
 assert(payload.bank.every(ref=>ref.status==='reference'));assert(!JSON.stringify(messages).includes('official-fixture'));
 const schema=referenceGenerationSchema([item],{referenceBank:built});assert.equal(schema.properties.entries.items.properties.sense.properties.contexts.minItems,3);
 assert.equal(schema.properties.entries.items.properties.sense.properties.distractors.maxItems,3);
});

test('normalized entries are genuine draft-schema data, while candidate provenance stays in sidecar checks',()=>{
 const entry=draft(),before=structuredClone(bank),check=checkReferenceDraft(entry,{referenceBank:bank,item});
 assert.deepEqual(validateEntries([entry]),[]);assert.equal(entry.status,'draft');assert.equal(entry.candidateSources,undefined);assert.equal(entry.dependenciesPending,undefined);
 assert.equal(check.ok,true,check.errors.join(';'));assert.equal(check.dependenciesPending.length,3);assert.equal(check.candidateSources.length,3);
 assert.equal(check.candidateSources[0].status,'reference');assert.equal(check.candidateSources[0].sourceRefs[0].sourceId,'official-fixture');
 assert.equal(check.dependenciesClosed,false);assert.equal(check.requiresClosure,true);assert.equal(check.publicationApproved,false);assert.equal(check.humanReviewed,false);
 assert.deepEqual(bank,before);assert(bank.every(ref=>ref.contexts===undefined));
});

test('reference generation rejects identity, meaning, candidate and grammar-pool escapes',()=>{
 for(const mutate of [value=>value.id='wrong',value=>value.sense.meaning='到处',value=>value.sense.pos='prep.',value=>value.sense.contexts.pop(),value=>value.sense.distractors[0]='missing',value=>value.humanApproved=true]){
  const value=raw();mutate(value);assert.throws(()=>normalizeReferenceBatch({entries:[value]},[item],{referenceBank:bank}));
 }
 const sameTarget=[...bank,candidate('abroad','adv.','在国外')];assert.throws(()=>buildReferenceCandidateBank([{...item,candidateIds:['abroad','very','quite','rather']}],{references:sameTarget}),/缺失|目标/);
});

test('Chinese labels and actual POS are checked against reference metadata without fake contexts',()=>{
 const entry=draft(),duplicate=structuredClone(bank);duplicate[1].meaning=duplicate[0].meaning;
 assert.equal(checkReferenceDraft(entry,{referenceBank:duplicate,item}).ok,false);
 const wrong=structuredClone(bank);wrong[0].pos='prep.';assert.equal(checkReferenceDraft(entry,{referenceBank:wrong,item}).ok,false);
 const english=draft();english.senses[0].contexts[0].translation='这是 English 译文。';assert.equal(checkReferenceDraft(english,{referenceBank:bank,item}).ok,false);
 const repeated=draft();repeated.senses[0].contexts[1]=structuredClone(repeated.senses[0].contexts[0]);assert.equal(checkReferenceDraft(repeated,{referenceBank:bank,item}).ok,false);
});

test('determiner-slot is explicit and preserves art/det/num instead of relabelling candidates',()=>{
 const refs=[candidate('the','art.','定冠词'),candidate('some','det.','一些'),candidate('any','det.','任何'),candidate('two','num.','二')];
 const article={id:'a',word:'a',kind:'word',pos:'art.',meaning:'一个',sourceRefs:source('a')};
 assert.throws(()=>buildReferenceCandidateBank([article],{references:refs}),/缺少4/);
 const family={...article,candidateFamily:'determiner-slot'},built=buildReferenceCandidateBank([family],{references:refs});
 assert.deepEqual(new Set(built.map(ref=>ref.pos)),new Set(['art.','det.','num.']));
 const value=raw('a','一个',[
  ['She bought ____ notebook, mentioning it for the first time.','她买了一个笔记本，这是第一次提到它。'],
  ['We need ____ volunteer, but no particular person has been chosen.','我们需要一名志愿者，但还没有选定某个人。'],
  ['He ordered ____ sandwich, without specifying which one he wanted.','他点了一个三明治，没有说明具体想要哪一个。']
 ]);value.sense.pos='art.';value.sense.distractors=['the','some','two'];
 const entry=normalizeReferenceBatch({entries:[value]},[family],{referenceBank:built})[0];
 const checked=checkReferenceDraft(entry,{referenceBank:built,item:family});assert.equal(checked.ok,true,checked.errors.join(';'));
 assert.deepEqual(checked.compatibility.map(ref=>ref.candidatePos),['art.','det.','num.']);assert.equal(checked.publicationApproved,false);
 assert.equal(checkReferenceDraft(entry,{referenceBank:built,item:article}).ok,false);
 const closure=checkReferenceClosure([entry],{referenceBank:built});assert.equal(closure.ok,false);assert.equal(closure.dependenciesClosed,false);
});

test('opaque reference review hides target identity, Chinese and dependency roles while keeping local provenance',()=>{
 const prepared=prepareReferenceReview([draft()],{referenceBank:bank,items:[item],seed:'reference-blind'}),serialized=JSON.stringify(prepared.messages);
 assert(!/[\u3400-\u9fff]/u.test(serialized));assert(!serialized.includes('expectedChoiceId'));assert(!serialized.includes('sourceRefs'));assert(!serialized.includes('status'));
 assert.equal(prepared.manifest.entryMetadata[0].candidateSources.length,3);assert.equal(prepared.manifest.entryMetadata[0].dependenciesPending.length,3);
 const parsed=parseReferenceReview(goodReview(prepared),prepared.manifest);assert.equal(parsed.ok,true);assert.equal(parsed.dependenciesPending.length,3);assert.equal(parsed.requiresClosure,true);assert.equal(parsed.publicationApproved,false);
 assert.equal(parsed.protocolHash,REFERENCE_PROTOCOL_HASH);
 const multiple=goodReview(prepared);multiple.rows[0].chosen=prepared.manifest.rows[0].choices.slice(0,2).map(ref=>ref.id);multiple.rows[0].reason='Both are natural readings.';
 assert.equal(parseReferenceReview(multiple,prepared.manifest).ok,false);
 const missing=goodReview(prepared);missing.rows.pop();assert.throws(()=>parseReferenceReview(missing,prepared.manifest),/judgement/);
});

function dependencyDrafts(){
 const descriptions={
  very:[['The child is ____ young, just two years old.','这个孩子非常小，只有两岁。'],['This room feels ____ cold despite the thick curtains.','尽管窗帘很厚，这个房间仍然非常冷。'],['We arrived ____ early, before anyone else was awake.','我们到得非常早，其他人都还没有醒来。']],
  quite:[['The bag is ____ heavy, though I can still carry it.','这个包相当重，不过我还拿得动。'],['Her answer was ____ clear after the careful explanation.','仔细解释之后，她的回答相当清楚。'],['The journey felt ____ long when every station was closed.','每个车站都关闭时，这趟旅程显得相当漫长。']],
  rather:[['The soup tastes ____ salty, so I added more water.','这汤尝起来颇咸，所以我又加了一些水。'],['His reply sounded ____ sharp, which surprised everyone present.','他的回答听起来颇为尖锐，让在场的人都很惊讶。'],['It seems ____ unusual to see snow during this month.','在这个月份看到雪，似乎颇不寻常。']]
 };
 return ['very','quite','rather'].map(id=>({id,word:id,status:'draft',version:1,forms:[],senses:[{id,pos:'adv.',meaning:bank.find(ref=>ref.id===id).meaning,contexts:descriptions[id].map(([cloze,translation],index)=>({cloze,translation,level:index+1})),distractors:['abroad','very','quite','rather'].filter(other=>other!==id)}]}));
}
test('closure requires complete valid dependency drafts and checks the whole group through the base gate',()=>{
 const target=draft();assert.equal(checkReferenceClosure([target],{referenceBank:bank}).dependenciesClosed,false);
 const complete=[target,...dependencyDrafts()],closed=checkReferenceClosure(complete,{referenceBank:bank});
 assert.equal(closed.ok,true,closed.errors.join(';'));assert.equal(closed.dependenciesClosed,true);assert.equal(closed.baseReadyChecks.length,4);assert.deepEqual(closed.dependenciesPending,[]);
 assert.equal(closed.requiresHumanReview,true);assert.equal(closed.publicationApproved,false);
 complete[1].senses[0].meaning='完全不同的义项';const mismatch=checkReferenceClosure(complete,{referenceBank:bank});assert.equal(mismatch.ok,false);assert(mismatch.dependenciesPending.some(ref=>ref.reason==='reference-sense-mismatch'));
 complete[1]=dependencyDrafts()[0];complete[1].senses[0].contexts[0].cloze='____.';const bad=checkReferenceClosure(complete,{referenceBank:bank});assert.equal(bad.ok,false);assert(bad.baseReadyChecks.some(check=>check.errors.length));
});
