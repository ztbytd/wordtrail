import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createState} from '../client/state.mjs';
import {createComponents} from '../client/components.mjs';
import {createHomePage} from '../client/pages/home.mjs';
import {createLibraryPages} from '../client/pages/library.mjs';
import {createCoursesPage} from '../client/pages/courses.mjs';
import {createPracticePages} from '../client/pages/practice.mjs';
import {createReviewPage} from '../client/pages/review.mjs';
import {createProfilePage} from '../client/pages/profile.mjs';
import {createWordPage} from '../client/pages/word.mjs';
import {createDictionaryPage} from '../client/pages/dictionary.mjs';

// Page modules receive everything from app.mjs through ctx. A name that was
// moved but not passed in only fails when that branch renders, so call every
// page with a permissive stand-in for ctx and treat any ReferenceError as a
// missing dependency. Other errors come from the stand-in values and are fine.
function anything(){
 const target=function(){};
 return new Proxy(target,{
  get(_,key){
   if(key===Symbol.iterator)return function*(){};
   if(key===Symbol.toPrimitive)return ()=>'';
   if(key==='then')return undefined;
   if(key==='length')return 0;
   return anything();
  },
  apply:()=>anything(),
  has:()=>true,
  ownKeys:()=>Reflect.ownKeys(target),
  getOwnPropertyDescriptor:(_,key)=>Reflect.getOwnPropertyDescriptor(target,key)
 });
}
const ctx=new Proxy({},{get:(_,key)=>anything()});
const factories={createState,createComponents,createHomePage,createLibraryPages,createCoursesPage,createPracticePages,createReviewPage,createProfilePage,createWordPage,createDictionaryPage};

test('every page function only uses names it imports or receives',()=>{
 for(const [name,factory] of Object.entries(factories)){
  let exported;
  try{exported=factory(ctx);}catch(error){if(error instanceof ReferenceError)assert.fail(name+': '+error.message);continue;}
  for(const [key,fn] of Object.entries(exported||{})){
   if(typeof fn!=='function')continue;
   try{fn(anything(),anything(),anything());}catch(error){if(error instanceof ReferenceError)assert.fail(name+'.'+key+': '+error.message);}
  }
 }
});

// The runtime check above only reaches the branches the stand-in takes, so also
// scan the source: any app-level name a module mentions must be declared,
// imported or received there. Strings, comments, properties and object keys are
// ignored because they are not variable references.
test('page modules receive every app-level name they mention',()=>{
 const read=file=>fs.readFileSync(new URL('../client/'+file,import.meta.url),'utf8');
 const code=text=>text.replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g,"''").replace(/\/\/.*$/gm,'').replace(/\.\s*[\w$]+/g,' ').replace(/([{,]\s*)[\w$]+\s*:(?!:)/g,'$1 ');
 const files=['state.mjs','components.mjs',...fs.readdirSync(new URL('../client/pages/',import.meta.url)).map(name=>'pages/'+name)];
 const app=read('app.mjs'),appLevel=new Set();
 for(const m of app.matchAll(/^(?:async\s+)?function\s+([\w$]+)/gm))appLevel.add(m[1]);
 for(const m of app.matchAll(/^(?:const|let)\s+\{([^}]+)\}=/gm))for(const n of m[1].split(','))appLevel.add(n.trim().split(':').pop().trim());
 for(const m of app.matchAll(/^(?:const|let)\s+([^{][^\n]*)$/gm))for(const d of code(m[1]).matchAll(/(?:^|,)\s*([\w$]+)\s*=(?![>=])/g))appLevel.add(d[1]);
 for(const file of files){
  const source=read(file),have=new Set();
  for(const m of source.matchAll(/^import\s+\{([^}]+)\}/gm))for(const n of m[1].split(','))have.add(n.trim().split(/\s+as\s+/).pop());
  for(const n of source.match(/^const \{([^}]+)\}=ctx;/m)?.[1].split(',')||[])have.add(n.trim());
  for(const m of source.matchAll(/^(?:async\s+)?function\s+([\w$]+)/gm))have.add(m[1]);
  // Local helpers may declare several bindings on one line at any depth.
  for(const m of source.matchAll(/\b(?:const|let|var)\s+([^;\n]+)/g))for(const d of code(m[1]).matchAll(/(?:^|,)\s*([\w$]+)\s*=(?![>=])/g))have.add(d[1]);
  for(const n of source.match(/^return \{([^}]+)\};/m)?.[1].split(',')||[])have.add(n.trim());
  const missing=[...new Set(code(source).match(/[A-Za-z_$][\w$]*/g))].filter(n=>appLevel.has(n)&&!have.has(n));
  assert.deepEqual(missing,[],file+' uses names it does not receive');
 }
});

test('app.mjs builds every screen from the page modules',()=>{
 const source=fs.readFileSync(new URL('../client/app.mjs',import.meta.url),'utf8');
 for(const name of Object.keys(factories))assert.match(source,new RegExp('^import \\{'+name+'\\} from ','m'));
 assert.match(source,/const screens=\{onboarding,home,library,courses,dictionary,intro,exercise,summary,review,profile,metrics\};/);
});
