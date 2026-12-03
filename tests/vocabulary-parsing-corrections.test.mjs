import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {scopeHash} from '../scripts/compile-vocabulary.mjs';

const read=file=>JSON.parse(fs.readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const scope=read('content/scopes/cet6-full-2016.json'),source=read('content/sources/cet-english-2016.json'),families=read('content/reference/cet-word-families.json');

test('the source-explicit connection/connexion pair replaces the incorrect equal-length suffix expansion while keeping raw text',()=>{
 const parent=scope.entries.find(entry=>entry.id==='cet-english-2016:01072'),related=parent.related[0];
 assert.equal(parent.headword,'connect');assert.equal(parent.page,41);assert.equal(related.raw,'connection/Ｇxion');assert.equal(related.headword,'connection');assert.deepEqual(related.variants,['connexion']);
 const candidate=families.entries.find(entry=>entry.parentSourceEntryId===parent.id&&entry.relatedIndex===0);assert.deepEqual(candidate.variants,['connexion']);assert.equal(candidate.raw,related.raw);
 const evidence=source.normalizationEvidence.find(item=>item.raw===related.raw);assert.equal(evidence.evidencePage,15);assert.equal(evidence.evidencePdfPage,20);
 assert(!scope.entries.some(entry=>entry.related.some(form=>[form.headword,...form.variants].includes('connecxion'))));
});

test('the visibly separated owing to phrase is recovered without overwriting its original extracted raw field',()=>{
 const parent=scope.entries.find(entry=>entry.id==='cet-english-2016:03417'),related=parent.related[0];
 assert.equal(parent.headword,'owe');assert.equal(parent.page,97);assert.equal(parent.pdfPage,102);assert.equal(related.raw,'owingto');assert.equal(related.headword,'owing to');assert.deepEqual(related.variants,[]);
 const candidate=families.entries.find(entry=>entry.parentSourceEntryId===parent.id&&entry.relatedIndex===0);assert.equal(candidate.raw,'owingto');assert.equal(candidate.headword,'owing to');
});

test('the printed instal(l)ation uncertainty is preserved in both provenance layers and all inventory counts remain unchanged',()=>{
 const parent=scope.entries.find(entry=>entry.id==='cet-english-2016:02571'),related=parent.related[0];
 assert.equal(related.raw,'instal(l)ation');assert.equal(related.headword,'instalation');assert.deepEqual(related.variants,['installation']);assert.equal(related.editorialCorrection.status,'needs-review');
 assert.deepEqual(related.editorialCorrection.evidence,{page:77,pdfPage:82});
 const candidate=families.entries.find(entry=>entry.parentSourceEntryId===parent.id&&entry.relatedIndex===0);assert.deepEqual(candidate.editorialCorrection,related.editorialCorrection);
 assert.equal(scope.entries.length,5377);assert.equal(scope.counts.relatedRows,2520);assert.equal(families.entries.length,2520);assert.equal(families.baseScopeHash,scopeHash(scope));assert.equal(read('content/scopes/hvet-english-2021.json').entries.length,3000);
});

test('the visible baby boomer word boundary is normalized while preserving the extracted related raw',()=>{
 const parent=scope.entries.find(entry=>entry.id==='cet-english-2016:00376'),related=parent.related[0];
 assert.equal(parent.headword,'baby boom');assert.equal(parent.page,24);assert.equal(parent.pdfPage,29);assert.equal(related.raw,'babyboomer');assert.equal(related.headword,'baby boomer');assert.deepEqual(related.variants,[]);
 const candidate=families.entries.find(entry=>entry.parentSourceEntryId===parent.id&&entry.relatedIndex===0);assert.equal(candidate.raw,'babyboomer');assert.equal(candidate.headword,'baby boomer');
});

test('the coup parenthetical completion remains a physical record but cannot be treated as an independent lemma or main variant',()=>{
 const parent=scope.entries.find(entry=>entry.id==='cet-english-2016:01186'),related=parent.related[0];
 assert.equal(parent.headword,'coup');assert.equal(parent.raw,'★coup');assert.deepEqual(parent.variants,[]);assert.equal(related.raw,'(d􀆳état)');assert.equal(related.headword,"d'état");
 assert.equal(related.relationship,'parenthetical-complement');assert.equal(related.composedHeadword,"coup d'état");assert.equal(related.includeAsStandalone,false);assert.deepEqual(related.compositionEvidence,{page:44,pdfPage:49,visibleText:'★coup (d’état)',basis:'The parenthesized completion follows coup on the same main headword line.'});
 const candidate=families.entries.find(entry=>entry.parentSourceEntryId===parent.id&&entry.relatedIndex===0);for(const key of ['relationship','composedHeadword','includeAsStandalone','compositionEvidence'])assert.deepEqual(candidate[key],related[key]);
 assert.equal(families.entries.length,2520);assert.equal(families.counts.parentheticalComplementRows,1);assert.equal(families.counts.excludedFromStandaloneReviewRows,1);assert.equal(scope.entries.length,5377);
});
