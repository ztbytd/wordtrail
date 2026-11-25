import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {catalog} from '../scripts/validate-content.mjs';
import {derive,sanitizeEvent,THEMES} from '../shared/core.mjs';

const c=catalog();const NOW=Date.now();
const settings=(id,extra,at=NOW-1000)=>sanitizeEvent({id,type:'settings',at,onboarded:true,...extra},c);

test('theme defaults to following the system',()=>{
 assert.equal(derive(c,[],NOW).theme,'system');
 assert.deepEqual(THEMES,['system','light','dark']);
});

test('valid theme choices are kept and the latest one wins',()=>{
 const events=[settings('s_a',{theme:'dark'},NOW-3000),settings('s_b',{theme:'light'},NOW-2000)];
 assert.equal(derive(c,events,NOW).theme,'light');
});

test('unknown theme values are dropped and do not change the current choice',()=>{
 const bad=settings('s_bad',{theme:'purple'});
 assert.equal('theme' in bad,false);
 assert.equal(derive(c,[settings('s_dark',{theme:'dark'},NOW-5000),bad],NOW).theme,'dark');
});

test('settings without a theme keep goal and book behaviour unchanged',()=>{
 const e=settings('s_goal',{goal:15,book:'cet6'});
 assert.equal('theme' in e,false);
 const s=derive(c,[settings('s_dark2',{theme:'dark'},NOW-5000),e],NOW);
 assert.equal(s.goal,15);assert.equal(s.book,'cet6');assert.equal(s.theme,'dark');
});

test('the page applies a saved theme before the app script loads',()=>{
 const html=fs.readFileSync(new URL('../client/index.html',import.meta.url),'utf8');
 const inline=html.indexOf("localStorage.getItem('wordtrail-theme')"),app=html.indexOf('/app.js');
 assert(inline>0&&inline<app);
});
