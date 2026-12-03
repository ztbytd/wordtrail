// Multi-book source membership and append-only course planning. Preview is the
// default; content publication remains a separate, explicitly reviewed step.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {normalize,validateEntries,entriesToWords,validateCatalog,lessonsFor,optionReference} from '../shared/core.mjs';
import {entryHash,publicationReviewValid,createPublicationReviewVerifier} from './content-workbench.mjs';
import {scopeHash} from './compile-vocabulary.mjs';
import {normalizeHeadword} from './import-dictionary.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
const list=value=>Array.isArray(value)?value:[];
const clone=value=>structuredClone(value);
function sourceSpellingMatches(entry,word,form,ref){
 if(entry.caseSensitive?word===form:normalizeHeadword(word)===normalizeHeadword(form))return true;
 const change=ref?.spellingAdjustment;
 return entry.caseSensitive===true&&word===entry.word&&change?.kind==='title-capitalization'&&change.from===form&&change.to===word&&/^[a-z]+$/.test(form)&&word===form[0].toUpperCase()+form.slice(1)&&typeof change.basis==='string'&&!!change.basis.trim()&&typeof change.dictionaryURL==='string'&&/^https:\/\//.test(change.dictionaryURL);
}
const SOURCE_BOOKS=Object.freeze({'cet4-2016':'cet4','cet6-full-2016':'cet6','hvet-english-2021':'gd-upgrade'});
export {SOURCE_BOOKS};
export const GUANGDONG_BOOK=Object.freeze({id:'gd-upgrade',access:'free',code:'广东专升本',name:'广东专升本英语',category:'专升本',description:'高职英语2021课标词汇',cover:'GD',color:'green'});

/** Preserve source order, defer a conflicting target, and always make progress. */
export function groupCourseWords(ids,words,{size=20}={}){
 if(!Number.isInteger(size)||size<1||size>20||new Set(ids).size!==ids.length)throw new Error('课程分组输入无效');
 const targetText=id=>normalize(words[id]?.word),choices=id=>new Set(list(words[id]?.distractors).map(d=>normalize(optionReference({words},d).word)));
 const forbidden=new Map(ids.map(id=>[id,choices(id)])),pending=[...ids],groups=[],deferred=[];
 for(const id of ids)if(!words[id])throw new Error('课程缺少实际词义 '+id);
 while(pending.length){
  const selected=[],remaining=[];
  for(const id of pending){
   if(selected.length<size&&!selected.some(other=>forbidden.get(id).has(targetText(other))||forbidden.get(other).has(targetText(id))))selected.push(id);
   else{remaining.push(id);if(selected.length<size)deferred.push({id,after:selected.at(-1),reason:'same-unit-distractor'});}
  }
  if(!selected.length)throw new Error('课程分组未取得进展');groups.push(selected);pending.splice(0,pending.length,...remaining);
 }
 return {groups,deferred};
}

