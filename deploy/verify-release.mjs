import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {assertCatalogStats} from '../scripts/release-metadata.mjs';

export function verifyTree(directory,manifest,{exclude=[]}={}) {
 const root=fs.realpathSync(directory),entries=new Map();
 for(const line of fs.readFileSync(path.join(root,manifest),'utf8').trim().split(/\r?\n/)){
  const match=/^([a-f0-9]{64})  ([A-Za-z0-9_./@+-]+)$/.exec(line);
  if(!match)throw new Error('Invalid hash manifest line');
  const file=match[2];
  if(file.startsWith('/')||file.split('/').some(part=>part==='..'||part==='.'||part==='')||entries.has(file)||file===manifest)throw new Error('Unsafe or duplicate manifest path');
  entries.set(file,match[1]);
 }
 const seen=new Set();
 function walk(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
  const absolute=path.join(folder,entry.name),relative=path.relative(root,absolute).replaceAll('\\','/');
  if(entry.isSymbolicLink()||(!entry.isDirectory()&&!entry.isFile()))throw new Error('Release contains a link or special file');
  if(entry.isDirectory()){walk(absolute);continue;}
  if(relative===manifest||exclude.includes(relative))continue;
  if(!entries.has(relative))throw new Error('Unlisted release file: '+relative);
  if(/(^|\/)(?:\.env[^/]*|\.local|node_modules|\.git|.*\.private\..*)($|\/)/.test(relative))throw new Error('Private or local-only file in release');
  const digest=createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
  if(digest!==entries.get(relative))throw new Error('Hash mismatch: '+relative);
  seen.add(relative);
 }}
 walk(root);
 if(seen.size!==entries.size)throw new Error('Manifest includes missing files');
 return seen.size;
}
if(process.argv[1]&&path.resolve(process.argv[1])===path.resolve(import.meta.filename)){
 try{
  const root=fs.realpathSync(process.argv[2]);
  if(process.argv.includes('--static')){console.log(JSON.stringify({verified:verifyTree(root,'SHA256SUMS')}));}
  else{
   const sha=fs.readFileSync(path.join(root,'RELEASE'),'utf8').trim();
   if(!/^[a-f0-9]{40}$/.test(sha))throw new Error('RELEASE must contain a full Git commit');
   const count=verifyTree(root,'RELEASE-SHA256SUMS');
   verifyTree(path.join(root,'dist/public'),'SHA256SUMS');
   const release=JSON.parse(fs.readFileSync(path.join(root,'dist/public/release.json'),'utf8'));
   if(release.commit!==sha||release.basePath!=='/wordtrail')throw new Error('Release commit or base path mismatch');
   assertCatalogStats(release,JSON.parse(fs.readFileSync(path.join(root,'content/catalog.json'),'utf8')));
   for(const file of ['package-lock.json','server/native.mjs','server/postgres.mjs','deploy/wordtrail-api.service'])if(!fs.statSync(path.join(root,file)).isFile())throw new Error('Missing production file');
   console.log(JSON.stringify({commit:sha,verified:count,basePath:release.basePath}));
  }
 }catch(error){console.error('Release verification failed: '+error.message);process.exitCode=1;}
}
