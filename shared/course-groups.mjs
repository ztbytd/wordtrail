// T19: with many units the course page folds them into groups of ten. The group
// holding the current unit opens by default; a search shows only matching units
// (by unit name or word) with their groups open.
import {normalize} from './core.mjs';

export const GROUP_SIZE=10;
export const groupOf=unitIndex=>Math.floor(unitIndex/GROUP_SIZE);

export function unitGroups(book,{current=0,open,query='',wordOf=()=>''}={}){
 const q=normalize(query),units=book.units.map((unit,index)=>({unit,index}));
 const hits=q?new Set(units.filter(({unit})=>normalize(unit.name).includes(q)||unit.words.some(id=>normalize(wordOf(id)||'').includes(q))).map(x=>x.index)):null;
 const groups=[];
 for(let g=0;g*GROUP_SIZE<units.length;g++){
  const all=units.slice(g*GROUP_SIZE,(g+1)*GROUP_SIZE),shown=hits?all.filter(x=>hits.has(x.index)):all;
  if(hits&&!shown.length)continue;
  const isOpen=hits?true:open?open.includes(g):g===groupOf(current);
  groups.push({index:g,first:all[0].index,last:all.at(-1).index,count:shown.length,open:isOpen,current:g===groupOf(current),units:isOpen?shown:[]});
 }
 return groups;
}