/** Lexical membership only: no source sense ordinal or exam-year claim. */
export function buildSourceMemberships({entries=[],scopes=[],provenanceItems=[],rowMappings=[]}={}){
 const rows=new Map(),issues=[],sourceRows=[],exact=new Map(),names=new Map();
 for(const entry of entries)for(const name of new Set([entry.word,...list(entry.variants)])){
  if(!exact.has(name))exact.set(name,[]);exact.get(name).push(entry);
  if(!names.has(normalizeHeadword(name)))names.set(normalizeHeadword(name),[]);names.get(normalizeHeadword(name)).push(entry);
 }
 const scopesById=new Map(scopes.map(scope=>[scope.id,scope]));
 const add=(entry,bookId,ref,role)=>{if(!rows.has(entry.id))rows.set(entry.id,{entryId:entry.id,entryHash:entryHash(entry),senseIds:entry.senses.filter(s=>!s.retired&&!entry.retired).map(s=>s.id),bookIds:[],sourceRefs:[],sourceRoles:[]});const row=rows.get(entry.id);if(!row.bookIds.includes(bookId))row.bookIds.push(bookId);if(!row.sourceRoles.includes(role))row.sourceRoles.push(role);if(!row.sourceRefs.some(r=>hash(r)===hash(ref)))row.sourceRefs.push(ref);};
 for(const scope of scopes){
  const bookId=SOURCE_BOOKS[scope.id];if(!bookId)continue;
  for(const source of list(scope.entries)){
   const explicit=rowMappings.find(row=>row.scopeId===scope.id&&row.sourceRowId===source.id),forms=[source.headword,...list(source.variants)],matched=new Set();
   if(explicit){for(const id of list(explicit.entryIds)){const entry=entries.find(e=>e.id===id);if(entry)matched.add(entry);else issues.push({code:'missing-explicit-entry',scopeId:scope.id,sourceRowId:source.id,entryId:id});}}
   else for(const form of forms){const candidates=[...new Set(exact.get(form)||names.get(normalizeHeadword(form))||[])];if(candidates.length===1)matched.add(candidates[0]);else if(candidates.length>1)issues.push({code:'ambiguous-source-word',scopeId:scope.id,sourceRowId:source.id,word:form,candidates:candidates.map(e=>e.id)});}
   sourceRows.push({scopeId:scope.id,sourceRowId:source.id,word:source.headword,entryIds:[...matched].map(e=>e.id),homograph:source.homograph??null,sourceSenseCoverage:'not-certified'});
   if(!matched.size)issues.push({code:'unmatched-source-row',scopeId:scope.id,sourceRowId:source.id,word:source.headword});
   for(const entry of matched)add(entry,bookId,{scopeId:scope.id,sourceId:scope.sourceId,entryId:source.id,role:'primary',headword:source.headword,...explicit?.spellingAdjustments?.[entry.id]&&{spellingAdjustment:clone(explicit.spellingAdjustments[entry.id])}},'primary');
  }
 }
 for(const item of provenanceItems){
  const entry=entries.find(entry=>entry.id===(item.id??item.word));if(!entry||entry.word!==item.word)continue;
  for(const ref of list(item.sourceRefs).filter(ref=>ref.role==='family'||ref.sourceRole==='family')){
   // The increment scope repeats rows already in CET6 full. Only the three
   // explicitly admitted course scopes contribute membership here.
   if(!Object.hasOwn(SOURCE_BOOKS,ref.scopeId))continue;
   const scope=scopesById.get(ref.scopeId),bookId=SOURCE_BOOKS[ref.scopeId],parent=scope?.entries.find(row=>row.id===ref.parentEntryId);
   if(!scope||!bookId||ref.sourceId!==scope.sourceId||!parent||!Number.isInteger(ref.relatedIndex)||!parent.related?.[ref.relatedIndex]){issues.push({code:'family-source-binding',entryId:entry.id,sourceRef:ref});continue;}
   const related=parent.related[ref.relatedIndex],spellings=[related.headword,...list(related.variants)].map(normalizeHeadword);
   if(![entry.word,...list(entry.variants)].some(word=>spellings.includes(normalizeHeadword(word)))){issues.push({code:'family-spelling-binding',entryId:entry.id,parentEntryId:parent.id});continue;}
   add(entry,bookId,clone(ref),'family');
  }
 }
 return {schema:1,kind:'source-enumerated-course-memberships',memberships:[...rows.values()],sourceRows,issues,sourceSenseCoverage:'not-certified',humanReviewed:false,publicationApproved:false};
}

