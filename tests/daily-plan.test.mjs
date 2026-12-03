import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,deriveIncremental,packSnapshot,sanitizeEvent,question,isDay,goalForNewWords,NEW_WORD_GOALS} from '../shared/core.mjs';
import {dailyPlan,daysBetween,addDays,formatDay,MINUTES_PER_NEW_WORD,MINUTES_PER_REVIEW_WORD} from '../shared/plan.mjs';

const c=catalog(),HOUR=3600000,DAY=86400000;
// Noon in Shanghai on 2026-03-02.
const NOW=Date.UTC(2026,2,2,4);
const book=c.books[0],bookWords=[...new Set(book.units.flatMap(u=>u.words))];
let n=0;
const settings=(over,at=NOW-10*DAY)=>sanitizeEvent({id:'s_plan_'+(n++),type:'settings',at,...over},c,Infinity);
const learn=(ids,at)=>ids.map((id,i)=>{const r='r_plan_'+(n++);return sanitizeEvent({id:r+':a0',type:'attempt',runId:r,index:0,qid:question(c,id,'meaning',0).id,at:at+i*1000,answer:id,played:true,durationMs:2000},c,Infinity);});

test('old 5 / 10 / 15 minute goals become 10 / 20 / 30 new words a day',()=>{
 assert.equal(derive(c,[],NOW).newWords,20);
 for(const [goal,words] of [[5,10],[10,20],[15,30]])assert.equal(derive(c,[settings({goal})],NOW).newWords,words);
 // A chosen word count wins over any later minute goal from an older client.
 assert.equal(derive(c,[settings({newWords:50,goal:15}),settings({goal:5},NOW-DAY)],NOW).newWords,50);
 // The minute goal written alongside for older clients.
 assert.deepEqual(NEW_WORD_GOALS.map(goalForNewWords),[5,10,15,15]);
});

test('settings keep custom integer word counts and real calendar days',()=>{
 assert.equal(settings({newWords:30}).newWords,30);assert.equal(settings({newWords:25}).newWords,25);
 for(const newWords of [0,-1,1.5,201,NaN,Infinity,'25'])assert.equal('newWords' in settings({newWords}),false);
 assert.equal(settings({examDate:'2026-06-13'}).examDate,'2026-06-13');assert.equal(settings({examDate:''}).examDate,'');
 for(const bad of ['2026-02-30','2026-6-13','tomorrow',20260613,null])assert.equal('examDate' in settings({examDate:bad}),false);
 assert.ok(isDay('2028-02-29'));assert.ok(!isDay('2027-02-29'));
 const s=derive(c,[settings({examDate:'2026-06-13'}),settings({examDate:'2026-13-01'},NOW-9*DAY)],NOW);assert.equal(s.examDate,'2026-06-13');
 assert.equal(derive(c,[settings({examDate:'2026-06-13'}),settings({examDate:''},NOW-9*DAY)],NOW).examDate,'');
});

test('new words are counted on the day a word is first practised',()=>{
 const events=[...learn(bookWords.slice(0,6),NOW-DAY),...learn(bookWords.slice(4,9),NOW-HOUR)];
 assert.equal(derive(c,events,NOW).newToday,3);
 // Yesterday, an hour after those six were first practised.
 assert.equal(derive(c,events,NOW-DAY+HOUR).newToday,6);
 assert.equal(derive(c,events,NOW-2*HOUR).newToday,0);
 assert.equal(derive(c,events,NOW+DAY).newToday,0);
});

test('the plan counts what is left today and estimates the time',()=>{
 const events=[settings({newWords:10}),...learn(bookWords.slice(0,4),NOW-HOUR)];
 const p=dailyPlan(book,derive(c,events,NOW),NOW);
 assert.equal(p.today,'2026-03-02');assert.equal(p.perDay,10);assert.equal(p.newDone,4);assert.equal(p.newWords,6);
 assert.equal(p.review,0);assert.equal(p.minutes,Math.ceil(6*MINUTES_PER_NEW_WORD));
 assert.equal(p.total,bookWords.length);assert.equal(p.left,bookWords.length-4);
 // Overdone today: nothing new left, never negative.
 const more=dailyPlan(book,derive(c,[settings({newWords:10}),...learn(bookWords.slice(0,12),NOW-HOUR)],NOW),NOW);
 assert.equal(more.newWords,0);assert.equal(more.newDone,12);
 // Due words come from the (limited) review list.
 const missed=learn(bookWords.slice(0,3),NOW-DAY).map(e=>sanitizeEvent({...e,answer:'wrong'},c,Infinity));
 const due=dailyPlan(book,derive(c,missed,NOW),NOW);
 assert.equal(due.review,3);assert.equal(due.minutes,Math.ceil(due.newWords*MINUTES_PER_NEW_WORD+3*MINUTES_PER_REVIEW_WORD));
});

