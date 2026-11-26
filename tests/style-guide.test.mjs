import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {validateEntries,entriesToWords} from '../shared/core.mjs';
import {checkContent,RULES} from '../scripts/content-checks.mjs';
import {catalog} from '../scripts/validate-content.mjs';

const guide=fs.readFileSync(new URL('../docs/content-style-guide.md',import.meta.url),'utf8');
// The guide may be checked out with CRLF (core.autocrlf), so match either ending.
const example=JSON.parse(guide.match(/## 12\. 完整示例[\s\S]*?```json\r?\n([\s\S]*?)\r?\n```/)[1]);

test('the style guide example is a valid entry with no content errors',()=>{
 assert.deepEqual(validateEntries([example]),[]);
 const words=entriesToWords([example],{statuses:['draft']});
 assert.deepEqual(Object.keys(words),['review','review~2']);
 const c=catalog(),merged={...c,words:{...c.words,...words}};
 const r=checkContent(merged);
 assert.deepEqual(r.errors.filter(e=>e.id.startsWith('review')),[]);
 assert.deepEqual(r.warnings.filter(e=>e.id.startsWith('review')&&e.rule!=='distractor-unit'),[]);
});

test('the style guide lists every automatic content rule',()=>{
 const table=guide.slice(guide.indexOf('## 10.'),guide.indexOf('## 11.'));
 for(const label of Object.values(RULES))assert.ok(table.includes('| '+label+' |'),label);
});
