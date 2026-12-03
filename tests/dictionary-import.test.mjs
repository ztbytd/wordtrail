import test from 'node:test';
import assert from 'node:assert/strict';
import {parseCSV,importReference,stableEntryId,dictionaryForms} from '../scripts/import-dictionary.mjs';
const sha256='a'.repeat(64);
test('dictionary CSV retains commas, escaped quotes and multiline cells',()=>{
 assert.deepEqual(parseCSV('\uFEFFword,translation\r\n"cancel","取消,撤销"\r\n"quote","say ""hello""\nand go"\r\n'),[{word:'cancel',translation:'取消,撤销'},{word:'quote',translation:'say "hello"\nand go'}]);
 for(const csv of ['a,a\n1,2','a,b\n1','a\n"bad','a\n"a"b'])assert.throws(()=>parseCSV(csv));
});
test('scope import preserves reference provenance and reports gaps without publishing',()=>{
 const scopes=[{id:'cet4',entries:[{id:'1',headword:'Cancel',variants:[]},{id:'2',headword:'absent',variants:[]}]},{id:'gd',entries:[{id:'3',headword:'cancel',variants:[]},{id:'4',headword:'in spite of',variants:[]}]}];
 const r=importReference([{word:'cancel',phonetic:'x',translation:'v. 取消\\nn. 撤销',exchange:'p:cancelled/d:cancelled/i:cancelling',tag:'cet4 cet6'},{word:'in spite of',translation:'尽管'},{word:'outside',translation:'外面'}],scopes,{sha256});
 assert.equal(r.entries.length,2);assert.deepEqual(r.report.missing,['absent']);assert.equal(r.report.requested,3);
 const e=r.entries.find(e=>e.word==='cancel');assert.equal(e.status,'reference');assert.equal('senses' in e,false);assert.equal(e.scopeRefs.length,2);assert.deepEqual(e.referenceMeanings,['v. 取消','n. 撤销']);assert.deepEqual(e.pronunciation,{ipa:'x',variety:'unspecified'});
 assert.equal(r.entries.find(e=>e.kind==='phrase').id,'in_spite_of');
 assert.throws(()=>importReference([],scopes,{}),/SHA/);
});
test('reference forms exclude roots and keep only inflections; IDs separate display spaces',()=>{
 assert.deepEqual(dictionaryForms('0:go/p:went/d:gone/i:going/3:goes/p:went','go'),['went','gone','going','goes']);
 assert.equal(stableEntryId('according to'),'according_to');assert.equal(stableEntryId("Don't"),"don't");assert.equal(stableEntryId('AD'),'ad');
 assert.match(stableEntryId('café'),/^cafe_[a-f0-9]{8}$/);assert.notEqual(stableEntryId('résumé'),stableEntryId('resume'));
 assert.notEqual(stableEntryId('apt.'),stableEntryId('apt'));
 assert.throws(()=>stableEntryId('中文'));
});
test('word-family references retain their parent relationship without becoming headword matches',()=>{
 const scopes=[{id:'cet4',entries:[{id:'able-row',headword:'able',variants:[],related:[{raw:'am',headword:'am',relationship:'inflection'},{raw:'ability',headword:'ability',variants:[]}]}]}];
 const r=importReference([{word:'able',translation:'能够'},{word:'ability',translation:'能力'},{word:'am',translation:'是'}],scopes,{sha256});
 assert.equal(r.report.requested,2);assert.deepEqual(r.entries.find(e=>e.word==='ability').scopeRefs,[{scopeId:'cet4',entryId:'able-row',relationship:'related-candidate',relatedIndex:1,parentHeadword:'able'}]);
 assert.equal(r.entries.some(e=>e.word==='am'),false);
});
test('parenthetical complements query the composed reference and never import standalone fragments',()=>{
 const scopes=[{id:'cet6',entries:[{id:'coup-row',headword:'coup',variants:[],related:[{headword:'d’état',relationship:'parenthetical-complement',composedHeadword:'coup d’état',includeAsStandalone:false},{headword:'discarded',includeAsStandalone:false}]}]}];
 const r=importReference([{word:'coup',translation:'政变'},{word:'d\'état',translation:'片段'},{word:'discarded',translation:'不独立导入'}],scopes,{sha256});
 assert.equal(r.report.requested,2);assert.deepEqual(r.report.missing,["coup d'état"]);assert.deepEqual(r.entries.map(e=>e.word),['coup']);
 const composed=importReference([{word:"coup d'état",translation:'政变'}],scopes,{sha256}).entries[0];
 assert.equal(composed.kind,'phrase');assert.equal(composed.scopeRefs[0].relationship,'related-candidate');assert.equal(composed.scopeRefs[0].candidateRelationship,'parenthetical-complement');assert.equal(composed.scopeRefs[0].includeAsStandalone,false);assert.equal(composed.scopeRefs[0].entryId,'coup-row');
});
