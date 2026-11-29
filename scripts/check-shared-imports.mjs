// T24: everything in shared/ must load in plain Node, with no browser globals
// and no imports from client/ or server/, so a native client can reuse it.
//   node scripts/check-shared-imports.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=fileURLToPath(new URL('../shared/',import.meta.url));
const BROWSER=['window','document','localStorage','navigator','indexedDB'];

export async function checkShared(directory=root){
 const problems=[],files=fs.readdirSync(directory).filter(name=>name.endsWith('.mjs')).sort();
 for(const name of files){
  const file=path.join(directory,name),source=fs.readFileSync(file,'utf8');
  for(const match of source.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)){
   const target=match[1];
   if(target.startsWith('.')){if(!path.resolve(directory,target).startsWith(path.resolve(directory)+path.sep))problems.push(name+' 引用了 shared/ 之外的文件：'+target);}
   else if(!target.startsWith('node:'))problems.push(name+' 引用了外部包：'+target);
  }
  try{await import(pathToFileURL(file).href+'?check');}catch(error){problems.push(name+' 无法在纯 Node 中导入：'+error.message);}
 }
 for(const name of BROWSER)if(name in globalThis&&name!=='navigator')problems.push('导入过程中出现了浏览器全局变量 '+name);
 return {files,problems};
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop())){
 const {files,problems}=await checkShared();
 if(problems.length){for(const line of problems)console.error(line);process.exitCode=1;}
 else console.log(JSON.stringify({shared:'portable',modules:files.length}));
}
