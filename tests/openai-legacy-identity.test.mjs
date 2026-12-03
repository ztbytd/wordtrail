import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runOpenaiVocabulary,repairIdentityInput,OPENAI_VOCABULARY_PRICING} from '../scripts/generate-vocabulary-openai.mjs';
import {draftItem,normalizeDraft} from '../scripts/draft-content.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const words=Object.fromEntries([['protect','保护'],['borrow','借用'],['reduce','减少'],['attend','参加']].map(([id,meaning])=>[id,{id,word:id,pos:'v.',meaning,contexts:[{cloze:'They can ____ something during the meeting.',translation:'他们在会议中可以做事。'},{cloze:'We will ____ something before the trip.',translation:'我们将在旅行之前做事。'}],distractors:['protect','borrow','reduce','attend'].filter(other=>other!==id)}]));
const value={id:'adjust',phonetic:{us:'/əˈdʒʌst/',uk:'/əˈdʒʌst/'},forms:['adjusts','adjusted','adjusting'],sense:{pos:'v.',meaning:'调整',contexts:[{cloze:'Please ____ this seat to the correct height before departure.',translation:'请在出发前将这个座位调到合适的高度。'},{cloze:'You can ____ these straps until they fit comfortably around your shoulders.',translation:'你可以调节这些带子，直到它们舒服地贴合双肩。'},{cloze:'We must ____ the temperature to twenty degrees for this experiment.',translation:'我们必须为这次实验将温度调到二十度。'}],distractors:['protect','borrow','attend'],collocations:['adjust the height']}};
const target={id:'adjust',word:'adjust',pos:'v.',meaning:'调整'};
function original(identity={}){return Object.assign(normalizeDraft({phonetic:value.phonetic,forms:value.forms,senses:[value.sense]},target),{version:7},identity);}
function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'wt-legacy-identity-'));
 t.after(()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert(path.basename(root).startsWith('wt-legacy-identity-'));fs.rmSync(root,{recursive:true,force:true});});
 return {root,runDir:path.join(root,'.local/run'),ledgerFile:path.join(root,'.local/cost.json'),key:'mock-only',publishedWords:words,maxUsd:.1,maxRequests:8,mode:'repair'};
}
function mock(){let calls=0;return {get calls(){return calls;},fetch:async(url,init)=>{
 calls++;const body=JSON.parse(init.body),payload=JSON.parse(body.messages[1].content),answer=payload.words?{entries:[value]}:{rows:payload.rows.map(row=>({id:row.id,chosen:[row.choices.find(choice=>choice.word==='adjust').id],reason:''}))};
 return Response.json({model:OPENAI_VOCABULARY_PRICING.model,choices:[{finish_reason:'stop',message:{content:JSON.stringify(answer)}}],usage:{prompt_tokens:100,completion_tokens:100,total_tokens:200}});
 }};}

test('legacy omitted identity accepts explicit defaults and preserves original omissions and version through resume',{timeout:10000},async t=>{
 const x=fixture(t),existingEntry=original(),input={...target,kind:'word',caseSensitive:false,variants:[],existingEntry},before=JSON.stringify(input),network=mock();
 const state=await runOpenaiVocabulary([input],{...x,fetch:network.fetch});assert.equal(network.calls,2);assert.equal(state.accepted.length,1);
 for(const entry of [state.accepted[0].entry,...state.records['1'].normalizedEntries]){
  for(const key of ['kind','caseSensitive','variants'])assert.equal(Object.hasOwn(entry,key),false,key);
  assert.equal(entry.version,7);assert.equal(entry.status,'draft');
 }
 assert.equal(state.accepted[0].entryHash,entryHash(state.accepted[0].entry));assert.equal(JSON.stringify(input),before);
 const ledgerBefore=JSON.parse(fs.readFileSync(x.ledgerFile)),resumed=await runOpenaiVocabulary([input],{...x,resume:true,fetch:()=>{throw new Error('No repeated paid request');}}),ledgerAfter=JSON.parse(fs.readFileSync(x.ledgerFile));
 assert.equal(resumed.fingerprint,state.fingerprint);assert.equal(resumed.protocolHash,state.protocolHash);assert.equal(resumed.accepted[0].entryHash,state.accepted[0].entryHash);assert.equal(resumed.costEstimate.usage.requests,2);
 assert.equal(ledgerAfter.estimatedUpperBoundUsd,ledgerBefore.estimatedUpperBoundUsd);assert.equal(ledgerAfter.usage.requests,ledgerBefore.usage.requests);
});

test('reachable legacy inputs retain the exact old fingerprint while explicit identity remains explicit',{timeout:10000},async t=>{
 for(const identity of [{},{kind:'word',caseSensitive:false,variants:[]},{kind:'word',caseSensitive:true,variants:['adjuste']}]){
  const x=fixture(t),existingEntry=original(identity),input={...target,existingEntry},network=mock(),state=await runOpenaiVocabulary([input],{...x,fetch:network.fetch});assert.equal(state.accepted.length,1);
  const base=draftItem({...existingEntry,...input,...Object.fromEntries(['kind','caseSensitive','variants'].filter(key=>existingEntry[key]!==undefined).map(key=>[key,existingEntry[key]]))}),oldItem={...base,id:base.id??base.word,pos:input.pos,meaning:input.meaning,existingEntry};
  assert.equal(state.fingerprint,hash({mode:'repair',batchSize:5,items:[oldItem],protocol:state.protocolHash,publishedWords:words,pricing:OPENAI_VOCABULARY_PRICING,reasoning:'medium',generateTokens:5000,reviewTokens:3000}));
  for(const key of ['kind','caseSensitive','variants']){assert.equal(Object.hasOwn(state.accepted[0].entry,key),Object.hasOwn(existingEntry,key));assert.deepEqual(state.accepted[0].entry[key],existingEntry[key]);}
  assert.equal(state.accepted[0].entry.version,7);
 }
});

test('nondefault identity changes reject before state, ledger or transport creation',{timeout:10000},async t=>{
 for(const [identity,change] of [[{},{kind:'phrase'}],[{},{caseSensitive:true}],[{},{variants:['adjuste']}],[{kind:'word'},{kind:'phrase'}],[{caseSensitive:true},{caseSensitive:false}],[{variants:['adjuste']},{variants:[]}]]){
  const x=fixture(t),input={...target,...change,existingEntry:original(identity)};let calls=0;
  await assert.rejects(runOpenaiVocabulary([input],{...x,fetch:()=>{calls++;throw new Error('No transport');}}),/返修身份字段/);
  assert.equal(calls,0);assert.equal(fs.existsSync(path.join(x.runDir,'state.json')),false);assert.equal(fs.existsSync(x.ledgerFile),false);
 }
});

test('identity input preparation never mutates the supplied legacy entry or invents optional fields',()=>{
 const input={...target,kind:'word',caseSensitive:false,variants:[],existingEntry:original()},before=JSON.stringify(input),prepared=repairIdentityInput(input);
 for(const key of ['kind','caseSensitive','variants'])assert.equal(Object.hasOwn(prepared,key),false);
 assert.equal(prepared.version,7);assert.equal(JSON.stringify(input),before);
});
