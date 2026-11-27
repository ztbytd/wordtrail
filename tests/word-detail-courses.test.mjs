import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,sanitizeEvent,question,SKILLS} from '../shared/core.mjs';
import {wordDetail,dayLabel} from '../shared/word-detail.mjs';
import {GROUP_SIZE,groupOf,unitGroups} from '../shared/course-groups.mjs';
import {createCoursesPage} from '../client/pages/courses.mjs';
import {createWordPage} from '../client/pages/word.mjs';

const c=catalog(),HOUR=3600000,DAY=86400000,NOW=Date.parse('2026-11-28T04:00:00Z');
const words=c.books[0].units.flatMap(u=>u.words);
let n=0;
const answer=(wordId,skill,at,wrong=false)=>{const r='r_wd_'+(n++);return sanitizeEvent({id:r+':a0',type:'attempt',runId:r,index:0,qid:question(c,wordId,skill,0).id,at,answer:wrong?'wrong':(skill==='meaning'?wordId:c.words[wordId].word),played:true,durationMs:2000},c,Infinity);};

// A tiny stand-in for Vue's h(): enough to walk the rendered tree in tests.
const h=(tag,props,children)=>{if(Array.isArray(props)||typeof props!=='object'||props===null||props.__node){children=props;props={};}return {__node:true,tag,props,children:[].concat(children??[]).flat(Infinity).filter(x=>x!=null&&x!==false&&x!=='')};};
const walk=(node,fn)=>{if(!node||typeof node!=='object')return;if(Array.isArray(node)){node.forEach(x=>walk(x,fn));return;}fn(node);walk(node.children,fn);};
const text=node=>{let out='';walk(node,x=>{for(const ch of x.children)if(typeof ch==='string')out+=ch+' ';});return out;};
const classes=x=>[].concat(x.props?.class??[]).join(' ');
const find=(tree,cls)=>{const out=[];walk(tree,x=>{if(classes(x).split(/\s+/).includes(cls))out.push(x);});return out;};
const button=(label,onClick,props={})=>h('button',{...props,onClick},label);

test('dayLabel names today, tomorrow and yesterday in Shanghai time',()=>{
 assert.equal(dayLabel(NOW,NOW),'今天');
 assert.equal(dayLabel(NOW+DAY,NOW),'明天');
 assert.equal(dayLabel(NOW-DAY,NOW),'昨天');
 assert.equal(dayLabel(NOW+5*DAY,NOW),'12月3日');
 assert.equal(dayLabel(Date.parse('2027-01-10T04:00:00Z'),NOW),'2027年1月10日');
});

test('word detail lists phonetics, every sense with filled-in examples, collocations and forms',()=>{
 const id=words.find(w=>c.words[w].forms?.length)||words[0],w=c.words[id];
 const d=wordDetail(c,null,id,NOW);
 assert.equal(d.word,w.word);assert.deepEqual(d.forms,w.forms||[]);
 assert.equal(d.senses[0].id,id);assert.equal(d.senses[0].meaning,w.meaning);
 assert.equal(d.senses[0].examples.length,w.contexts.length);
 for(const x of d.senses[0].examples){assert.ok(!x.text.includes('____'));assert.ok(x.text.includes(w.word));}
 assert.equal(wordDetail(c,null,'no_such_word',NOW),null);
 // An entry with several senses shows all of them, the first sense first.
 const multi={...c,words:{
  run:{id:'run',word:'run',meaning:'跑',pos:'v.',phonetic:{us:'/rʌn/'},contexts:[{cloze:'I ____ every day.',translation:'我每天跑步。'}],collocations:['run fast'],forms:['ran','running']},
  'run~2':{id:'run~2',entryId:'run',word:'run',meaning:'经营',pos:'v.',contexts:[{cloze:'She ____s a shop.',translation:'她经营一家店。'}]},
  'run~3':{id:'run~3',entryId:'run',word:'run',meaning:'旧义',retired:true,contexts:[]}
 }};
 const m=wordDetail(multi,null,'run~2',NOW);
 assert.deepEqual(m.senses.map(x=>x.id),['run','run~2']);
 assert.deepEqual(m.phonetic,{us:'/rʌn/'});assert.deepEqual(m.senses[0].collocations,['run fast']);
 assert.equal(m.senses[1].examples[0].text,'She runs a shop.');
});