export function planVocabularyRelease({booksDocument,entries=[],memberships=[],scopes=[],sources=[],audits=[],reviews=[],baselinePublishedEntries=[],reviewVerifier,bookMetadata={},notice}={}){
 const issues=[],add=(code,message,extra={})=>issues.push({code,message,...extra});
 if(!Array.isArray(booksDocument?.books))return {canApply:false,issues:[{code:'books-invalid',message:'课程结构缺失'}]};
 if(new Set(booksDocument.books.map(book=>book.id)).size!==booksDocument.books.length)add('book-id-collision','旧词书ID重复');
 for(const book of booksDocument.books)if(new Set(book.units.map(unit=>unit.id)).size!==book.units.length)add('unit-id-collision','旧单元ID重复',{bookId:book.id});
 for(const message of validateEntries(entries))add('content-invalid',message);
 const unpublished=entries.filter(entry=>entry.status!=='published');
 if(unpublished.length)add('nonpublished-catalog-entries','发布计划词库只接受真实已发布节点；未编排草稿也不能补齐候选依赖',{entryIds:unpublished.map(entry=>entry.id)});
 const byId=new Map(entries.map(entry=>[entry.id,entry])),words=entriesToWords(entries,{statuses:['published','draft','reviewed']}),baseline=new Map(baselinePublishedEntries.filter(entry=>entry.status==='published').map(entry=>[entry.id,entryHash(entry)]));
 const scopeMap=new Map(scopes.map(scope=>[scope.id,scope])),sourceMap=new Map(sources.map(source=>[source.id,source]));
 const verifiedScopes=[];
 for(const scope of scopes){
  if(!SOURCE_BOOKS[scope.id]||/pending|unconfirmed/.test(String(scope.status))||Number(scope.examYear)===2027){add('scope-not-admitted','只能编排已核来源的四级、六级全量或2021课标基准',{scopeId:scope.id});continue;}
  const source=sourceMap.get(scope.sourceId),audit=audits.find(audit=>audit.document?.sourceId===scope.sourceId&&audit.sha256===source?.independentAudit?.sha256),doc=audit?.document;
  if(!source||/pending|unconfirmed/.test(String(source.status))||!doc||doc.type!=='extraction-audit'||doc.sourceSha256!==source.sha256||doc.scopeHashes?.[scope.id]!==scopeHash(scope)||doc.headwordRows!==source.counts?.headwordRows||doc.allPagesAgree!==true||!list(doc.pages).length||doc.pages.some(page=>page.agree!==true)){add('scope-audit-binding','缺少当前来源和范围哈希的独立审计',{scopeId:scope.id});continue;}
  verifiedScopes.push(scope.id);
 }
 const desired=new Map(),membershipSeen=new Set(),reviewed=new Set(),legacy=new Set(),reviewsById=new Map();
 for(const record of reviews){if(!reviewsById.has(record.entryId))reviewsById.set(record.entryId,[]);reviewsById.get(record.entryId).push(record);}
 for(const row of memberships){
  if(membershipSeen.has(row.entryId)){add('membership-duplicate','词条重复编排',{entryId:row.entryId});continue;}membershipSeen.add(row.entryId);
  const entry=byId.get(row.entryId);if(!entry||row.entryHash!==entryHash(entry)){add('membership-content-hash','编排内容不存在或哈希已变化',{entryId:row.entryId});continue;}
  if(entry.status!=='published')add('not-published','内容须先完成审核并发布',{entryId:entry.id,status:entry.status});
  else if(baseline.get(entry.id)===entryHash(entry))legacy.add(entry.id);
  else if((reviewsById.get(entry.id)||[]).some(record=>publicationReviewValid(entry,record,{verifier:reviewVerifier})))reviewed.add(entry.id);
  else add('publication-review-missing','缺少当前内容的发布审核记录',{entryId:entry.id});
  if(!list(row.senseIds).length||new Set(row.senseIds).size!==row.senseIds.length)add('sense-selection','义项列表缺失或重复',{entryId:entry.id});
  if(!list(row.bookIds).length||new Set(row.bookIds).size!==row.bookIds.length)add('book-selection','词书列表缺失或重复',{entryId:entry.id});
  for(const id of list(row.senseIds))if(!entry.senses.some(s=>s.id===id&&!s.retired)||entry.retired)add('sense-owner','义项不属于可用实际词条',{entryId:entry.id,senseId:id});
  for(const bookId of list(row.bookIds)){
   const refs=list(row.sourceRefs).filter(ref=>SOURCE_BOOKS[ref.scopeId]===bookId),valid=refs.filter(ref=>{
    const scope=scopeMap.get(ref.scopeId),source=scope?.entries.find(source=>source.id===(ref.parentEntryId??ref.entryId));
    if(!verifiedScopes.includes(ref.scopeId)||scope?.sourceId!==ref.sourceId||!source)return false;
    const selected=ref.role==='family'||ref.sourceRole==='family'?source.related?.[ref.relatedIndex]:source;
    return selected&&[entry.word,...list(entry.variants)].some(word=>[selected.headword,...list(selected.variants)].some(form=>sourceSpellingMatches(entry,word,form,ref)));
   });
   if(!Object.values(SOURCE_BOOKS).includes(bookId)||!valid.length){add('book-source-binding','词书成员缺少已核范围内的来源行',{entryId:entry.id,bookId});continue;}
   if(!desired.has(bookId))desired.set(bookId,[]);for(const id of row.senseIds)if(!desired.get(bookId).includes(id))desired.get(bookId).push(id);
  }
 }
 const proposed=clone(booksDocument);if(notice!==undefined)proposed.notice=notice;
 const changes=[],oldLessons=booksDocument.books.flatMap(book=>lessonsFor(book));
 for(const [bookId,ids]of desired){
  let book=proposed.books.find(book=>book.id===bookId);if(!book){if(bookId!=='gd-upgrade'){add('unknown-book','只能新建2021课标基准词书',{bookId});continue;}book={...GUANGDONG_BOOK,units:[]};proposed.books.push(book);}
  const metadata=bookMetadata[bookId]||{};if(Object.keys(metadata).some(key=>!['name','description','code','category','cover','color','access'].includes(key))){add('metadata-key','词书元数据不能修改ID或单元',{bookId});continue;}Object.assign(book,metadata);
  if(bookId==='gd-upgrade'&&/2027/.test(String(book.name)+' '+String(book.code))){add('gd-2027-unconfirmed','不得将2021基准词书命名为已确认2027考纲',{bookId});continue;}
  const held=new Set(book.units.flatMap(unit=>unit.words)),added=ids.filter(id=>!held.has(id));
  let groups=[];try{groups=groupCourseWords(added,words).groups;}catch(error){add('grouping',error.message,{bookId});}
  const existingIds=new Set(book.units.map(unit=>unit.id)),appended=[];let serial=1;
  if(added.length&&book.units.length&&book.units.at(-1).words.length<20)book.sealedPartialUnits=[...new Set([...list(book.sealedPartialUnits),book.units.at(-1).id])];
  for(const group of groups){while(existingIds.has('source-'+String(serial).padStart(4,'0')))serial++;const unit={id:'source-'+String(serial).padStart(4,'0'),name:'词汇进阶 '+serial,words:group};serial++;book.units.push(unit);appended.push(unit);if(group.length<20)book.sealedPartialUnits=[...new Set([...list(book.sealedPartialUnits),unit.id])];}
  changes.push({bookId,existingSenses:held.size,addedSenses:added.length,appendedUnits:appended.length,appended});
 }
 for(const message of validateCatalog({books:proposed.books,words}))add('catalog-invalid',message);
 for(const book of booksDocument.books){const next=proposed.books.find(b=>b.id===book.id);for(const [index,unit]of book.units.entries())if(hash(next?.units[index])!==hash(unit))add('old-unit-changed','旧单元不可改动',{bookId:book.id,unitId:unit.id});}
 const newLessons=proposed.books.flatMap(book=>lessonsFor(book)),byLesson=new Map(newLessons.map(lesson=>[lesson.id,lesson]));for(const lesson of oldLessons)if(hash(byLesson.get(lesson.id))!==hash(lesson))add('old-lesson-changed','旧课程ID或内容变化',{lessonId:lesson.id});
 return {schema:1,kind:'append-only-source-course-release-plan',canApply:issues.length===0,booksHash:hash(booksDocument),proposedBooks:proposed,issues,counts:{membershipEntries:memberships.length,legacyPublishedBoundary:legacy.size,newPublicationReviewed:reviewed.size,oldLessons:oldLessons.length,preservedOldLessons:oldLessons.filter(lesson=>hash(byLesson.get(lesson.id))===hash(lesson)).length,addedSenses:changes.reduce((n,c)=>n+c.addedSenses,0)},changes,verifiedScopes,sourceSenseCoverage:'not-certified',gd2027ScopeConfirmed:false,published:false};
}

