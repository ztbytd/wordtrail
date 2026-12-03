import test from 'node:test';
import assert from 'node:assert/strict';
import {catalog} from '../scripts/validate-content.mjs';
import {catalogStats,assertCatalogStats} from '../scripts/release-metadata.mjs';

test('release metadata describes the complete current catalog rather than the trial vocabulary',()=>{
 const c=catalog(),stats=catalogStats(c);
 assert.deepEqual(stats.wordsPerBook,{cet4:6122,cet6:7707,'gd-upgrade':3052});
 assert.equal(stats.books,3);assert.equal(stats.uniqueLexemes,8064);assert.equal(stats.uniqueSenses,8074);
 assert.equal(stats.contexts,24147);assert.equal(stats.lessons,5073);
 assert.equal(stats.contentVersion,c.contentVersion);
 assert.doesNotThrow(()=>assertCatalogStats({commit:'extra metadata is allowed',...stats},c));
});

test('counts follow added books, shared senses, units and example changes',()=>{
 const c={contentVersion:'fixture',books:[{id:'a',units:[{id:'one',words:['same','a']}]},{id:'b',units:[{id:'one',words:['same','b']},{id:'two',words:['c']}]}],words:{same:{contexts:[{},{}]},a:{contexts:[{}]},b:{contexts:[{},{},{}]},c:{contexts:[{},{}]}}};
 assert.deepEqual(catalogStats(c),{books:2,wordsPerBook:{a:2,b:3},lexemesPerBook:{a:2,b:3},sensesPerBook:{a:2,b:3},phrasesPerBook:{a:0,b:0},uniqueLexemes:4,uniqueSenses:4,contexts:8,lessons:9,contentVersion:'fixture'});
 c.books.push({id:'c',units:[{id:'one',words:['same']}]});c.words.a.contexts.push({});
 assert.deepEqual(catalogStats(c),{books:3,wordsPerBook:{a:2,b:3,c:1},lexemesPerBook:{a:2,b:3,c:1},sensesPerBook:{a:2,b:3,c:1},phrasesPerBook:{a:0,b:0,c:0},uniqueLexemes:4,uniqueSenses:4,contexts:9,lessons:12,contentVersion:'fixture'});
});

test('release verification refuses stale or incomplete catalog statistics',()=>{
 const c=catalog(),stats=catalogStats(c);
 for(const field of Object.keys(stats))assert.throws(()=>assertCatalogStats({...stats,[field]:undefined},c),new RegExp(field));
 assert.throws(()=>assertCatalogStats({...stats,wordsPerBook:40,uniqueSenses:75,contexts:150,lessons:24},c),/metadata mismatch/);
 assert.throws(()=>assertCatalogStats({...stats,wordsPerBook:{cet4:40,cet6:540}},c),/wordsPerBook/);
});
