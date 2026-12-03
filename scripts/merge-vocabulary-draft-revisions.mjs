// Explicit draft editing only. Dry-run by default; never publishes or reviews.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries} from '../shared/core.mjs';
import {entryHash} from './content-workbench.mjs';

const PROJECT=fileURLToPath(new URL('../',import.meta.url));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const json=value=>JSON.stringify(value,null,2)+'\n';
const inside=(base,target)=>target.startsWith(base+path.sep);
const hashPattern=/^[a-f0-9]{64}$/;
const identity=['id','word','version','kind','caseSensitive','variants'];
const keys={entry:['id','word','status','version','kind','caseSensitive','variants','phonetic','forms','retired','senses'],sense:['id','pos','meaning','contexts','distractors','collocations','phonetic'],context:['cloze','translation','level']};
function requireDraft(entry,label){
 const errors=validateEntries([entry]);if(entry?.status!=='draft')errors.push('只允许draft');
 const only=(value,allowed)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>allowed.includes(key));
 if(!only(entry,keys.entry)||entry.senses?.some(sense=>!only(sense,keys.sense)||sense.contexts?.some(context=>!only(context,keys.context))))errors.push('不允许审校、发布或其他词条外元数据');
 if(errors.length)throw new Error(label+'：'+errors.join('；'));
}
function sameIdentity(a,b){for(const field of identity)if(JSON.stringify(a[field])!==JSON.stringify(b[field]))throw new Error(a.id+' 身份字段不能改变：'+field);}
function projectFile(root,name,{base,existing=true}={}){
 if(typeof name!=='string'||!name||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||path.isAbsolute(name)||!name.endsWith('.json'))throw new Error('文件必须为项目相对JSON路径');
 const file=path.resolve(root,name);if(!inside(root,file)||base&&!inside(path.join(root,base),file))throw new Error('输出路径越界：'+name);
 let current=root;for(const part of name.split('/')){current=path.join(current,part);if(fs.existsSync(current)&&fs.lstatSync(current).isSymbolicLink())throw new Error('不允许链接路径：'+name);}
 if(existing&&!fs.existsSync(file))throw new Error('缺少文件：'+name);if(fs.existsSync(file)&&!fs.statSync(file).isFile())throw new Error('不是普通文件：'+name);return file;
}
function inventory(root,relative){
 const dir=path.join(root,relative);if(!fs.existsSync(dir))return [];
 if(fs.lstatSync(dir).isSymbolicLink())throw new Error('不允许链接目录');
 const found=[];for(const item of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
  if(item.isSymbolicLink())throw new Error('不允许链接内容文件');const name=relative+'/'+item.name;
  if(item.isDirectory())found.push(...inventory(root,name));else if(item.isFile()&&item.name.endsWith('.json'))found.push(name);
 }return found;
}
function pointed(value,pointer){
 if(typeof pointer!=='string'||!pointer.startsWith('/'))throw new Error('sourceEvidence需要JSON pointer');
 for(const segment of pointer.slice(1).split('/')){if(/~(?:[^01]|$)/.test(segment))throw new Error('JSON pointer转义无效');const key=segment.replace(/~1/g,'/').replace(/~0/g,'~');if(!value||typeof value!=='object'||!Object.hasOwn(value,key))throw new Error('sourceEvidence pointer不存在');value=value[key];}return value;
}
function buildPlan({root=PROJECT,manifest,manifestFile}={}){
 root=fs.realpathSync(root);const snapshots=new Map(),reads=new Map();
 const read=name=>{if(reads.has(name))return reads.get(name);const file=projectFile(root,name),bytes=fs.readFileSync(file);if(bytes.length>32*1024*1024)throw new Error('JSON超过32MiB限制');const value=JSON.parse(bytes.toString('utf8'));snapshots.set(name,{file,bytes,sha256:sha(bytes)});reads.set(name,value);return value;};
 if(manifestFile){if(manifest)throw new Error('manifest和manifestFile不能同时指定');manifest=read(manifestFile);}
 if(!manifest||!Array.isArray(manifest.changes)||!manifest.changes.length)throw new Error('需要非空changes显式清单');
 const manifestSHA=manifestFile?snapshots.get(manifestFile).sha256:sha(JSON.stringify(manifest));
 const draftFiles=inventory(root,'content/drafts'),wordFiles=inventory(root,'content/words'),owners=new Map(),protectedIds=new Set();
 for(const name of draftFiles){const entries=read(name);if(!Array.isArray(entries))throw new Error('草稿文件必须为数组：'+name);for(const entry of entries){if(!owners.has(entry?.id))owners.set(entry?.id,[]);owners.get(entry?.id).push({name,entry});}}
 for(const name of wordFiles){const entries=read(name);if(!Array.isArray(entries))throw new Error('词库文件必须为数组');for(const entry of entries)for(const id of [entry.id,...(entry.senses||[]).map(sense=>sense.id)])protectedIds.add(id);}
 const publishedFile='content/published-ids.json';if(fs.existsSync(path.join(root,publishedFile))){const ids=read(publishedFile);if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw new Error('published IDs格式无效');for(const id of ids)protectedIds.add(id);}
 const ids=new Set(),writes=new Map(),changes=[];
 for(const change of manifest.changes){
  const {id,targetFile,proposalFile,originalEntryHash,newEntryHash,expectedAbsent=false}=change;
  if(typeof id!=='string'||!id||ids.has(id))throw new Error('清单ID缺失或重复');ids.add(id);
  if(!hashPattern.test(newEntryHash||'')||(expectedAbsent?expectedAbsent!==true||originalEntryHash!==null:!hashPattern.test(originalEntryHash||'')))throw new Error(id+' 原/新hash或expectedAbsent格式无效');
  const target=projectFile(root,targetFile,{base:'content/drafts',existing:!expectedAbsent});
  if(targetFile===proposalFile)throw new Error('proposal与target必须分离');
  const proposals=read(proposalFile);if(!Array.isArray(proposals)||validateEntries(proposals).length)throw new Error('proposal必须为合法词条数组');for(const entry of proposals)requireDraft(entry,'proposal');
  const matches=proposals.filter(entry=>entry.id===id);if(matches.length!==1)throw new Error(id+' proposal需恰好一条');const next=matches[0];if(entryHash(next)!==newEntryHash)throw new Error(id+' proposal新hash不匹配');
  if([id,...next.senses.map(sense=>sense.id)].some(value=>protectedIds.has(value)))throw new Error(id+' 已发布或历史published ID受保护');
  const owner=owners.get(id)||[];if(owner.length>1||owner.some(row=>row.name!==targetFile))throw new Error(id+' 已在另一草稿中，拒绝覆盖');
  const current=owner[0]?.entry;let source=null;
  if(expectedAbsent){
   const evidence=change.sourceEvidence;if(!evidence||Object.keys(evidence).some(key=>!['file','sha256','entryPointer','entryHash'].includes(key))||evidence.file===proposalFile||evidence.file===targetFile||!hashPattern.test(evidence.sha256||'')||!hashPattern.test(evidence.entryHash||''))throw new Error(id+' 插入需要独立source合法hash证据');
   const value=read(evidence.file);if(snapshots.get(evidence.file).sha256!==evidence.sha256)throw new Error(id+' source文件SHA不匹配');source=pointed(value,evidence.entryPointer);requireDraft(source,'source');if(source.id!==id||entryHash(source)!==evidence.entryHash)throw new Error(id+' source词条hash不匹配');sameIdentity(source,next);
  }else if(!current)throw new Error(id+' canonical草稿缺失；插入必须显式expectedAbsent');
  if(current){if(current.status!=='draft')throw new Error(id+' canonical必须仍为draft');sameIdentity(current,next);if(entryHash(current)!==newEntryHash&&(expectedAbsent||entryHash(current)!==originalEntryHash))throw new Error(id+' canonical旧hash冲突');}
  const alreadyApplied=!!current&&entryHash(current)===newEntryHash;
  if(!writes.has(targetFile))writes.set(targetFile,{file:target,entries:fs.existsSync(target)?structuredClone(read(targetFile)):[],before:fs.existsSync(target)?snapshots.get(targetFile).bytes:null});
  const write=writes.get(targetFile);if(!alreadyApplied){const index=write.entries.findIndex(entry=>entry.id===id);if(index<0)write.entries.push(structuredClone(next));else write.entries[index]=structuredClone(next);}
  changes.push({id,targetFile,proposalFile,proposalSHA:snapshots.get(proposalFile).sha256,originalEntryHash,newEntryHash,expectedAbsent,sourceEvidence:source?structuredClone(change.sourceEvidence):null,alreadyApplied,status:'draft',humanReviewed:false,publicationApproved:false});
 }
 for(const [name,write] of writes){const errors=validateEntries(write.entries);if(errors.length)throw new Error(name+' 合并结构无效：'+errors.join('；'));write.after=Buffer.from(json(write.entries));write.changed=write.before===null||!write.before.equals(write.after);if(changes.filter(change=>change.targetFile===name).every(change=>change.alreadyApplied))write.changed=false;}
 const report={schema:1,kind:'draft-revision-merge',dryRun:true,humanReviewed:false,publicationApproved:false,manifestSHA,changes,files:[...writes].map(([file,write])=>({file,originalFileSHA:write.before?sha(write.before):null,newFileSHA:write.changed?sha(write.after):write.before?sha(write.before):null,changed:write.changed})),counts:{requested:changes.length,changed:changes.filter(change=>!change.alreadyApplied).length,alreadyApplied:changes.filter(change=>change.alreadyApplied).length,filesChanged:[...writes.values()].filter(write=>write.changed).length}};
 return {root,report,writes,snapshots,draftFiles,wordFiles};
}
export function planDraftRevisions(options){return buildPlan(options).report;}
function temporary(file,bytes){const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(temp,bytes,{flag:'wx'});return temp;}
export function mergeDraftRevisions({apply=false,auditFile,...options}={}){
 if(!apply)return planDraftRevisions(options);
 const root=fs.realpathSync(options.root??PROJECT),lockDir=path.join(root,'.local');if(fs.existsSync(lockDir)&&fs.lstatSync(lockDir).isSymbolicLink())throw new Error('不允许链接锁目录');fs.mkdirSync(lockDir,{recursive:true});
 const lock=path.join(lockDir,'draft-revision-merge.lock');let handle,plan;const temps=[],committed=[];
 try{
  handle=fs.openSync(lock,'wx');fs.writeFileSync(handle,JSON.stringify({pid:process.pid,kind:'draft-revision-merge'}));plan=buildPlan({...options,root});
  auditFile??='content/quality/draft-revision-merge-'+plan.report.manifestSHA.slice(0,16)+'.json';const audit=projectFile(root,auditFile,{base:'content/quality',existing:false});
  if(plan.snapshots.has(auditFile)||[...plan.writes.values()].some(write=>write.file===audit))throw new Error('审计不能覆盖输入证据');
  if(fs.existsSync(audit)){const prior=JSON.parse(fs.readFileSync(audit,'utf8'));if(plan.report.counts.changed||prior.manifestSHA!==plan.report.manifestSHA||prior.kind!=='draft-revision-merge'||prior.humanReviewed!==false||prior.publicationApproved!==false)throw new Error('审计已存在且不能覆盖');return {...plan.report,dryRun:false,applied:true,auditFile};}
  const result={...plan.report,dryRun:false,applied:true,auditFile};
  for(const write of plan.writes.values())if(write.changed){write.temp=temporary(write.file,write.after);temps.push(write.temp);}
  const auditTemp=temporary(audit,Buffer.from(json(result)));temps.push(auditTemp);
  // Verify the complete read set and ID inventory before the first rename.
  for(const snapshot of plan.snapshots.values())if(!fs.existsSync(snapshot.file)||sha(fs.readFileSync(snapshot.file))!==snapshot.sha256)throw new Error('输入在计划后发生变化，拒绝部分写入');
  if(JSON.stringify(inventory(root,'content/drafts'))!==JSON.stringify(plan.draftFiles)||JSON.stringify(inventory(root,'content/words'))!==JSON.stringify(plan.wordFiles))throw new Error('内容文件清单已变化');
  for(const write of plan.writes.values())if(write.changed){if(write.before===null?fs.existsSync(write.file):!fs.existsSync(write.file)||sha(fs.readFileSync(write.file))!==sha(write.before))throw new Error('目标在提交前发生变化');fs.renameSync(write.temp,write.file);committed.push(write);}
  if(fs.existsSync(audit))throw new Error('审计文件在提交前意外出现');fs.renameSync(auditTemp,audit);return result;
 }catch(error){
  const rollback=[];for(const write of committed.reverse())try{if(sha(fs.readFileSync(write.file))!==sha(write.after))throw new Error('提交后文件另有改动');if(write.before===null)fs.unlinkSync(write.file);else{const temp=temporary(write.file,write.before);temps.push(temp);fs.renameSync(temp,write.file);}}catch(failure){rollback.push(write.file+': '+failure.message);}
  if(rollback.length)throw new Error(error.message+'；回滚需人工处理：'+rollback.join('；'));if(error.code==='EEXIST')throw new Error('合并锁或临时文件已存在；先人工核对，禁止自动删锁');throw error;
 }finally{for(const temp of temps)if(fs.existsSync(temp))fs.unlinkSync(temp);if(handle!==undefined){fs.closeSync(handle);fs.unlinkSync(lock);}}
}
export function main(argv=process.argv.slice(2)){
 const options={};for(let i=0;i<argv.length;i++){const flag=argv[i];if(flag==='--apply'){options.apply=true;continue;}const value=argv[++i];if(!value||!['--manifest','--audit','--root'].includes(flag))throw new Error('使用 --manifest <项目相对JSON> [--apply] [--audit content/quality/新审计.json]');options[{'--manifest':'manifestFile','--audit':'auditFile','--root':'root'}[flag]]=value;}return mergeDraftRevisions(options);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){try{console.log(JSON.stringify(main(),null,2));}catch(error){console.error(error.message);process.exitCode=1;}}
