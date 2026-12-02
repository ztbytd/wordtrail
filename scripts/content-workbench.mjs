// Local human review only. Automatic checks never create review evidence.
// node scripts/content-workbench.mjs serve [--port 4317]
// node scripts/content-workbench.mjs publish batch.json [more.json] [--ids a,b]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries,entriesToWords,validateAliases,validateCatalog,parseWords,optionReference} from '../shared/core.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {checkContent} from './content-checks.mjs';
import {checkPublishedIds} from './validate-content.mjs';

const PROJECT=fileURLToPath(new URL('../',import.meta.url));
export const MAX_JSON_BYTES=1024*1024;
const hash=text=>createHash('sha256').update(text).digest('hex');
function canonical(value){return Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);}
// Status is workflow metadata: publishing an approved draft keeps its content
// hash. Every lexical field, sense, context, variant and version remains bound.
export const entryHash=entry=>hash(canonical(entry&&typeof entry==='object'&&!Array.isArray(entry)?Object.fromEntries(Object.entries(entry).filter(([key])=>key!=='status')):entry));
export function humanReviewValid(entry,record){return record?.kind==='human'&&record.decision==='approved'&&record.entryId===entry?.id&&record.contentHash===entryHash(entry)&&typeof record.reviewer==='string'&&!!record.reviewer.trim()&&typeof record.reviewedAt==='string'&&Number.isFinite(Date.parse(record.reviewedAt))&&typeof record.notes==='string';}
function choiceErrors(words,aliases,ids){
 const errors=[],catalog={words,aliases};
 for(const id of ids){
  const word=words[id],refs=[id,...word.distractors].map(value=>optionReference(catalog,value));
  try{
   const choices=meaningChoices(catalog,{options:refs.map(ref=>ref.word),optionRefs:refs,answerId:id,meaning:word.meaning});
   const labels=choices.map(choice=>choice.label.normalize('NFKC').trim());if(new Set(labels).size!==labels.length)errors.push(id+' 认义选项的中文释义重复');
  }catch(error){errors.push(id+' '+error.message);}
 }
 return errors;
}
class WorkbenchError extends Error{constructor(status,message){super(message);this.status=status;}}
const fail=(status,message)=>{throw new WorkbenchError(status,message);};
const inside=(base,target)=>target===base||target.startsWith(base+path.sep);
function bounded(value){
 const stack=[[value,0]];let count=0;
 while(stack.length){const [item,depth]=stack.pop();if(depth>32||++count>50000)fail(413,'JSON 结构过大');if(item&&typeof item==='object')for(const child of Object.values(item))stack.push([child,depth+1]);}
 return value;
}
function readJSON(file,fallback,max=MAX_JSON_BYTES){
 if(!fs.existsSync(file)){if(fallback!==undefined)return fallback;fail(404,'文件不存在');}
 if(fs.statSync(file).size>max)fail(413,'JSON 文件超过大小限制');
 try{return bounded(JSON.parse(fs.readFileSync(file,'utf8')));}catch(error){if(error instanceof WorkbenchError)throw error;fail(400,'JSON 无法解析');}
}
function atomicJSON(file,value){
 const temporary=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{fs.writeFileSync(temporary,JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
}
function directory(base,relative){
 let current=base;
 for(const part of relative.split('/')){current=path.join(current,part);if(!fs.existsSync(current))fs.mkdirSync(current);if(fs.lstatSync(current).isSymbolicLink()||!fs.statSync(current).isDirectory())fail(400,'内容目录不能使用链接');}
 return current;
}
function safeFile(base,name,{existing=true}={}){
 if(typeof name!=='string'||!name||name.length>240||path.isAbsolute(name)||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||!name.endsWith('.json'))fail(400,'草稿路径无效');
 const file=path.resolve(base,name);if(!inside(base,file))fail(400,'草稿路径越界');
 let current=base;
 for(const part of name.split('/')){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())fail(400,'内容文件不能使用链接');}
 if(existing&&!fs.existsSync(file))fail(404,'文件不存在');
 if(fs.existsSync(file)&&!fs.statSync(file).isFile())fail(400,'内容文件无效');
 return file;
}
function filesIn(base,relative=''){
 const found=[];
 for(const item of fs.readdirSync(path.join(base,relative),{withFileTypes:true})){if(item.isSymbolicLink())continue;const name=relative?relative+'/'+item.name:item.name;if(item.isDirectory())found.push(...filesIn(base,name));else if(item.isFile()&&item.name.endsWith('.json'))found.push(name);if(found.length>5000)fail(413,'草稿文件过多');}
 return found.sort();
}

export function createReviewStore({root=PROJECT,now=()=>new Date().toISOString()}={}){
 root=fs.realpathSync(root);
 const drafts=directory(root,'content/drafts'),reviews=directory(root,'content/reviews'),published=directory(root,'content/words');
 const reviewPath=(id,contentHash)=>safeFile(reviews,hash(id).slice(0,20)+'-'+contentHash+'.json',{existing:false});
 function existing(){
  const entries=filesIn(published).flatMap(name=>{const value=readJSON(safeFile(published,name),undefined,8*MAX_JSON_BYTES);if(!Array.isArray(value))fail(400,'已发布词条文件必须是数组');return value;});
  const structure=validateEntries(entries);if(structure.length)fail(409,'现有词库结构无效：'+structure.join('；'));
  const info=readJSON(path.join(root,'content/books.json'),{version:1,notice:'',books:[]},8*MAX_JSON_BYTES),words=entriesToWords(entries);
  const legacy=path.join(root,'content/words.txt');if(fs.existsSync(legacy))Object.assign(words,parseWords(fs.readFileSync(legacy,'utf8')));
  return {entries,words,books:info.books||[],version:info.version,notice:info.notice,aliases:readJSON(path.join(root,'content/aliases.json'),{}),publishedIds:readJSON(path.join(root,'content/published-ids.json'),[])};
 }
 function readDraft(name){
  const file=safeFile(drafts,name),entries=readJSON(file);
  if(!Array.isArray(entries)||entries.length>1000)fail(400,'草稿必须是最多1000个词条的数组');
  return {entries,fileHash:hash(fs.readFileSync(file)),file};
 }
 function validation(entry,base=existing(),candidates=[entry]){
  const errors=validateEntries([entry]);if(errors.length)return {errors,warnings:[]};
  const own=entriesToWords([entry],{statuses:['draft','reviewed','published']}),clashes=Object.keys(own).filter(id=>Object.hasOwn(base.words,id)||Object.hasOwn(base.aliases,id)||base.publishedIds.includes(id));
  if(clashes.length)return {errors:clashes.map(id=>'已有或历史词条 ID 不能覆盖：'+id),warnings:[]};
  const valid=candidates.filter(candidate=>!validateEntries([candidate]).length),words={...base.words,...entriesToWords(valid,{statuses:['draft','reviewed','published']})};
  const result=checkContent({books:base.books,words}),mine=list=>list.filter(item=>Object.hasOwn(own,item.id)).map(item=>item.id+' '+item.message);
  return {errors:[...mine(result.errors),...choiceErrors(words,base.aliases,Object.keys(own))],warnings:mine(result.warnings)};
 }
 function evidence(entry){const contentHash=entryHash(entry),record=readJSON(reviewPath(entry?.id||'',contentHash),null);return {contentHash,record,approved:humanReviewValid(entry,record)};}
 function inspect(name){
  const {entries,fileHash}=readDraft(name),base=existing();
  const words={...base.words,...entriesToWords(entries.filter(entry=>!validateEntries([entry]).length),{statuses:['draft','reviewed','published']})};
  return {file:name,fileHash,entries,items:entries.map(entry=>({entryId:entry?.id||'',...evidence(entry),validation:validation(entry,base,entries),choices:(Array.isArray(entry?.senses)?entry.senses:[]).map(sense=>({senseId:sense?.id,options:listOptions(sense,words,base.aliases)})),preview:(Array.isArray(entry?.senses)?entry.senses:[]).flatMap(sense=>(Array.isArray(sense?.contexts)?sense.contexts:[]).map(context=>({senseId:sense?.id,cloze:context?.cloze,filled:String(context?.cloze||'').replaceAll('____',entry?.word||''),translation:context?.translation})))}))};
 }
 function listOptions(sense,words,aliases){return [sense?.id,...(Array.isArray(sense?.distractors)?sense.distractors:[])].map(id=>optionReference({words,aliases},id));}
 function list(){return filesIn(drafts).map(file=>{try{const value=inspect(file);return {file,count:value.entries.length,approved:value.items.filter(item=>item.approved).length,errors:value.items.reduce((count,item)=>count+item.validation.errors.length,0)};}catch(error){return {file,error:error instanceof WorkbenchError?error.message:'文件无法读取'};}});}
 function save({file,entries,expectedHash}){
  const current=readDraft(file);if(expectedHash!==current.fileHash)fail(409,'草稿已修改，请重新载入');
  if(!Array.isArray(entries)||entries.length>1000)fail(400,'草稿必须是最多1000个词条的数组');bounded(entries);
  if(Buffer.byteLength(JSON.stringify(entries,null,2)+'\n')>MAX_JSON_BYTES)fail(413,'JSON 超过大小限制');
  atomicJSON(current.file,entries);return inspect(file);
 }
 function review({file,entryId,contentHash,reviewer,notes='',decision,humanConfirmed}){
  if(typeof entryId!=='string'||!entryId)fail(400,'请选择有效词条 ID');
  const {entries}=readDraft(file),matches=entries.filter(entry=>entry?.id===entryId);if(matches.length!==1)fail(400,'词条 ID 不存在或重复');
  const entry=matches[0];if(entryHash(entry)!==contentHash)fail(409,'词条已修改，当前审核无效');
  if(typeof reviewer!=='string'||!reviewer.trim()||reviewer.length>100||typeof notes!=='string'||notes.length>5000)fail(400,'请填写审校人，备注最多5000字');
  if(!['approve','return'].includes(decision))fail(400,'审核结论无效');
  if(decision==='approve'){
   if(humanConfirmed!==true)fail(400,'需要人工核对确认');
   const checked=validation(entry,existing(),entries);if(checked.errors.length)fail(422,'词条校验未通过：'+checked.errors.join('；'));
  }
  const record={entryId,contentHash,reviewer:reviewer.trim(),reviewedAt:now(),notes,kind:'human',decision:decision==='approve'?'approved':'returned'};
  atomicJSON(reviewPath(entryId,contentHash),record);return record;
 }
 function publish({files,ids}={}){
  const lock=path.join(reviews,'.publish.lock');let descriptor;
  try{descriptor=fs.openSync(lock,'wx');}catch(error){if(error.code==='EEXIST')fail(409,'另一个发布操作正在运行');throw error;}
  try{
   if(!Array.isArray(files)||!files.length)fail(400,'请选择草稿文件');
   const all=files.flatMap(file=>readDraft(file).entries),selected=ids?.length?all.filter(entry=>ids.includes(entry?.id)):all;
   if(!selected.length||ids?.some(id=>!selected.some(entry=>entry?.id===id)))fail(400,'未找到指定词条');
   const base=existing(),seen=new Set();
   for(const entry of selected){
    if(seen.has(entry.id))fail(409,'批次中词条 ID 重复：'+entry.id);seen.add(entry.id);
    if(!evidence(entry).approved)fail(409,'缺少当前内容的人工审核：'+entry.id);
    const checked=validation(entry,base,selected);if(checked.errors.length)fail(422,'整体词库校验未通过：'+checked.errors.join('；'));
   }
   const entries=selected.map(entry=>({...entry,status:'published'})),structure=validateEntries([...base.entries,...entries]);if(structure.length)fail(422,structure.join('；'));
   const words={...base.words,...entriesToWords(entries)},catalog={...base,words};
   const errors=[...validateCatalog(catalog),...validateAliases(base.aliases,words),...checkPublishedIds(base.publishedIds,words,base.aliases),...checkContent(catalog).errors.map(item=>item.id+' '+item.message),...choiceErrors(words,base.aliases,Object.keys(entriesToWords(entries)))];
   if(errors.length)fail(422,'整体词库校验未通过：'+errors.join('；'));
   const name='reviewed-'+hash(canonical(entries)).slice(0,20)+'.json',destination=safeFile(published,name,{existing:false});if(fs.existsSync(destination))fail(409,'发布批次已存在');
   // One complete batch is committed with one rename; an invalid batch writes
   // no published file and existing IDs/contexts are never changed.
   atomicJSON(destination,entries);return {file:'content/words/'+name,entryIds:entries.map(entry=>entry.id),count:entries.length};
  }finally{fs.closeSync(descriptor);fs.unlinkSync(lock);}
 }
 return {list,inspect,save,review,publish};
}

function readBody(request,max){
 return new Promise((resolve,reject)=>{let size=0,chunks=[],oversized=false;
  request.on('data',chunk=>{size+=chunk.length;if(size>max){if(!oversized){oversized=true;chunks=[];reject(new WorkbenchError(413,'JSON 超过大小限制'));}}else if(!oversized)chunks.push(chunk);});
  request.on('end',()=>{if(oversized)return;try{resolve(bounded(JSON.parse(Buffer.concat(chunks).toString('utf8'))));}catch(error){reject(error instanceof WorkbenchError?error:new WorkbenchError(400,'JSON 无法解析'));}});request.on('error',reject);
 });
}
export function createWorkbench({root=PROJECT,token=randomBytes(32).toString('hex'),maxBytes=MAX_JSON_BYTES,now}={}){
 const store=createReviewStore({root,now});let server;
 const json=(response,status,value)=>{response.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});response.end(JSON.stringify(value));};
 server=http.createServer(async(request,response)=>{
  try{
   const address=server.address(),host='127.0.0.1:'+address.port,origin='http://'+host;
   if(request.headers.host!==host)fail(403,'只允许本机地址');
   if(request.headers.origin&&request.headers.origin!==origin)fail(403,'来源不被允许');
   const url=new URL(request.url,origin);
   if(request.method==='GET'&&url.pathname==='/'){
    const html=fs.readFileSync(new URL('./content-workbench.html',import.meta.url),'utf8').replaceAll('__WORKBENCH_TOKEN__',token);
    response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; script-src 'nonce-"+token+"'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});response.end(html);return;
   }
   if(request.method==='GET'&&url.pathname==='/api/drafts')return json(response,200,store.list());
   if(request.method==='GET'&&url.pathname==='/api/draft')return json(response,200,store.inspect(url.searchParams.get('file')));
   if(request.method!=='POST')fail(405,'请求方式不被允许');
   const supplied=request.headers['x-wordtrail-csrf'],proof=typeof supplied==='string'?Buffer.from(supplied):Buffer.alloc(0),expected=Buffer.from(token);
   if(request.headers.origin!==origin||proof.length!==expected.length||!timingSafeEqual(proof,expected))fail(403,'请求验证失败，请重新载入工作台');
   if((request.headers['content-type']||'').split(';')[0]!=='application/json')fail(415,'请发送 JSON');
   const body=await readBody(request,maxBytes);
   if(url.pathname==='/api/save')return json(response,200,store.save(body));
   if(url.pathname==='/api/validate')return json(response,200,store.inspect(body.file));
   if(url.pathname==='/api/review')return json(response,200,store.review(body));
   fail(404,'路径不存在');
  }catch(error){json(response,error instanceof WorkbenchError?error.status:500,{error:error instanceof WorkbenchError?error.message:'工作台操作失败'});}
 });
 return {server,token,store};
}

export async function main(args=process.argv.slice(2)){
 const command=args.shift()||'serve';
 if(command==='publish'){
  const files=[];let ids;
  while(args.length){const value=args.shift();if(value==='--ids'){if(ids||!args[0])fail(400,'--ids 参数无效');ids=args.shift().split(',');}else if(value.startsWith('--'))fail(400,'未知参数');else files.push(value);}
  const result=createReviewStore().publish({files,ids});console.log(JSON.stringify(result));return result;
 }
 if(command!=='serve')fail(400,'用法：content-workbench.mjs serve [--port 4317] 或 publish <草稿.json> [--ids id1,id2]');
 let port=4317;if(args.length){if(args.length!==2||args[0]!=='--port'||!/^\d+$/.test(args[1]))fail(400,'端口参数无效');port=Number(args[1]);}if(port<1||port>65535)fail(400,'端口参数无效');
 const {server}=createWorkbench();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});console.log('内容审校工作台：http://127.0.0.1:'+port);return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