test('word detail shows status, last practice, next due and right answers for each skill',()=>{
 const id=words[0];
 const events=[answer(id,'meaning',NOW-2*DAY),answer(id,'meaning',NOW-DAY),answer(id,'spelling',NOW-HOUR,true)];
 const d=wordDetail(c,derive(c,events,NOW),id,NOW);
 assert.deepEqual(d.skills.map(r=>r.skill),SKILLS);
 const meaning=d.skills.find(r=>r.skill==='meaning'),spelling=d.skills.find(r=>r.skill==='spelling');
 assert.equal(meaning.count,2);assert.equal(meaning.correct,2);assert.equal(meaning.last,'昨天');assert.notEqual(meaning.due,'');
 assert.equal(spelling.status,'weak');assert.equal(spelling.statusLabel,'待巩固');assert.equal(spelling.correct,0);
 const untouched=d.skills.find(r=>r.skill!=='meaning'&&r.skill!=='spelling');
 assert.equal(untouched.status,'new');assert.equal(untouched.statusLabel,'未练习');
});

test('the word sheet renders the record and only offers practice outside a lesson',()=>{
 const state={value:derive(c,[answer(words[0],'meaning',NOW-DAY)],NOW)},runs=[];
 const ctx={C:c,book:{value:c.books[0]},bookmarkButton:()=>h('button','收藏'),button,createRun:x=>runs.push(x),h,icon:()=>null,primary:(label,fn)=>button(label,fn,{class:'w2-primary'}),resume(){},s:{now:NOW,view:'review',drafts:{}},say(){},sectionTitle:t=>h('h3',t),state};
 const {wordSheet}=createWordPage(ctx);
 let tree=wordSheet(words[0]);
 assert.match(text(tree),/我的记录/);assert.match(text(tree),/答对 1 \/ 1/);assert.match(text(tree),/还没有练习过/);
 assert.ok(find(tree,'example-audio').length>=2);
 find(tree,'w2-primary')[0].props.onClick();assert.deepEqual(runs,[{kind:'review',wordIds:[words[0]]}]);
 ctx.s.view='exercise';tree=wordSheet(words[0]);assert.equal(find(tree,'w2-primary').length,0);
});

// A mock book with 200 units of 20 words each, built from the real word list.
function bigBook(units=200){
 return {id:'big',name:'模拟词书',units:Array.from({length:units},(_,i)=>({id:'u'+i,name:'第 '+(i+1)+' 组 · '+(i===137?'海洋与气候':'综合'),words:Array.from({length:20},(_,j)=>words[(i*20+j)%words.length])}))};
}

test('unit groups fold every ten units and open the group of the current unit',()=>{
 const b=bigBook();
 let groups=unitGroups(b,{current:57});
 assert.equal(groups.length,20);assert.equal(GROUP_SIZE,10);assert.equal(groupOf(57),5);
 assert.deepEqual(groups.filter(g=>g.open).map(g=>g.index),[5]);
 assert.equal(groups[5].units.length,10);assert.equal(groups[5].first,50);assert.equal(groups[5].last,59);
 assert.ok(groups.filter(g=>!g.open).every(g=>g.units.length===0));
 groups=unitGroups(b,{current:57,open:[0,19]});
 assert.deepEqual(groups.filter(g=>g.open).map(g=>g.index),[0,19]);assert.ok(groups[5].current);
 const short=unitGroups(bigBook(23),{current:22});assert.equal(short.length,3);assert.equal(short[2].units.length,3);
});

test('searching units matches unit names and words and opens the matching groups',()=>{
 const b=bigBook(),wordOf=id=>c.words[id]?.word;
 let groups=unitGroups(b,{query:'海洋',wordOf});
 assert.equal(groups.length,1);assert.equal(groups[0].index,13);assert.deepEqual(groups[0].units.map(u=>u.index),[137]);assert.ok(groups[0].open);
 const word=c.words[words[5]].word;
 groups=unitGroups(b,{query:' '+word.toUpperCase()+' ',wordOf});
 assert.ok(groups.length>0);
 assert.ok(groups.every(g=>g.units.every(({unit})=>unit.words.some(id=>c.words[id].word.includes(word)))));
 assert.deepEqual(unitGroups(b,{query:'zzzz-no-match',wordOf}),[]);
});

