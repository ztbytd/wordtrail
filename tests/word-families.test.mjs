import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {prepareWordFamilies} from '../scripts/prepare-word-families.mjs';
import {scopeHash} from '../scripts/compile-vocabulary.mjs';

const read=file=>JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const scope=read('content/scopes/cet6-full-2016.json'),source=read('content/sources/cet-english-2016.json');

test('the deterministic candidate inventory preserves all 2520 actual related records outside formal scope coverage',()=>{
 const first=prepareWordFamilies({scope,source}),second=prepareWordFamilies({scope:structuredClone(scope),source:structuredClone(source)});
 assert.deepEqual(first,second);assert.equal(first.entries.length,2520);assert.equal(first.counts.candidateRows,2520);assert.equal(first.counts.distinctHeadwords,2519);
 assert.equal(first.status,'candidate-family-review');assert.equal(first.includedInFormalCoverage,false);assert.equal(first.sourceSha256,source.sha256);assert.equal(first.baseScopeHash,scopeHash(scope));
 assert.deepEqual(read('content/reference/cet-word-families.json'),first);
});

test('every candidate retains its exact parent row, related index, raw spelling, alternatives, inherited grade and pages',()=>{
 const result=prepareWordFamilies({scope,source}),parents=new Map(scope.entries.map(parent=>[parent.id,parent]));
 for(const entry of result.entries){
  const parent=parents.get(entry.parentSourceEntryId),related=parent.related[entry.relatedIndex];
  assert.equal(entry.parentHeadword,parent.headword);assert.equal(entry.grade,parent.grade);assert.equal(entry.page,parent.page);assert.equal(entry.pdfPage,parent.pdfPage);
  assert.equal(entry.headword,related.headword);assert.equal(entry.raw,related.raw);assert.deepEqual(entry.variants,related.variants);assert.equal(entry.relationship,related.relationship||'unclassified');
 }
 assert.deepEqual(result.counts.byGrade,{cet4:2087,cet6:433});
 const ability=result.entries.find(entry=>entry.headword==='ability');assert.equal(ability.parentHeadword,'able');assert.equal(ability.page,16);assert.equal(ability.grade,'cet4');
});

test('the same related spelling under different parents remains separate and does not mutate the source data',()=>{
 const original=structuredClone(scope),fixture={...scope,entries:[{...scope.entries[0],id:'source-parent-a',headword:'first',grade:'cet4',related:[{raw:'shared',headword:'shared',variants:['shared-alt']}]},{...scope.entries[0],id:'source-parent-b',headword:'second',grade:'cet6',related:[{raw:'shared',headword:'shared',variants:[]}]}]};
 const before=structuredClone(fixture),result=prepareWordFamilies({scope:fixture,source});
 assert.equal(result.entries.length,2);assert.equal(result.counts.distinctHeadwords,1);assert.notEqual(result.entries[0].id,result.entries[1].id);
 assert.deepEqual(result.entries.map(entry=>entry.parentSourceEntryId),['source-parent-a','source-parent-b']);assert.deepEqual(result.entries.map(entry=>entry.grade),['cet4','cet6']);
 result.entries[0].variants.push('new');assert.deepEqual(fixture,before);assert.deepEqual(scope,original);
});
