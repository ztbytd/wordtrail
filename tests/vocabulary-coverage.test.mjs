import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {analyzeCoverage,normalizeScopeWord,scopeCounts,validateScopes,readCoverageInputs,coverageExitCode} from '../scripts/validate-coverage.mjs';

const row=(id,headword,extra={})=>({id,raw:headword,headword,page:1,pdfPage:2,grade:'cet4',variants:[],homograph:null,related:[],...extra});
const scope=(entries,extra={})=>({id:'test-scope',sourceId:'test-source',bookId:'cet4',status:'extracted',entries,counts:scopeCounts(entries),...extra});
const source={id:'test-source',sha256:'a'.repeat(64)};
const word=(text,id,status='published',extra={})=>({word:text,status,senses:[{id}],...extra});
const book=ids=>({id:'cet4',units:[{id:'test',words:ids}]});

test('coverage distinguishes draft availability, publication and membership in the requested book',()=>{
 const inputs={sources:[source],scopes:[scope([row('a','alpha'),row('b','beta'),row('g','gamma')])],entries:[word('alpha','a','draft'),word('beta','b'),word('gamma','g')],books:[book(['b']),{id:'cet6',units:[{words:['g']}]}]};
 const report=analyzeCoverage(inputs);assert.deepEqual(report.errors,[]);
 const result=report.scopes[0];assert.equal(result.availableHeadwords,3);assert.equal(result.publishedAnyBookHeadwords,2);assert.equal(result.publishedInBookHeadwords,1);assert.equal(result.missingHeadwords,2);assert.equal(result.senseCoverage,'not-assessed');
});

test('printed alternatives can match a spelling group while all-form coverage exposes absent alternatives',()=>{
 const report=analyzeCoverage({sources:[source],scopes:[scope([row('c','color',{variants:['colour'],related:[{headword:'colorful',variants:[]}]})])],entries:[word('colour','c')],books:[book(['c'])]}).scopes[0];
 assert.equal(report.lexicalCoverage,1);assert.equal(report.printedFormCoverage,0.5);assert.deepEqual(report.missingPrintedForms,['color']);
 const relatedOnly=analyzeCoverage({sources:[source],scopes:[scope([row('c','color',{related:[{headword:'colorful'}]})])],entries:[word('colorful','c')],books:[book(['c'])]}).scopes[0];
 assert.equal(relatedOnly.lexicalCoverage,0);assert.equal(relatedOnly.availableHeadwords,0);
});

test('homograph spelling matches do not claim that the numbered senses have been checked',()=>{
 const result=analyzeCoverage({sources:[source],scopes:[scope([row('m1','mine',{homograph:1}),row('m2','mine',{homograph:2})])],entries:[word('mine','m')],books:[book(['m'])]}).scopes[0];
 assert.equal(result.sourceHeadwordRows,2);assert.equal(result.distinctHeadwords,1);assert.equal(result.publishedInBookRowsWithSpellingMatch,2);assert.equal(result.homographRowsRequiringSenseReview,2);assert.equal(result.senseCoverage,'not-assessed');
});

test('pending examination metadata cannot report empty inventory as 100% coverage',()=>{
 const baseline=scope([row('a','alpha')]),pending=scope([],{id:'pending-2027',status:'pending',referenceScopeId:baseline.id});
 const result=analyzeCoverage({sources:[source],scopes:[baseline,pending]}).scopes[1];
 assert.equal(result.assessed,false);assert.equal(result.lexicalCoverage,null);assert.equal(result.referenceScopeId,baseline.id);
 assert.equal(coverageExitCode({errors:[],scopes:[result]},{requireSpellingCoverage:true}),1);
});

test('accepted published-entry variants match printed alternatives, and retired entries do not count',()=>{
 const rows=[row('c','color',{variants:['colour']})],inputs={sources:[source],scopes:[scope(rows)],entries:[word('color','c','published',{variants:['colour']})],books:[book(['c'])]};
 const result=analyzeCoverage(inputs);assert.equal(result.scopes[0].printedFormCoverage,1);assert.equal(coverageExitCode(result,{requireSpellingCoverage:true}),0);
 inputs.entries[0].retired=true;assert.equal(analyzeCoverage(inputs).scopes[0].publishedInBookHeadwords,0);
});

