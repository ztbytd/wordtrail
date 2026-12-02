import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {scopeHash} from '../scripts/compile-vocabulary.mjs';

const root=new URL('../',import.meta.url),read=file=>JSON.parse(fs.readFileSync(new URL(file,root),'utf8'));
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');

test('independent audits bind their PDF checksum and each current scope using the compiler canonical hash',()=>{
 for(const [sourceId,scopeIds] of [
  ['cet-english-2016',['cet4-2016','cet6-increment-2016','cet6-full-2016']],
  ['hvet-english-2021',['hvet-english-2021']]
 ]){
  const source=read('content/sources/'+sourceId+'.json');
  assert(source.independentAudit?.path,'missing independent audit for '+sourceId);
  const bytes=fs.readFileSync(new URL(source.independentAudit.path,root)),audit=JSON.parse(bytes.toString('utf8'));
  assert.equal(bytes.includes(13),false,'audit byte binding must use LF on every platform');
  assert.equal(digest(bytes),source.independentAudit.sha256,'audit file byte binding');
  assert.equal(audit.sourceId,sourceId);assert.equal(audit.type,'extraction-audit');assert.equal(audit.sourceSha256,source.sha256,'original PDF binding');
  assert.equal(audit.allPagesAgree,true);assert.equal(audit.headwordRows,source.counts.headwordRows);
  assert.equal(audit.pages.length,source.pdfPages[1]-source.pdfPages[0]+1);
  assert(audit.pages.every(page=>page.agree===true));
  assert.equal(audit.pages.reduce((n,page)=>n+page.pypdfHeadwordRows,0),audit.headwordRows);
  assert.deepEqual(Object.keys(audit.scopeHashes).sort(),scopeIds.toSorted());
  for(const id of scopeIds){
   const scope=read('content/scopes/'+id+'.json');
   assert.equal(audit.scopeHashes[id],scopeHash(scope),'Python/JavaScript canonical encoding disagreement for '+id);
   const changed=structuredClone(scope);changed.entries[0].raw+=' changed';
   assert.notEqual(audit.scopeHashes[id],scopeHash(changed),'scope row changes invalidate the binding');
   assert.equal(audit.scopeHashes[id],scopeHash({...scope,confirmation:{status:'pending'}}),'top-level confirmation is excluded in both implementations');
  }
 }
});

test('HVET audit uses an independent content-stream reconstruction and checks every row and grade',()=>{
 const audit=read('content/sources/hvet-english-2021.audit.json');
 assert.equal(audit.engine,'pypdf');assert(audit.method.includes('text matrices'));assert(audit.method.includes('MuPDF ruled-table'));
 assert.equal(audit.headwordRows,3000);assert.deepEqual(audit.byGrade,{entry:2100,extension:400,foundation:500});
 assert.equal(audit.pages.length,39);
 for(const page of audit.pages){
  assert.equal(page.pymupdfHeadwordRows,page.pypdfHeadwordRows);
  assert.match(page.pymupdfRowsSha256,/^[a-f0-9]{64}$/);assert.equal(page.pymupdfRowsSha256,page.pypdfRowsSha256,'raw text/grade/order mismatch on PDF page '+page.pdfPage);
  assert.equal(Object.values(page.byGrade).reduce((sum,count)=>sum+count,0),page.pypdfHeadwordRows);
 }
});

test('count uncertainty and the unconfirmed 2027 examination scope survive deterministic audit binding',()=>{
 const cet=read('content/sources/cet-english-2016.json'),audit=read(cet.independentAudit.path),gd=read('content/scopes/gd-upgrade-public-english-2027.json');
 assert.equal(cet.declaredHeadwordCount,5418);assert.equal(cet.countDiscrepancy,-41);assert.equal(audit.headwordRows,5377);
 assert.equal(audit.inferences[0].status,'unconfirmed-by-source-authority');
 assert.equal(gd.status,'pending');assert.equal(gd.provisional,true);assert.equal(gd.entries.length,0);
});
