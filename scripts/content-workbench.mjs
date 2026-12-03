// Explicit review evidence only. Automatic checks never create review evidence.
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
const text=value=>typeof value==='string'&&!!value.trim();
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const jsonHash=value=>hash(canonical(value));
export const CONTENT_REVIEW_SECTIONS=Object.freeze(['meaning','contexts','translations','distractors','metadata','sourceIdentity']);
const scopeOf=entries=>entries.map(entry=>({entryId:entry?.id??'',contentHash:entryHash(entry)})).sort((a,b)=>a.entryId.localeCompare(b.entryId));
const cleanScope=rows=>Array.isArray(rows)&&rows.length>0&&rows.every(row=>text(row?.entryId)&&hex(row.contentHash))&&new Set(rows.map(row=>row.entryId)).size===rows.length;
const sameScope=(a,b)=>cleanScope(a)&&cleanScope(b)&&canonical([...a].sort((x,y)=>x.entryId.localeCompare(y.entryId)))===canonical([...b].sort((x,y)=>x.entryId.localeCompare(y.entryId)));
const errorKeys=['structureErrors','historyIdErrors','catalogErrors','aliasErrors','publishedIdErrors','qualityErrors','choiceErrors','dependencyErrors'];
const checksComplete=snapshot=>snapshot?.kind==='content-review-checks'&&cleanScope(snapshot.scope)&&hex(snapshot.catalogHash)&&typeof snapshot.checks?.dependencyGraphClosed==='boolean'&&errorKeys.every(key=>Array.isArray(snapshot.checks[key]))&&Array.isArray(snapshot.checks.warnings);
const checksPassed=snapshot=>checksComplete(snapshot)&&snapshot.checks.dependencyGraphClosed===true&&errorKeys.every(key=>snapshot.checks[key].length===0);
function reviewRowValid(row){return text(row?.entryId)&&hex(row.contentHash)&&text(row.reviewer)&&row.reviewer.length<=100&&date(row.reviewedAt)&&typeof row.notes==='string'&&row.notes.length<=5000&&['approved','needs-correction'].includes(row.decision)&&CONTENT_REVIEW_SECTIONS.every(key=>['passed','needs-correction'].includes(row.sections?.[key]?.status)&&text(row.sections[key].notes))&&(row.decision!=='approved'||CONTENT_REVIEW_SECTIONS.every(key=>row.sections[key].status==='passed'));}

