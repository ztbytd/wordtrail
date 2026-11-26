import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {convertWords} from '../scripts/convert-words.mjs';
import {parseWords,entriesToWords} from '../shared/core.mjs';
import {readEntries} from '../scripts/validate-content.mjs';
import {TRIAL_IDS} from './trial-ids.mjs';

const text=['# comment line',
 'attend|参加；出席|All students should ____ the meeting.|所有学生都应参加这次会议。|She plans to ____ a lecture.|她计划去听讲座。|reduce,borrow,protect',
 'course|课程|This online ____ lasts six weeks.|这门在线课程持续六周。|I chose a ____ in history.|我选了一门历史课。|factor,effort,method',
 'spare|备用的|Keep a ____ key at home.|在家放一把备用钥匙。|Do you have a ____ pen?|你有多余的笔吗？|reduce,borrow,protect',''].join('\n');
const books={books:[{id:'cet4',units:[{id:'campus',words:['attend','course']},{id:'society',words:['course']}]}]};

test('conversion groups words by their first unit and keeps unlisted words',()=>{
 const files=convertWords(text,books);
 assert.deepEqual([...files.keys()],['cet4-campus.json','extra.json']);
 assert.deepEqual(files.get('cet4-campus.json').map(e=>e.id),['attend','course']);
 assert.deepEqual(files.get('extra.json').map(e=>e.id),['spare']);
 const e=files.get('cet4-campus.json')[0];
 assert.equal(e.status,'published');assert.equal(e.senses.length,1);assert.equal(e.senses[0].id,'attend');
});

test('converted entries rebuild exactly the words the text file produced',()=>{
 const entries=[...convertWords(text,books).values()].flat();
 assert.deepEqual(entriesToWords(entries),parseWords(text));
});

test('the shipped word files hold the original 75 senses unchanged',()=>{
 assert.equal(fs.existsSync(new URL('../content/words.txt',import.meta.url)),false);
 const all=entriesToWords(readEntries()),words=Object.fromEntries(Object.entries(all).filter(([id])=>TRIAL_IDS.has(id)));
 assert.equal(Object.keys(words).length,75);
 for(const w of Object.values(words)){assert.equal(w.contexts.length,2);assert.equal(w.distractors.length,3);assert.equal(w.senseId,w.id+':1');}
 assert.equal(words.attend.contexts[0].cloze,'All students should ____ the meeting.');
 assert.deepEqual(words.sustainable.distractors,['inevitable','valid','available']);
});