function coursesCtx(b,completedUnits=0){
 const lessonsOf=book=>book.units.flatMap((u,ui)=>Array.from({length:6},(_,li)=>({id:book.id+'.'+u.id+'.'+li,bookId:book.id,unitIndex:ui,index:li,kind:li<4?'new':'checkpoint',title:u.name+' 第 '+(li+1)+' 课',minutes:5})));
 const ls=lessonsOf(b),completed=Object.fromEntries(ls.filter(l=>l.unitIndex<completedUnits).map(l=>[l.id,true]));
 const s={drafts:{},courseQuery:'',courseOpen:{}};
 const ctx={C:c,Search:'search',bar:()=>null,book:{value:b},button,canStart:l=>l.unitIndex<=completedUnits,cover:()=>null,createRun(){},dashboardHeader:t=>h('header',t),go(){},h,icon:()=>null,lessons:{value:ls},progressCount:{value:Object.keys(completed).length},resume(){},s,startLesson(){},state:{value:{completed,unlocked:{[b.id]:completedUnits}}},textButton:(label,fn)=>button(label,fn,{class:'w2-text-button'})};
 return {ctx,s};
}

test('a 200-unit course page renders only the open group and jumps to the current unit',()=>{
 const b=bigBook(),{ctx,s}=coursesCtx(b,57),page=createCoursesPage(ctx);
 assert.equal(page.currentUnit(),57);
 const started=performance.now();let tree=page.courses();const ms=performance.now()-started;
 assert.equal(find(tree,'course-group').length,20);
 assert.equal(find(tree,'course-unit').length,10);
 assert.equal(find(tree,'course-row').length,60);
 assert.ok(ms<200,'rendering took '+ms+' ms');
 // Fold the current group, open another, then jump back.
 const toggles=find(tree,'course-group-toggle');
 toggles[5].props.onClick();toggles[0].props.onClick();
 tree=page.courses();assert.deepEqual(find(tree,'course-unit').map(x=>x.props.id),Array.from({length:10},(_,i)=>'course-unit-'+i));
 const scrolled=[];
 globalThis.requestAnimationFrame=fn=>fn();
 globalThis.document={getElementById:id=>({scrollIntoView:()=>scrolled.push(id)})};
 try{
  s.courseQuery='海洋';
  find(tree,'w2-text-button').find(x=>x.children.includes('跳到当前')).props.onClick();
  assert.equal(s.courseQuery,'');assert.deepEqual(scrolled,['course-unit-57']);
  tree=page.courses();assert.ok(find(tree,'course-unit').some(x=>x.props.id==='course-unit-57'));
 }finally{delete globalThis.requestAnimationFrame;delete globalThis.document;}
 // Searching shows only the matching unit, with its group open.
 s.courseQuery='海洋';tree=page.courses();
 assert.deepEqual(find(tree,'course-unit').map(x=>x.props.id),['course-unit-137']);
 s.courseQuery='zzzz-no-match';tree=page.courses();assert.equal(find(tree,'course-empty').length,1);
});

test('books with ten units or fewer keep the flat course list',()=>{
 const b=bigBook(10),{ctx}=coursesCtx(b,0),tree=createCoursesPage(ctx).courses();
 assert.equal(find(tree,'course-group').length,0);assert.equal(find(tree,'course-unit').length,10);
 // The real CET-4 book already has more than ten units, so it is grouped.
 const real=c.books[0],realTree=createCoursesPage(coursesCtx(real,0).ctx).courses();
 if(real.units.length>GROUP_SIZE){
  assert.equal(find(realTree,'course-group').length,Math.ceil(real.units.length/GROUP_SIZE));
  assert.equal(find(realTree,'course-unit').length,GROUP_SIZE);
 }else assert.equal(find(realTree,'course-unit').length,real.units.length);
});
