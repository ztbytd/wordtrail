import test from 'node:test';
import assert from 'node:assert/strict';
import {inflections,checkContent} from '../scripts/content-checks.mjs';
test('closed grammar classes keep real explicit forms without invented regular English words',()=>{
 assert.deepEqual([...inflections('a',[],{pos:'art.'})],['a']);
 assert.deepEqual([...inflections('the',[],{pos:'art.'})],['the']);
 assert.deepEqual([...inflections('I',['me','my'],{pos:'pron.',caseSensitive:true})],['I','me','my']);
 assert.deepEqual([...inflections('be',['am','is','are'],{pos:'aux.'})],['be','am','is','are']);
 assert(inflections('walk',[],{pos:'v.'}).has('walked'));
});
test('an article exercise can mention thing or as without false answer-leak errors',()=>{
 const words={the:{id:'the',word:'the',meaning:'这个；那个',pos:'art.',contexts:[{cloze:'Use ____ when both people already know which thing is meant.',translation:'双方都知道指什么时使用这个冠词。'},{cloze:'Use ____ as a definite article before this known noun.',translation:'在这个已知名词前使用定冠词。'}],distractors:[]}};
 assert.equal(checkContent({words,books:[]}).errors.filter(e=>e.rule==='leak').length,0);
});
