import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {verifyTree} from './verify-release.mjs';

function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-hashes-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
const line=(name,body)=>createHash('sha256').update(body).digest('hex')+'  '+name+'\n';
test('release manifest accepts complete regular files and detects changes',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'app.js'),'a');fs.writeFileSync(path.join(root,'SHA256SUMS'),line('app.js','a'));
 assert.equal(verifyTree(root,'SHA256SUMS'),1);
 fs.writeFileSync(path.join(root,'app.js'),'changed');assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Hash mismatch/);
});
test('release manifest rejects missing, unlisted and private files',t=>{
 const root=fixture(t);fs.writeFileSync(path.join(root,'SHA256SUMS'),line('missing.js','a'));
 assert.throws(()=>verifyTree(root,'SHA256SUMS'),/missing/);
 fs.writeFileSync(path.join(root,'extra.js'),'a');assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Unlisted/);
 fs.unlinkSync(path.join(root,'extra.js'));fs.writeFileSync(path.join(root,'.env'),'a');fs.writeFileSync(path.join(root,'SHA256SUMS'),line('.env','a'));
 assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Private/);
});
test('release manifest rejects escaping paths, duplicates and symlinks',t=>{
 const root=fixture(t);
 for(const name of ['../escape','/escape','dir/../escape','./escape','dir//escape']){
  fs.writeFileSync(path.join(root,'SHA256SUMS'),line(name,'a'));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/Unsafe/);
 }
 fs.writeFileSync(path.join(root,'SHA256SUMS'),line('app.js','a').repeat(2));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/duplicate/);
 fs.writeFileSync(path.join(root,'target'),'a');
 try{fs.symlinkSync(path.join(root,'target'),path.join(root,'link'));}catch(error){if(error.code==='EPERM'){t.diagnostic('Symlink creation unavailable in this Windows session');return;}throw error;}
 fs.writeFileSync(path.join(root,'SHA256SUMS'),line('target','a')+line('link','a'));assert.throws(()=>verifyTree(root,'SHA256SUMS'),/link/);
});