test('the finish date follows the daily pace from tomorrow',()=>{
 const total=bookWords.length;
 let p=dailyPlan(book,derive(c,[settings({newWords:20})],NOW),NOW);
 assert.equal(p.finishDate,addDays('2026-03-02',Math.ceil((total-20)/20)));
 p=dailyPlan(book,derive(c,[settings({newWords:50})],NOW),NOW);
 assert.equal(p.finishDate,addDays('2026-03-02',Math.ceil((total-50)/50)));
 // Everything learned: no finish date, no new words.
 p=dailyPlan(book,derive(c,learn(bookWords,NOW-3*DAY),NOW),NOW);
 assert.equal(p.left,0);assert.equal(p.finishDate,null);assert.equal(p.newWords,0);
 // Only today's share left: finished today.
 p=dailyPlan(book,derive(c,[settings({newWords:20}),...learn(bookWords.slice(5),NOW-3*DAY)],NOW),NOW);
 assert.equal(p.left,5);assert.equal(p.finishDate,'2026-03-02');
});

test('the exam countdown counts calendar days in Shanghai time',()=>{
 let p=dailyPlan(book,derive(c,[settings({examDate:'2026-06-13'})],NOW),NOW);
 assert.equal(p.examDays,103);assert.equal(p.examDate,'2026-06-13');
 // 23:30 in Shanghai is still the same day even though UTC has moved on.
 const late=Date.UTC(2026,2,2,15,30);
 assert.equal(dailyPlan(book,derive(c,[settings({examDate:'2026-03-03'})],late),late).examDays,1);
 assert.equal(dailyPlan(book,derive(c,[settings({examDate:'2026-03-02'})],NOW),NOW).examDays,0);
 assert.equal(dailyPlan(book,derive(c,[settings({examDate:'2026-02-20'})],NOW),NOW).examDays,-10);
 assert.equal(dailyPlan(book,derive(c,[],NOW),NOW).examDays,null);
 // Whether the book is done before the exam at the current pace.
 assert.equal(dailyPlan(book,derive(c,[settings({newWords:50,examDate:'2026-12-31'})],NOW),NOW).finishesBeforeExam,true);
 assert.equal(dailyPlan(book,derive(c,[settings({newWords:10,examDate:'2026-03-04'})],NOW),NOW).finishesBeforeExam,false);
 assert.equal(dailyPlan(book,derive(c,[settings({examDate:'2026-02-20'})],NOW),NOW).finishesBeforeExam,null);
});

test('day helpers',()=>{
 assert.equal(daysBetween('2026-02-27','2026-03-01'),2);assert.equal(daysBetween('2026-12-31','2027-01-01'),1);
 assert.equal(addDays('2026-02-28',1),'2026-03-01');
 assert.equal(formatDay('2026-03-05','2026-03-02'),'3月5日');assert.equal(formatDay('2027-01-09','2026-12-30'),'2027年1月9日');
});

test('plan settings survive a stored snapshot',()=>{
 const first=[settings({newWords:30,examDate:'2026-06-13',reviewLimit:50}),...learn(bookWords.slice(0,3),NOW-2*HOUR)];
 const all=[...first,...learn(bookWords.slice(3,5),NOW-HOUR)];
 const stored=JSON.parse(JSON.stringify(packSnapshot(deriveIncremental(c,first,NOW-90*60000).snapshot)));
 const r=deriveIncremental(c,all,NOW,stored),full=derive(c,all,NOW);
 assert.equal(r.mode,'incremental');
 for(const k of ['newWords','examDate','reviewLimit','newToday'])assert.equal(r.state[k],full[k],k);
 assert.equal(r.state.newToday,5);
});
