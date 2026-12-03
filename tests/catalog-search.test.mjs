import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSearchIndex,searchCatalog} from '../shared/catalog-search.mjs';

const c={contentVersion:'search-fixture',books:[{id:'a',units:[{words:['colour','take-off','run']}]},{id:'b',units:[{words:['colour','runner','old']}]}],words:{
 colour:{id:'colour',word:'colour',meaning:'颜色；色彩',variants:['color'],forms:['colours'],pos:'n.'},
 'take-off':{id:'take-off',word:'take off',meaning:'起飞；脱下',variants:[]},
 run:{id:'run',word:'run',meaning:'跑；运行',forms:['ran','running']},
 runner:{id:'runner',word:'runner',meaning:'跑步者'},old:{id:'old',word:'old',meaning:'旧的',retired:true}
}},index=buildSearchIndex(c);

test('search supports headwords, phrases, variants, inflections, Chinese and book filters',()=>{
 for(const query of [' COLOUR ','ｃｏｌｏｕｒ','color','colours','色彩'])assert.equal(searchCatalog(index,query)[0].id,'colour');
 for(const query of ['take   off','起飞'])assert.equal(searchCatalog(index,query)[0].id,'take-off');
 for(const query of ['running','ran'])assert.equal(searchCatalog(index,query)[0].id,'run');
 assert.deepEqual(searchCatalog(index,'run',{bookId:'a'}).map(entry=>entry.id),['run']);
 assert.deepEqual(searchCatalog(index,'run',{bookId:'b'}).map(entry=>entry.id),['runner']);
 assert.deepEqual(searchCatalog(index,'old'),[]);assert.equal(searchCatalog(index,'old',{includeRetired:true})[0].id,'old');
});

test('search ranking, pagination and empty queries remain deterministic and lightweight',()=>{
 assert.deepEqual(searchCatalog(index,'run').map(entry=>entry.id),['run','runner']);
 assert.equal(searchCatalog(index,'run',{limit:1,offset:1})[0].id,'runner');assert.deepEqual(searchCatalog(index,'  '),[]);
 assert.equal(searchCatalog(index,'color',{limit:0}).length,0);
 for(const entry of index.entries)for(const key of ['contexts','distractors','phonetic'])assert.equal(Object.hasOwn(entry,key),false);
});