// A verifier caches each explicitly bound source once, then rechecks its bytes
// before publication/compilation commits. No authorization is inferred from QA.
export function createPublicationReviewVerifier({root=PROJECT}={}){
 root=fs.realpathSync(root);const sources=new Map(),packets=new Map();
 const read=ref=>{if(!ref||!text(ref.file)||!hex(ref.sha256))throw Error('审核来源缺少文件哈希');const file=safeFile(root,ref.file),key=ref.file+'\0'+ref.sha256;if(!sources.has(key)){const bytes=fs.readFileSync(file);if(bytes.length>64*MAX_JSON_BYTES||hash(bytes)!==ref.sha256)throw Error('审核来源哈希已改变');sources.set(key,{file,sha256:ref.sha256,value:bounded(JSON.parse(bytes.toString('utf8')),1000000)});}return sources.get(key).value;};
 function packet(record){
  const key=canonical([record.authorization,record.evidence]);if(packets.has(key))return packets.get(key);
  const authorization=read(record.authorization),evidence=read(record.evidence);
  if(authorization.kind!=='owner-content-review-authorization'||authorization.decision!=='authorize-content-review-publication'||!text(authorization.authorizationId)||!text(authorization.owner)||!text(authorization.userInstruction)||!date(authorization.authorizedAt)||authorization.humanReviewed!==false||!sameScope(authorization.entries,evidence.checksSnapshot?.scope)||canonical(authorization.evidence)!==canonical(record.evidence))throw Error('内容审核授权无效');
  if(evidence.kind!=='content-review-evidence'||evidence.humanReviewed!==false||!checksComplete(evidence.checksSnapshot)||evidence.checksSnapshotHash!==jsonHash(evidence.checksSnapshot)||!Array.isArray(evidence.entries)||!sameScope(evidence.entries.map(row=>({entryId:row.entryId,contentHash:row.contentHash})),authorization.entries)||!evidence.entries.every(reviewRowValid)||evidence.entries.some(row=>row.decision==='approved')&&!checksPassed(evidence.checksSnapshot))throw Error('内容审核证据不完整');
  const rows=new Map(evidence.entries.map(row=>[row.entryId,row])),value={authorization,evidence,rows};packets.set(key,value);return value;
 }
 function valid(entry,record,{checksSnapshotHash}={}){
  if(humanReviewValid(entry,record))return true;
  try{
   if(record?.kind!=='content-review'||record.humanReviewed!==false||record.decision!=='approved'||record.entryId!==entry?.id||record.contentHash!==entryHash(entry)||record.label!=='内容审核'||record.result!=='通过')return false;
   const data=packet(record),row=data.rows.get(entry.id);
   return row?.decision==='approved'&&row.contentHash===record.contentHash&&record.evidenceEntryHash===jsonHash(row)&&record.checksSnapshotHash===data.evidence.checksSnapshotHash&&(!checksSnapshotHash||record.checksSnapshotHash===checksSnapshotHash)&&record.reviewer===row.reviewer&&record.reviewedAt===row.reviewedAt&&record.notes===row.notes;
  }catch{return false;}
 }
 const verifySources=()=>{for(const source of sources.values())if(!fs.existsSync(source.file)||hash(fs.readFileSync(source.file))!==source.sha256)throw Error('审核来源在读取后已改变');};
 return {valid,packet,verifySources};
}
export function publicationReviewValid(entry,record,{verifier,...options}={}){return humanReviewValid(entry,record)||(verifier??createPublicationReviewVerifier(options)).valid(entry,record,options);}
function dependencyCheck(publishedEntries,entries){
 const baseline=entriesToWords(publishedEntries),drafts=entriesToWords(entries,{statuses:['draft','reviewed','published']}),nodes={...baseline,...drafts},errors=[],key=value=>String(value??'').normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ');
 const complete=(word,min)=>word&&Array.isArray(word.contexts)&&word.contexts.length>=min&&word.contexts.every(c=>text(c.cloze)&&(c.cloze.match(/____/g)||[]).length===1&&text(c.translation))&&Array.isArray(word.distractors)&&word.distractors.length>=3&&new Set(word.distractors).size===word.distractors.length;
 for(const word of Object.values(drafts)){
  if(!complete(word,3))errors.push(word.id+':actual-content-incomplete');
  const names=new Set([word.word,...word.variants??[]].map(key)),spellings=[];
  for(const id of word.distractors){const candidate=nodes[id];if(!candidate)errors.push(word.id+':actual-content-missing:'+id);else if(!complete(candidate,Object.hasOwn(baseline,id)?2:3))errors.push(word.id+':actual-dependency-incomplete:'+id);else{const spelling=key(candidate.word);if(names.has(spelling))errors.push(word.id+':target-option-spelling-collision:'+id);spellings.push(spelling);}}
  if(new Set(spellings).size!==spellings.length)errors.push(word.id+':option-spelling-collision');
 }
 return {draftGraphClosed:errors.length===0,errors};
}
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
function bounded(value,maxNodes=50000){
 const stack=[[value,0]];let count=0;
 while(stack.length){const [item,depth]=stack.pop();if(depth>32||++count>maxNodes)fail(413,'JSON 结构过大');if(item&&typeof item==='object')for(const child of Object.values(item))stack.push([child,depth+1]);}
 return value;
}
function readJSON(file,fallback,max=MAX_JSON_BYTES,maxNodes=50000){
 if(!fs.existsSync(file)){if(fallback!==undefined)return fallback;fail(404,'文件不存在');}
 if(fs.statSync(file).size>max)fail(413,'JSON 文件超过大小限制');
 try{return bounded(JSON.parse(fs.readFileSync(file,'utf8')),maxNodes);}catch(error){if(error instanceof WorkbenchError)throw error;fail(400,'JSON 无法解析');}
}
function atomicJSON(file,value){
 const bytes=JSON.stringify(value,null,2)+'\n';if(Buffer.byteLength(bytes)>64*MAX_JSON_BYTES)fail(413,'JSON 文件超过64MiB限制');bounded(value,1000000);
 const temporary=file+'.'+randomBytes(8).toString('hex')+'.tmp';
 try{fs.writeFileSync(temporary,bytes,{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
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
 const selectedSources=Symbol('selected-draft-sources');
 const drafts=directory(root,'content/drafts'),reviews=directory(root,'content/reviews'),published=directory(root,'content/words');
 const reviewPath=(id,contentHash)=>safeFile(reviews,hash(id).slice(0,20)+'-'+contentHash+'.json',{existing:false});
 function existing(){
  const entries=filesIn(published).flatMap(name=>{const value=readJSON(safeFile(published,name),undefined,64*MAX_JSON_BYTES,1000000);if(!Array.isArray(value))fail(400,'已发布词条文件必须是数组');return value;});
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
 function batchValidation(entries,base,{complete=false}={}){
  const structureErrors=validateEntries([...base.entries,...entries]),history=new Set(base.publishedIds),historyIdErrors=[],namespace=new Set([...Object.keys(base.words),...Object.keys(base.aliases),...base.entries.map(entry=>entry.id)]);
  for(const entry of entries)for(const id of [entry?.id,...(Array.isArray(entry?.senses)?entry.senses.map(s=>s.id):[])])if(namespace.has(id)||history.has(id))historyIdErrors.push('已有或历史词条 ID 不能覆盖：'+id);
  const selectedWords=structureErrors.length?{}:entriesToWords(entries,{statuses:['draft','reviewed','published']}),words={...base.words,...selectedWords},catalog={...base,words};
  const quality=structureErrors.length?{errors:[],warnings:[]}:checkContent(catalog),choices=structureErrors.length?[]:choiceErrors(words,base.aliases,Object.keys(selectedWords));
  const catalogErrors=structureErrors.length?[]:validateCatalog(catalog),aliasErrors=validateAliases(base.aliases,words),publishedIdErrors=checkPublishedIds(base.publishedIds,words,base.aliases);
  const byId=new Map(),put=(id,key,value)=>{if(!byId.has(id))byId.set(id,{errors:[],warnings:[]});byId.get(id)[key].push(value);};
  for(const item of quality.errors)put(item.id,'errors',item.id+' '+item.message);for(const item of quality.warnings)put(item.id,'warnings',item.id+' '+item.message);for(const message of choices)put(message.slice(0,message.indexOf(' ')),'errors',message);
  const dependency=complete&&!structureErrors.length?dependencyCheck(base.entries,entries):null,dependencyErrors=dependency?.errors??[];
  const checks={structureErrors,historyIdErrors,catalogErrors,aliasErrors,publishedIdErrors,qualityErrors:quality.errors.map(item=>item.id+' '+item.message),choiceErrors:choices,dependencyErrors,dependencyGraphClosed:dependency?.draftGraphClosed===true,warnings:quality.warnings};
  const snapshot={schema:1,kind:'content-review-checks',scope:scopeOf(entries),catalogHash:jsonHash({words,books:base.books,aliases:base.aliases,publishedIds:base.publishedIds}),checks};
  return {snapshot,checksSnapshotHash:jsonHash(snapshot),globalErrors:errorKeys.filter(key=>key!=='dependencyErrors').flatMap(key=>checks[key]),validation:entry=>({errors:[...structureErrors,...historyIdErrors,...(Array.isArray(entry?.senses)?entry.senses:[]).flatMap(sense=>byId.get(sense.id)?.errors??[])],warnings:(Array.isArray(entry?.senses)?entry.senses:[]).flatMap(sense=>byId.get(sense.id)?.warnings??[])})};
 }
 function evidence(entry,verifier=createPublicationReviewVerifier({root})){const contentHash=entryHash(entry),record=readJSON(reviewPath(entry?.id||'',contentHash),null);return {contentHash,record,approved:publicationReviewValid(entry,record,{verifier})};}
 function inspect(name){
  const {entries,fileHash}=readDraft(name),base=existing(),batch=batchValidation(entries,base),verifier=createPublicationReviewVerifier({root});
  const words={...base.words,...entriesToWords(entries.filter(entry=>!validateEntries([entry]).length),{statuses:['draft','reviewed','published']})};
  return {file:name,fileHash,entries,items:entries.map(entry=>({entryId:entry?.id||'',...evidence(entry,verifier),validation:batch.validation(entry),choices:(Array.isArray(entry?.senses)?entry.senses:[]).map(sense=>({senseId:sense?.id,options:listOptions(sense,words,base.aliases)})),preview:(Array.isArray(entry?.senses)?entry.senses:[]).flatMap(sense=>(Array.isArray(sense?.contexts)?sense.contexts:[]).map(context=>({senseId:sense?.id,cloze:context?.cloze,filled:String(context?.cloze||'').replaceAll('____',entry?.word||''),translation:context?.translation})))}))};
 }
 function listOptions(sense,words,aliases){return [sense?.id,...(Array.isArray(sense?.distractors)?sense.distractors:[])].map(id=>optionReference({words,aliases},id));}
 function list(){return filesIn(drafts).map(file=>{try{const value=inspect(file);return {file,count:value.entries.length,approved:value.items.filter(item=>item.approved).length,errors:value.items.reduce((count,item)=>count+item.validation.errors.length,0)};}catch(error){return {file,error:error instanceof WorkbenchError?error.message:'文件无法读取'};}});}
 function save({file,entries,expectedHash}){
  const current=readDraft(file);if(expectedHash!==current.fileHash)fail(409,'草稿已修改，请重新载入');
  if(!Array.isArray(entries)||entries.length>1000)fail(400,'草稿必须是最多1000个词条的数组');bounded(entries);
  if(Buffer.byteLength(JSON.stringify(entries,null,2)+'\n')>MAX_JSON_BYTES)fail(413,'JSON 超过大小限制');
  atomicJSON(current.file,entries);return inspect(file);
 }
 function review({file,entryId,contentHash,reviewer='内容审核',notes='',decision,humanConfirmed}){
  if(typeof entryId!=='string'||!entryId)fail(400,'请选择有效词条 ID');
  const {entries}=readDraft(file),matches=entries.filter(entry=>entry?.id===entryId);if(matches.length!==1)fail(400,'词条 ID 不存在或重复');
  const entry=matches[0];if(entryHash(entry)!==contentHash)fail(409,'词条已修改，当前审核无效');
  if(typeof reviewer!=='string'||!reviewer.trim()||reviewer.length>100||typeof notes!=='string'||notes.length>5000)fail(400,'请填写审校人，备注最多5000字');
  if(!['approve','return'].includes(decision))fail(400,'审核结论无效');
  if(decision==='approve'){
   if(humanConfirmed!==true)fail(400,'请先确认已完成内容核对');
   const checked=batchValidation(entries,existing()).validation(entry);if(checked.errors.length)fail(422,'词条校验未通过：'+checked.errors.join('；'));
  }
  const record={entryId,contentHash,reviewer:reviewer.trim(),reviewedAt:now(),notes,kind:'human',label:'内容审核',result:decision==='approve'?'通过':'需修正',decision:decision==='approve'?'approved':'returned'};
  atomicJSON(reviewPath(entryId,contentHash),record);return record;
 }
 function select({files,ids}={}){
  if(!Array.isArray(files)||!files.length||new Set(files).size!==files.length)fail(400,'请选择不重复的草稿文件');
  if(ids!==undefined&&(!Array.isArray(ids)||!ids.length||ids.some(id=>!text(id))||new Set(ids).size!==ids.length))fail(400,'词条 ID 列表无效');
  const inputs=files.map(file=>readDraft(file)),all=inputs.flatMap(input=>input.entries),wanted=ids?new Set(ids):null,selected=wanted?all.filter(entry=>wanted.has(entry?.id)):all;
  if(!selected.length||wanted&&[...wanted].some(id=>!selected.some(entry=>entry?.id===id)))fail(400,'未找到指定词条');Object.defineProperty(selected,selectedSources,{value:inputs.map(({file,fileHash})=>({file,fileHash}))});return selected;
 }
 function verifySelected(selected){for(const source of selected[selectedSources]??[])if(!fs.existsSync(source.file)||hash(fs.readFileSync(source.file))!==source.fileHash)fail(409,'草稿在读取后已改变，请重新检查');}
 function contentReviewSnapshot(options={}){const selected=select(options),batch=batchValidation(selected,existing(),{complete:true});verifySelected(selected);return {checksSnapshot:batch.snapshot,checksSnapshotHash:batch.checksSnapshotHash,canApprove:checksPassed(batch.snapshot),label:'内容审核'};}
 function importContentReviews({authorizationFile,evidenceFile,...options}={}){
  const selected=select(options),batch=batchValidation(selected,existing(),{complete:true}),authorizationPath=safeFile(root,authorizationFile),evidencePath=safeFile(root,evidenceFile),authorization={file:authorizationFile,sha256:hash(fs.readFileSync(authorizationPath))},proof={file:evidenceFile,sha256:hash(fs.readFileSync(evidencePath))},verifier=createPublicationReviewVerifier({root});
  const packet=verifier.packet({authorization,evidence:proof});if(packet.evidence.checksSnapshotHash!==batch.checksSnapshotHash||!sameScope(packet.authorization.entries,batch.snapshot.scope))fail(409,'内容审核检查快照或授权范围已改变');
  const records=selected.map(entry=>{const row=packet.rows.get(entry.id);return {entryId:entry.id,contentHash:entryHash(entry),reviewer:row.reviewer,reviewedAt:row.reviewedAt,notes:row.notes,kind:'content-review',humanReviewed:false,label:'内容审核',decision:row.decision,result:row.decision==='approved'?'通过':'需修正',authorization,evidence:proof,checksSnapshotHash:batch.checksSnapshotHash,evidenceEntryHash:jsonHash(row)};});
  for(const [index,record]of records.entries())if(record.decision==='approved'&&!verifier.valid(selected[index],record,{checksSnapshotHash:batch.checksSnapshotHash}))fail(409,'内容审核证据无效：'+record.entryId);
  verifier.verifySources();verifySelected(selected);for(const record of records)atomicJSON(reviewPath(record.entryId,record.contentHash),record);return {count:records.length,approved:records.filter(record=>record.decision==='approved').length,needsCorrection:records.filter(record=>record.decision==='needs-correction').length,checksSnapshotHash:batch.checksSnapshotHash,records};
 }
 function publish({files,ids}={}){
  const lock=path.join(reviews,'.publish.lock');let descriptor;
  try{descriptor=fs.openSync(lock,'wx');}catch(error){if(error.code==='EEXIST')fail(409,'另一个发布操作正在运行');throw error;}
  try{
   const selected=select({files,ids}),base=existing(),seen=new Set(),records=selected.map(entry=>readJSON(reviewPath(entry?.id||'',entryHash(entry)),null)),complete=records.some(record=>record?.kind==='content-review'),batch=batchValidation(selected,base,{complete}),verifier=createPublicationReviewVerifier({root});
   for(const [index,entry]of selected.entries()){
    if(seen.has(entry.id))fail(409,'批次中词条 ID 重复：'+entry.id);seen.add(entry.id);
    if(!publicationReviewValid(entry,records[index],{verifier,checksSnapshotHash:batch.checksSnapshotHash}))fail(409,'缺少当前内容的有效审核：'+entry.id);
   }
   if(batch.globalErrors.length)fail(422,'整体词库校验未通过：'+batch.globalErrors.join('；'));
   const entries=selected.map(entry=>({...entry,status:'published'}));
   const name='reviewed-'+hash(canonical(entries)).slice(0,20)+'.json',destination=safeFile(published,name,{existing:false});if(fs.existsSync(destination))fail(409,'发布批次已存在');
   // One complete batch is committed with one rename; an invalid batch writes
   // no published file and existing IDs/contexts are never changed.
   verifier.verifySources();verifySelected(selected);atomicJSON(destination,entries);return {file:'content/words/'+name,entryIds:entries.map(entry=>entry.id),count:entries.length};
  }finally{fs.closeSync(descriptor);fs.unlinkSync(lock);}
 }
 return {list,inspect,save,review,contentReviewSnapshot,importContentReviews,publish};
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
 if(['publish','snapshot','import-review'].includes(command)){
  const files=[],options={};
  while(args.length){const value=args.shift(),key={'--ids':'ids',...command==='snapshot'&&{'--output':'output'},...command==='import-review'&&{'--authorization':'authorizationFile','--evidence':'evidenceFile'}}[value];if(key){if(options[key]||!args[0])fail(400,value+' 参数无效');options[key]=key==='ids'?args.shift().split(','):args.shift();}else if(value.startsWith('--'))fail(400,'未知参数');else files.push(value);}
  const store=createReviewStore();let result;
  if(command==='publish')result=store.publish({files,...options});
  else if(command==='import-review'){if(!options.authorizationFile||!options.evidenceFile)fail(400,'请显式提供 --authorization 和 --evidence');result=store.importContentReviews({files,...options});}
  else {const {output,...selection}=options;result=store.contentReviewSnapshot({files,...selection});if(output){const file=safeFile(PROJECT,output,{existing:false});if(fs.existsSync(file))fail(409,'检查快照文件已存在');atomicJSON(file,result);result={file:output,checksSnapshotHash:result.checksSnapshotHash,canApprove:result.canApprove};}}
  console.log(JSON.stringify(command==='import-review'?{count:result.count,approved:result.approved,needsCorrection:result.needsCorrection,checksSnapshotHash:result.checksSnapshotHash}:result));return result;
 }
 if(command!=='serve')fail(400,'用法：content-workbench.mjs serve、snapshot、import-review 或 publish');
 let port=4317;if(args.length){if(args.length!==2||args[0]!=='--port'||!/^\d+$/.test(args[1]))fail(400,'端口参数无效');port=Number(args[1]);}if(port<1||port>65535)fail(400,'端口参数无效');
 const {server}=createWorkbench();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});console.log('内容审校工作台：http://127.0.0.1:'+port);return server;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(error=>{console.error(error.message);process.exitCode=1;});
