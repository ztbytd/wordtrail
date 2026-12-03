import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {catalog} from './validate-content.mjs';
import {shardCatalog} from './catalog-shards.mjs';
import {bookShards,currentBook,lazyBook,wordShards,unitWords} from '../shared/catalog.mjs';
import {lessonsFor} from '../shared/core.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));process.chdir(root);
const esbuild=await import(process.env.WORDTRAIL_ESBUILD?pathToFileURL(process.env.WORDTRAIL_ESBUILD).href:'esbuild');
const c=catalog();fs.mkdirSync('build',{recursive:true});fs.mkdirSync('dist/server',{recursive:true});fs.mkdirSync('dist/.openai',{recursive:true});
fs.writeFileSync('content/catalog.json',JSON.stringify(c));
// T11: the page embeds only the catalog index; words ship as hashed shards.
const {index,files:catalogFiles}=shardCatalog(c),indexBody=catalogFiles['catalog/index.json'];
fs.rmSync('build/catalog',{recursive:true,force:true});fs.mkdirSync('build/catalog',{recursive:true});
for(const [file,body] of Object.entries(catalogFiles))fs.writeFileSync(path.join('build',file),body);
const app=await esbuild.build({entryPoints:['client/app.mjs'],bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,write:false,legalComments:'inline'});
const htmlTemplate=fs.readFileSync('client/index.html','utf8'),swTemplate=fs.readFileSync('client/sw.js','utf8');
const style=['client/style.css','client/dashboard.css'].map(file=>fs.readFileSync(file,'utf8')).join('\n');
const vendor=fs.readFileSync('vendor/wt-components.js','utf8'),vendorStyle=fs.readFileSync('vendor/wt-components.css','utf8');
// The index lists every shard hash, so the version still follows all content.
const version=createHash('sha256').update([app.outputFiles[0].text,style,vendor,vendorStyle,indexBody,htmlTemplate,swTemplate].join('\0')).digest('hex').slice(0,16);
const html=htmlTemplate.replaceAll('__ASSET_VERSION__',version).replace('__CATALOG_INDEX_JSON__',()=>indexBody.replaceAll('<','\\u003c'));
const assets={
 '/':{body:html,type:'text/html; charset=utf-8'},
 '/app.js':{body:app.outputFiles[0].text,type:'text/javascript; charset=utf-8'},
 '/style.css':{body:style,type:'text/css; charset=utf-8'},
 '/vendor.js':{body:vendor,type:'text/javascript; charset=utf-8'},
 '/vendor.css':{body:vendorStyle,type:'text/css; charset=utf-8'}
};
for(const [file,type] of [['icon.svg','image/svg+xml'],['manifest.webmanifest','application/manifest+json'],['sw.js','text/javascript; charset=utf-8']])assets['/'+file]={body:fs.readFileSync('client/'+file,'utf8').replaceAll('__ASSET_VERSION__',version),type};
for(const [file,body] of Object.entries(catalogFiles))assets['/'+file]={body,type:'application/json; charset=utf-8'};
fs.writeFileSync('build/assets.json',JSON.stringify(assets));
await esbuild.build({entryPoints:['server/worker.mjs'],outfile:'dist/server/index.js',bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'inline'});
fs.copyFileSync('.openai/hosting.json','dist/.openai/hosting.json');
const {writeNativeAssets}=await import('./build-native.mjs');writeNativeAssets();
// Match the initial unit loading used by the client for large books.
const initialBook=currentBook(index,[]),initialShards=lazyBook(index,initialBook)?wordShards(index,unitWords(index,initialBook,0)):bookShards(index,initialBook);
const firstScreen=['/','/app.js','/style.css','/vendor.js','/vendor.css',...initialShards.map(id=>'/'+index.shards[id].path)];
const size=list=>list.reduce((n,url)=>n+Buffer.byteLength(assets[url].body),0),gzip=list=>list.reduce((n,url)=>n+gzipSync(assets[url].body).length,0);
console.log(JSON.stringify({build:'passed',books:c.books.length,uniqueSenses:Object.keys(c.words).length,lessons:c.books.reduce((n,b)=>n+lessonsFor(b).length,0),workerBytes:fs.statSync('dist/server/index.js').size,
 shards:Object.fromEntries(Object.entries(index.shards).map(([id,shard])=>[id,shard.bytes])),indexBytes:Buffer.byteLength(indexBody),firstScreenBytes:size(firstScreen),firstScreenGzipBytes:gzip(firstScreen)}));
