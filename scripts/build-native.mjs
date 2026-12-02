import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {catalogStats} from './release-metadata.mjs';
export function nativeBody(url,source,{base,previous,version}){
 let body=source.replaceAll(previous,version);
 if(url==='/'){
  body=body.replace('<head>','<head><script>window.WORDTRAIL_CONFIG='+JSON.stringify({basePath:base,authMode:'local'})+';</script>');
  body=body.replace(/(href|src)="\/(?!\/)/g,(_,attr)=>attr+'="'+base+'/');
 }else if(url==='/sw.js')body=body.replace(/(['"])\/(.*?)\1/g,(_,quote,tail)=>quote+base+'/'+tail+quote);
 else if(url==='/manifest.webmanifest'){
  const manifest=JSON.parse(body);manifest.id=base+'/';manifest.scope=base+'/';manifest.start_url=base+'/';
  for(const icon of manifest.icons||[])icon.src=base+'/'+icon.src.replace(/^\//,'');body=JSON.stringify(manifest);
 }
 return body;
}
export function writeNativeAssets(){
 const root=fileURLToPath(new URL('../',import.meta.url)),base=(process.env.APP_BASE_PATH||'/wordtrail').replace(/\/$/,'');
 if(!/^\/[a-zA-Z0-9_-]+$/.test(base))throw new Error('APP_BASE_PATH must be one simple path segment');
 const assets=JSON.parse(fs.readFileSync(path.join(root,'build/assets.json'),'utf8'));
 const previous=assets['/sw.js'].body.match(/const VERSION='([^']+)'/)[1];
 const version=createHash('sha256').update(previous+'\0'+base+'\0local').digest('hex').slice(0,16);
 const output=path.join(root,'dist/public');fs.rmSync(path.join(output,'catalog'),{recursive:true,force:true});fs.mkdirSync(output,{recursive:true});const hashes=[];
 for(const [url,asset] of Object.entries(assets)){
  const filename=url==='/'?'index.html':url.slice(1),body=nativeBody(url,asset.body,{base,previous,version});
  fs.mkdirSync(path.dirname(path.join(output,filename)),{recursive:true});fs.writeFileSync(path.join(output,filename),body);hashes.push(createHash('sha256').update(body).digest('hex')+'  '+filename);
 }
 const commit=process.env.WORDTRAIL_RELEASE||execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const catalog=JSON.parse(fs.readFileSync(path.join(root,'content/catalog.json'),'utf8'));
 const release=JSON.stringify({commit,assetVersion:version,basePath:base,...catalogStats(catalog)});
 fs.writeFileSync(path.join(output,'release.json'),release);hashes.push(createHash('sha256').update(release).digest('hex')+'  release.json');
 fs.writeFileSync(path.join(output,'SHA256SUMS'),hashes.sort().join('\n')+'\n');
 console.log(JSON.stringify({nativeBuild:'passed',basePath:base,assetVersion:version,files:hashes.length}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))writeNativeAssets();
