import test from 'node:test';
import assert from 'node:assert/strict';
import {checkContent,renderReport,inflections,RULES} from '../scripts/content-checks.mjs';
import {catalog} from '../scripts/validate-content.mjs';

const ctx=(cloze,translation='这是一条正常的译文。')=>({cloze,translation});
const word=(id,over={})=>({id,word:id,meaning:'释义'+id,senseId:id+':1',contexts:[ctx('We often ____ new things at school.'),ctx('They want to ____ the plan next week.','他们想下周处理这个计划。')],distractors:['alpha','beta','gamma'],...over});
const cat=(words,units=[Object.keys(words)])=>({books:[{id:'b',name:'书',units:units.map((ids,i)=>({id:'u'+i,name:'单元',words:ids}))}],words});
const rules=(list,id)=>list.filter(x=>!id||x.id===id).map(x=>x.rule);
const one=(over,extra={})=>checkContent(cat({adapt:word('adapt',over),...extra}),{basicWords:null});

test('a clean entry has no errors or warnings',()=>{
 const r=one({});assert.deepEqual(r.errors,[]);assert.deepEqual(r.warnings,[]);
});

test('inflections cover listed forms and regular endings',()=>{
 const s=inflections('study',['studied']);
 for(const t of ['study','studies','studied','studying'])assert.ok(s.has(t),t);
 const e=inflections('prepare');for(const t of ['prepares','prepared','preparing'])assert.ok(s.has('study')&&e.has(t),t);
 assert.ok(inflections('go',['went']).has('went'));
});

test('answer leaks in the sentence or translation are errors',()=>{
 assert.deepEqual(rules(one({contexts:[ctx('Animals ____ fast, and plants adapt slowly.'),word('x').contexts[1]]}).errors),['leak']);
 assert.deepEqual(rules(one({contexts:[ctx('Students who have adapted can ____ again.'),word('x').contexts[1]]}).errors),['leak']);
 assert.deepEqual(rules(one({forms:['adaptation'],contexts:[ctx('Good adaptation helps us ____ quickly.'),word('x').contexts[1]]}).errors),['leak']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school.','我们常常 adapt 新事物。'),word('x').contexts[1]]}).errors),['leak']);
 assert.deepEqual(one({contexts:[ctx('Adaptable people ____ to change easily.'),word('x').contexts[1]]}).errors,[]);
});

test('whitespace, mixed punctuation and full-width characters are errors',()=>{
 const base=word('x').contexts[1];
 assert.deepEqual(rules(one({contexts:[ctx(' We often ____ new things at school.'),base]}).errors),['whitespace']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new  things at school.'),base]}).errors),['whitespace']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school。'),base]}).errors),['punctuation']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school.','我们常常适应新事物,在学校。'),base]}).errors),['punctuation']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school.','我们常常适应新事物.'),base]}).errors),['punctuation']);
 assert.deepEqual(one({contexts:[ctx('We often ____ new things at school.','我们在3.5小时内适应新事物。'),base]}).errors,[]);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school.','我们在Ａ校适应新事物。'),base]}).errors),['fullwidth']);
});

test('the same sentence anywhere in the library is an error',()=>{
 const r=checkContent(cat({adapt:word('adapt'),adopt:word('adopt',{contexts:[ctx('We often ____ new things at SCHOOL!'),ctx('Plans can ____ ideas from many people.')]})}));
 assert.deepEqual(rules(r.errors),['duplicate']);assert.equal(r.errors[0].id,'adopt');
});

test('a distractor with the same meaning as the answer is an error',()=>{
 const r=checkContent(cat({adapt:word('adapt',{distractors:['adjust','beta','gamma']}),adjust:word('adjust',{meaning:'释义adapt',contexts:[ctx('You can ____ the seat for comfort.'),ctx('Please ____ the volume a little.')]})}));
 assert.deepEqual(rules(r.errors,'adapt'),['distractor']);
});

