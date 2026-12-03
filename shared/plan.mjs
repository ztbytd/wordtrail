// Today's plan (T15): new words left for today, words due for review, an
// estimated time, the day the current book would be finished at the chosen
// pace, and the days left until the exam. Pure; everything comes from state.
import {dayKey,isDay,isValidNewWordGoal,DEFAULT_NEW_WORD_GOAL} from './core.mjs';

const DAY=86400000;
// A new-word lesson takes about 4 minutes for 5 words; a review of 5 words with
// two abilities each takes about 2.
export const MINUTES_PER_NEW_WORD=.8,MINUTES_PER_REVIEW_WORD=.4;

// Whole days between two calendar days (YYYY-MM-DD), b minus a.
export function daysBetween(a,b){return Math.round((Date.parse(b+'T00:00:00Z')-Date.parse(a+'T00:00:00Z'))/DAY);}
export function addDays(day,n){return new Date(Date.parse(day+'T00:00:00Z')+n*DAY).toISOString().slice(0,10);}

export function dailyPlan(book,state,now=Date.now()){
 const today=dayKey(now),words=[...new Set(book.units.flatMap(u=>u.words))];
 const left=words.filter(id=>!state.learned.has(id)).length;
 const perDay=isValidNewWordGoal(state.newWords)?state.newWords:DEFAULT_NEW_WORD_GOAL,newWords=Math.min(Math.max(0,perDay-(state.newToday||0)),left);
 const review=state.dueWords.length;
 const minutes=Math.ceil(newWords*MINUTES_PER_NEW_WORD+review*MINUTES_PER_REVIEW_WORD);
 // Words still to learn after today's share, at the daily pace from tomorrow.
 const finishDate=left?addDays(today,Math.ceil(Math.max(0,left-newWords)/perDay)):null;
 const examDays=isDay(state.examDate)?daysBetween(today,state.examDate):null;
 return {today,newWords,newDone:state.newToday||0,perDay,review,deferred:state.deferredWords||0,minutes,left,total:words.length,finishDate,examDate:examDays==null?null:state.examDate,examDays,
  finishesBeforeExam:finishDate&&examDays!=null&&examDays>=0?daysBetween(finishDate,state.examDate)>=0:null};
}

// 2026-03-05 → 3月5日, with the year when it differs from today's.
export function formatDay(day,today){const [y,m,d]=day.split('-').map(Number);return (today&&today.slice(0,4)!==day.slice(0,4)?y+'年':'')+m+'月'+d+'日';}