function local(root,name){const file=path.resolve(root,name);if(path.isAbsolute(name)||name.includes('\\')||name.split('/').some(p=>!p||p==='..'||p==='.')||!file.startsWith(root+path.sep))throw new Error('需要项目内相对路径');return file;}
export function compileRelease({root=ROOT,membershipFile,baselineFile,previewDir,apply=false}={}){
 root=fs.realpathSync(root);if(!membershipFile)throw new Error('必须显式给出membership文件');
 const snapshots=new Map(),read=name=>{const file=local(root,name),raw=fs.readFileSync(file);snapshots.set(name,sha(raw));return JSON.parse(raw);};
 const arrays=dir=>fs.existsSync(path.join(root,dir))?fs.readdirSync(path.join(root,dir)).filter(name=>name.endsWith('.json')).sort().flatMap(name=>{const value=read(dir+'/'+name);return Array.isArray(value)?value:[value];}):[];
 const doc=read(membershipFile),booksDocument=read('content/books.json'),entries=arrays('content/words'),scopes=Object.keys(SOURCE_BOOKS).map(id=>read('content/scopes/'+id+'.json')),sources=[...new Set(scopes.map(s=>s.sourceId))].map(id=>read('content/sources/'+id+'.json')),audits=sources.map(source=>{const file=source.independentAudit?.path;if(!file)throw new Error('来源缺少独立审计');return {document:read(file),sha256:snapshots.get(file)};});
 const verifier=createPublicationReviewVerifier({root}),reviews=arrays('content/reviews'),baselinePublishedEntries=baselineFile?read(baselineFile):[];
 const plan=planVocabularyRelease({booksDocument,entries,memberships:doc.memberships??doc.items,scopes,sources,audits,reviews,baselinePublishedEntries,reviewVerifier:verifier,bookMetadata:doc.bookMetadata,notice:doc.notice});
 verifier.verifySources();for(const [name,h]of snapshots)if(sha(fs.readFileSync(local(root,name)))!==h)throw new Error('编排输入已变化 '+name);
 plan.sourceEvidence=[...snapshots].map(([file,sha256])=>({file,sha256}));
 if(previewDir){if(!previewDir.startsWith('.local/'))throw new Error('预览仅写入新.local目录');const dir=local(root,previewDir);if(fs.existsSync(dir))throw new Error('预览目录已存在');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'plan.json'),JSON.stringify(plan,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(dir,'books.json'),JSON.stringify(plan.proposedBooks,null,2)+'\n',{flag:'wx'});}
 if(apply){if(!plan.canApply)throw Object.assign(new Error('课程编排门禁未通过'),{plan});const file=local(root,'content/books.json'),temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';try{fs.writeFileSync(temp,JSON.stringify(plan.proposedBooks,null,2)+'\n',{flag:'wx'});fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
 return plan;
}
export function prepareCourseMemberships({root=ROOT,previewDir,provenanceFiles=[]}={}){
 root=fs.realpathSync(root);if(!previewDir?.startsWith('.local/'))throw new Error('准备输出必须为新.local目录');const dir=local(root,previewDir);if(fs.existsSync(dir))throw new Error('准备输出已存在');
 const snapshots=new Map(),read=file=>{const raw=fs.readFileSync(local(root,file));snapshots.set(file,sha(raw));return JSON.parse(raw);},entries=[],owners=new Map();let preservedDraftCopies=0;
 for(const directory of ['content/words','content/drafts'])for(const name of fs.readdirSync(path.join(root,directory)).filter(name=>name.endsWith('.json')).sort()){
  const rows=read(directory+'/'+name);if(!Array.isArray(rows))throw new Error('词条文件必须为数组');
  for(const entry of rows){const owner=owners.get(entry.id);if(owner){if(directory==='content/drafts'&&owner.status==='published'&&entry.status==='draft'&&entryHash(owner)===entryHash(entry)){preservedDraftCopies++;continue;}throw new Error('词条ID有不同内容或重复拥有者：'+entry.id);}owners.set(entry.id,entry);entries.push(entry);}
 }
 const errors=validateEntries(entries);if(errors.length)throw new Error(errors.join('\n'));
 const scopes=Object.keys(SOURCE_BOOKS).map(id=>read('content/scopes/'+id+'.json')),provenanceItems=provenanceFiles.flatMap(file=>{const doc=read(file);return Array.isArray(doc)?doc:list(doc.items);});
 const document=buildSourceMemberships({entries,scopes,provenanceItems});document.sourceEvidence=[...snapshots].map(([file,sha256])=>({file,sha256}));document.notice='';
 document.counts={entries:entries.length,preservedDraftCopies,membershipEntries:document.memberships.length,unmatchedSourceRows:document.issues.filter(issue=>issue.code==='unmatched-source-row').length,bookSenses:Object.fromEntries(Object.values(SOURCE_BOOKS).map(bookId=>[bookId,new Set(document.memberships.filter(row=>row.bookIds.includes(bookId)).flatMap(row=>row.senseIds)).size]))};
 for(const [file,h]of snapshots)if(sha(fs.readFileSync(local(root,file)))!==h)throw new Error('准备输入已变化 '+file);
 fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'memberships.json'),JSON.stringify(document,null,2)+'\n',{flag:'wx'});fs.writeFileSync(path.join(dir,'baseline-published.json'),JSON.stringify(entries.filter(entry=>entry.status==='published'),null,2)+'\n',{flag:'wx'});return document;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{const options={provenanceFiles:[]};let prepare=false;for(let i=2;i<process.argv.length;i++){const arg=process.argv[i];if(arg==='--apply')options.apply=true;else if(arg==='--prepare'){prepare=true;options.previewDir=process.argv[++i];}else if(arg==='--provenance')options.provenanceFiles.push(process.argv[++i]);else{const key={'--root':'root','--membership':'membershipFile','--baseline':'baselineFile','--preview':'previewDir'}[arg];if(!key||!process.argv[i+1])throw new Error('未知参数或缺值');options[key]=process.argv[++i];}}if(prepare&&options.apply)throw new Error('准备映射不能同时apply');const plan=prepare?prepareCourseMemberships(options):compileRelease(options);console.log(JSON.stringify({canApply:plan.canApply,counts:plan.counts,issues:plan.issues.length}));}catch(error){console.error(error.message);process.exitCode=1;}