test('length, endings and similar contexts are warnings',()=>{
 const base=word('x').contexts[1];
 assert.deepEqual(rules(one({contexts:[ctx('Please ____ quickly now.'),base]}).warnings),['length']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school and at home and on long trips with our friends and family every single year.'),base]}).warnings),['length']);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school'),base]}).warnings),['ending']);
 assert.deepEqual(rules(one({contexts:[ctx('Can we ____ new things at school?','我们能在学校适应新事物。'),base]}).warnings),['ending']);
 assert.deepEqual(one({contexts:[ctx('Can we ____ new things at school?','我们能在学校适应新事物吗？'),base]}).warnings,[]);
 assert.deepEqual(rules(one({contexts:[ctx('We often ____ new things at school.'),ctx('We often ____ new things at our school.')]}).warnings),['similar']);
});

test('distractor part of speech and same-unit targets are warnings',()=>{
 const other=(id,pos)=>word(id,{pos,distractors:['one','two','three'],contexts:[ctx('Some sentence ____ goes right here.'),ctx('Another line ____ goes over there.')]});
 const r=checkContent(cat({adapt:word('adapt',{pos:'v.',distractors:['beta','alpha','gamma']}),beta:other('beta','n.')},[['adapt'],['beta']]));
 assert.deepEqual(rules(r.warnings,'adapt'),['distractor-pos']);
 const same=checkContent(cat({adapt:word('adapt',{distractors:['beta','alpha','gamma']}),beta:other('beta')}));
 assert.deepEqual(rules(same.warnings,'adapt'),['distractor-unit']);
 const apart=checkContent(cat({adapt:word('adapt',{distractors:['beta','alpha','gamma']}),beta:other('beta')},[['adapt'],['beta']]));
 assert.deepEqual(same.errors,[]);assert.deepEqual(rules(apart.warnings,'adapt'),[]);
});

test('out-of-scope words are warnings only when a basic word list is given',()=>{
 const c=cat({adapt:word('adapt',{contexts:[ctx('We often ____ peculiar things at school.'),word('x').contexts[1]]})});
 const basic=['we','often','new','things','at','school','they','want','to','the','plan','next','week','thing'];
 const r=checkContent(c,{basicWords:basic});
 assert.deepEqual(r.errors,[]);assert.deepEqual(rules(r.warnings),['scope']);assert.match(r.warnings[0].message,/peculiar/);
 assert.deepEqual(rules(checkContent(cat({adapt:word('adapt')}),{basicWords:basic}).warnings),[]);
 const none=checkContent(c);assert.deepEqual(rules(none.warnings),[]);assert.equal(none.notes.length,1);
});

test('the report groups errors and warnings by rule',()=>{
 const r=checkContent(cat({adapt:word('adapt',{contexts:[ctx('Animals adapt so they ____ fast.'),ctx('Please ____ quickly now.')]})}));
 const md=renderReport(r,{contentVersion:'abc123'});
 assert.match(md,/^# 内容校验报告/);assert.match(md,/内容版本：abc123/);
 assert.ok(md.indexOf('## 错误（1）')<md.indexOf('### '+RULES.leak)&&md.indexOf('### '+RULES.leak)<md.indexOf('## 警告（1）')&&md.indexOf('## 警告（1）')<md.indexOf('### '+RULES.length));
 assert.match(md,/- `adapt` 语境1：例句其他位置出现答案 adapt/);
 assert.match(renderReport({errors:[],warnings:[],notes:[]}),/## 错误（0）\n\n无。/);
});

test('every rule has a label and the shipped content has no errors',()=>{
 for(const rule of ['leak','duplicate','whitespace','punctuation','fullwidth','distractor','length','ending','similar','distractor-pos','distractor-unit','scope'])assert.ok(RULES[rule],rule);
 const c=catalog();const r=checkContent(c);
 assert.deepEqual(r.errors,[]);
});
