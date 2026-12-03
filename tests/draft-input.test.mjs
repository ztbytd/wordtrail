import test from 'node:test';
import assert from 'node:assert/strict';
import {parseWordList,normalizeDraft,createRequest} from '../scripts/draft-content.mjs';
test('structured word lists preserve phrase IDs, spelling variants and book hints',()=>{
 const item={id:'according_to',word:'according to',kind:'phrase',hint:'根据',bookIds:['cet4','gd-upgrade'],sourceRefs:['cet:1']};
 assert.deepEqual(parseWordList(JSON.stringify([item,item])),[item]);
 assert.deepEqual(parseWordList('according to|根据'),[{word:'according to',id:'according_to',hint:'根据'}]);
 const entry=normalizeDraft({senses:[{meaning:'根据',contexts:[],distractors:[]}],status:'published'},item);
 assert.equal(entry.id,'according_to');assert.equal(entry.word,'according to');assert.equal(entry.status,'draft');assert.equal(entry.kind,'phrase');assert.equal(entry.senses[0].id,'according_to');
 assert.equal('sourceRefs' in entry,false);
 const upper=normalizeDraft({senses:[]},{id:'ad_abbreviation',word:'AD',kind:'abbreviation',caseSensitive:true,variants:['A.D.']});
 assert.equal(upper.word,'AD');assert.equal(upper.caseSensitive,true);assert.deepEqual(upper.variants,['A.D.']);
});
test('generation request records actual usage and rejects truncated responses',async()=>{
 let body,usage;
 const fetch=async(u,o)=>{body=JSON.parse(o.body);return {ok:true,json:async()=>({choices:[{message:{content:'{}'},finish_reason:'stop'}],usage:{total_tokens:21}})};};
 const request=createRequest({key:'test',model:'deepseek-flash',reasoningEffort:'none',maxTokens:2400,fetch,onUsage:u=>usage=u});
 assert.equal(await request([]),'{}');assert.equal(body.reasoning_effort,'none');assert.equal(body.max_tokens,2400);assert.equal(usage.total_tokens,21);
 await assert.rejects(createRequest({key:'test',model:'m',fetch:async()=>({ok:true,json:async()=>({choices:[{message:{content:'{}'},finish_reason:'length'}]})})})([]),/上限/);
});
