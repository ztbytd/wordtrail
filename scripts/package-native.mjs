import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {assertCatalogStats} from './release-metadata.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const destination=path.resolve(process.argv[2]||path.join(root,'../wordtrail-native.tar.gz'));
if(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}).trim())throw new Error('Commit all source changes before packaging');
const sha=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
const release=JSON.parse(fs.readFileSync(path.join(root,'dist/public/release.json'),'utf8'));
if(release.commit!==sha)throw new Error('Build must match the current source commit');
assertCatalogStats(release,JSON.parse(fs.readFileSync(path.join(root,'content/catalog.json'),'utf8')));
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'wordtrail-release-'));
const source=path.join(stage,'source.tar');fs.writeFileSync(source,execFileSync('git',['archive','--format=tar',sha],{cwd:root,maxBuffer:128*1024*1024}));
const directory=path.join(stage,'release');fs.mkdirSync(directory);execFileSync('tar',['-xf',source,'-C',directory]);
fs.cpSync(path.join(root,'dist/public'),path.join(directory,'dist/public'),{recursive:true});
fs.writeFileSync(path.join(directory,'RELEASE'),sha+'\n');
const sums=[];
function walk(folder){for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
 const file=path.join(folder,entry.name),relative=path.relative(directory,file).replaceAll('\\','/');
 if(entry.isSymbolicLink())throw new Error('Release contains an unexpected symlink');
 if(entry.isDirectory())walk(file);else{
  if(/(^|\/)(?:\.env[^/]*|\.local|node_modules|\.git|.*\.private\..*)($|\/)/.test(relative))throw new Error('Private or local-only file in release: '+relative);
  sums.push(createHash('sha256').update(fs.readFileSync(file)).digest('hex')+'  '+relative);
 }
}}
walk(directory);fs.writeFileSync(path.join(directory,'RELEASE-SHA256SUMS'),sums.sort().join('\n')+'\n');
fs.mkdirSync(path.dirname(destination),{recursive:true});execFileSync('tar',['-czf',destination,'-C',directory,'.']);
const digest=createHash('sha256').update(fs.readFileSync(destination)).digest('hex');
fs.writeFileSync(destination+'.sha256',digest+'  '+path.basename(destination)+'\n');
console.log(JSON.stringify({commit:sha,archive:destination,sha256:digest,files:sums.length}));