test('source rows require provenance, unique ids and current counts, and unresolved counts remain visible',()=>{
 const valid=scope([row('a','alpha')],{status:'extracted-count-review'});
 assert.equal(validateScopes([valid],[{...source,countDiscrepancy:-41}]).warnings.length,2);
 const broken=scope([row('a','alpha'),row('a','alpha',{page:null})]);broken.counts.headwordRows=99;
 const result=validateScopes([broken],[source]);assert(result.errors.some(error=>error.includes('duplicate')));assert(result.errors.some(error=>error.includes('page required')));
 const stale=scope([row('a','alpha')]);stale.counts.headwordRows=99;assert(validateScopes([stale],[source]).errors.some(error=>error.includes('stale headwordRows')));
 assert(validateScopes([valid,valid],[source]).errors.some(error=>error.includes('Scope ids must be unique')));
 assert(validateScopes([valid],[source,source]).errors.some(error=>error.includes('Source ids must be unique')));
});

test('official source datasets preserve extracted counts, grade marks, word families and editorial exceptions',()=>{
 const inputs=readCoverageInputs(),diagnostics=validateScopes(inputs.scopes,inputs.sources);assert.deepEqual(diagnostics.errors,[]);
 assert(inputs.sources.every(source=>source.type!=='extraction-audit'),'audit files are not source documents');
 const full=inputs.scopes.find(scope=>scope.id==='cet6-full-2016'),hvet=inputs.scopes.find(scope=>scope.id==='hvet-english-2021'),pending=inputs.scopes.find(scope=>scope.id==='gd-upgrade-public-english-2027');
 assert.equal(full.entries.length,5377);assert.deepEqual(full.counts.byGrade,{cet4:4114,cet6:1263});
 assert.equal(full.entries[0].raw,'a/an');assert.equal(full.entries.at(-1).headword,'zoom');
 const fulfilled=full.entries.find(entry=>entry.raw==='fulfil(l)');assert.deepEqual(fulfilled.variants,['fulfill']);assert.equal(fulfilled.related[0].headword,'fulfilment');
 assert(full.entries.some(entry=>entry.headword==='according to'));assert(full.entries.filter(entry=>entry.headword==='mine').every(entry=>Number.isInteger(entry.homograph)));
 for(const headword of ['Celsius','sober'])assert.equal(full.entries.find(entry=>entry.headword===headword).editorialCorrection.status,'needs-review');
 assert.equal(hvet.entries.length,3000);assert.deepEqual(hvet.counts.byGrade,{entry:2100,extension:400,foundation:500});
 const be=hvet.entries.find(entry=>entry.headword==='be');assert.deepEqual(be.variants,[]);assert.deepEqual(be.related.map(form=>form.headword),['am','is','are']);assert(be.raw.includes('(am, is, are)'));
 assert.equal(pending.status,'pending');assert.equal(pending.provisional,true);assert.deepEqual(pending.entries,[]);
 const metadata=inputs.sources.find(source=>source.id==='cet-english-2016');assert.equal(metadata.declaredHeadwordCount,5418);assert.equal(metadata.countDiscrepancy,-41);
 const audit=JSON.parse(fs.readFileSync(new URL('../content/sources/cet-english-2016.audit.json',import.meta.url),'utf8'));assert.equal(audit.pages.length,129);assert(audit.pages.every(page=>page.agree));assert.equal(audit.headwordRows,5377);assert.equal(audit.starredRows,1263);assert.equal(audit.inferences[0].status,'unconfirmed-by-source-authority');
});

test('normalization keeps exact spelling boundaries and accents',()=>{
 assert.equal(normalizeScopeWord('  O’CLOCK  '),"o'clock");assert.equal(normalizeScopeWord('Résumé'),'résumé');assert.notEqual(normalizeScopeWord('résumé'),normalizeScopeWord('resume'));assert.notEqual(normalizeScopeWord('baby boom'),normalizeScopeWord('babyboom'));
});
