// Preview is the default. Only --apply writes content/books.json, after every
// source, mapping, published-content and human-review gate has passed.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validateEntries,entriesToWords,validateCatalog,optionReference} from '../shared/core.mjs';
import {meaningChoices} from '../shared/presentation.mjs';
import {checkContent} from './content-checks.mjs';
import {normalizeHeadword,stableEntryId} from './import-dictionary.mjs';
import {entryHash,publicationReviewValid,createPublicationReviewVerifier} from './content-workbench.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const digest=value=>createHash('sha256').update(value).digest('hex');
const canonical=value=>Array.isArray(value)?'['+value.map(canonical).join(',')+']':value&&typeof value==='object'?'{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}':JSON.stringify(value);
export const scopeHash=scope=>digest(canonical(scope&&typeof scope==='object'&&!Array.isArray(scope)?Object.fromEntries(Object.entries(scope).filter(([key])=>key!=='confirmation')):scope));
const person=value=>typeof value==='string'&&!!value.trim();
const date=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const sha=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const list=value=>Array.isArray(value)?value:[];

export function compileVocabulary({booksDocument,entries=[],scope,source,mapping=null,reviews=[],audit=null,auditSha256=null,reviewVerifier}={}){
 const issues=[],warnings=[],rows=[],add=(code,message,extra={})=>issues.push({code,message,...extra});
 if(!scope?.id||!Array.isArray(scope.entries)||!source?.id||!Array.isArray(booksDocument?.books))return {canApply:false,issues:[{code:'invalid-input',message:'缺少范围、来源或课程结构'}],warnings,rows};
 const binding=scopeHash(scope),bookId=mapping?.bookId||scope.bookId;
 if(!/^[A-Za-z0-9_-]+$/.test(bookId||''))add('book-id','词书 ID 无效');
 if(scope.sourceId!==source.id||!sha(source.sha256))add('source-binding','范围来源或 SHA-256 无效');
 if(mapping&&(mapping.schema!==1||mapping.scopeId!==scope.id||mapping.scopeHash!==binding||mapping.sourceSha256!==source.sha256))add('mapping-binding','映射必须绑定当前 scopeHash 与 sourceSha256');
 const confirmation=mapping?.confirmation||scope.confirmation;
 const confirmed=confirmation?.status==='confirmed'&&confirmation.scopeHash===binding&&confirmation.sourceSha256===source.sha256&&person(confirmation.confirmedBy)&&date(confirmation.confirmedAt)&&typeof confirmation.evidenceUrl==='string'&&/^https:\/\//.test(confirmation.evidenceUrl);
 const auditConfirmed=source.independentAudit&&audit&&audit.sourceId===source.id&&audit.sourceSha256===source.sha256&&audit.scopeHashes?.[scope.id]===binding&&audit.type==='extraction-audit'&&audit.allPagesAgree===true&&source.independentAudit.sha256===auditSha256&&sha(auditSha256)&&list(audit.pages).length>0&&audit.pages.every(page=>page.agree===true)&&audit.headwordRows===source.counts?.headwordRows;
 const pending=/pending|unconfirmed/.test(String(scope.status)+' '+String(source.status));
 if(pending||(!confirmed&&!auditConfirmed))add('scope-unconfirmed','范围尚未通过绑定来源哈希的确认或独立逐页审计');
 if(source.countDiscrepancy)warnings.push({code:'source-declared-count-difference',message:'来源声明数量与可见主词目行数差 '+source.countDiscrepancy+'；计划仅覆盖审计确认的可见词目，不补造词条。'});
 if(scope.counts?.headwordRows!==undefined&&scope.counts.headwordRows!==scope.entries.length)add('scope-count','范围行数与统计不一致');
 const existingBooks=booksDocument.books,existingBook=existingBooks.find(book=>book.id===bookId),bookInfo=existingBook||mapping?.book||{};
 const claims2027=Number(mapping?.examYear)===2027||Number(scope.examYear)===2027||/2027/.test(String(bookInfo.name||'')+' '+String(bookInfo.code||'')+' '+scope.id);
 if(claims2027&&!(confirmed&&confirmation.examYear===2027&&confirmation.kind==='exam-subject-requirements'&&confirmation.subject==='英语'&&sha(confirmation.evidenceSha256)&&/^https:\/\/eea\.gd\.gov\.cn\//.test(confirmation.evidenceUrl)))add('gd-2027-unconfirmed','广东2027公共课英语范围缺少绑定原件哈希的该年度官方单科依据，不能发行2027词书');
 const structure=validateEntries(entries);for(const message of structure)add('content-structure',message);
 const reviewsById=new Map();for(const record of reviews){if(!reviewsById.has(record.entryId))reviewsById.set(record.entryId,[]);reviewsById.get(record.entryId).push(record);}
 const byId=new Map(),byName=new Map(),senseOwners=new Map();
 for(const entry of entries){
  if(byId.has(entry?.id))add('candidate-id-collision','候选词条 ID 重复：'+entry?.id,{entryId:entry?.id});
  byId.set(entry?.id,entry);
  for(const name of new Set([entry?.word,...list(entry?.variants)].map(normalizeHeadword))){if(!byName.has(name))byName.set(name,[]);byName.get(name).push(entry);}
  for(const sense of list(entry?.senses)){if(senseOwners.has(sense?.id))add('candidate-id-collision','候选义项 ID 重复：'+sense?.id);senseOwners.set(sense?.id,entry);}
 }
 const explicit=new Map();for(const row of list(mapping?.rows)){if(explicit.has(row.sourceRowId))add('mapping-collision','来源行重复映射：'+row.sourceRowId);explicit.set(row.sourceRowId,row);}
 const sourceIds=new Set(),desired=new Set(),suggestions=[],candidateIds=new Map();
 for(const row of scope.entries){
  const rowId=row?.id;
  if(typeof rowId!=='string'||sourceIds.has(rowId)){add('source-row-collision','来源行 ID 缺失或重复',{sourceRowId:rowId});continue;}sourceIds.add(rowId);
  try{const id=stableEntryId(row.headword),name=normalizeHeadword(row.headword);if(candidateIds.has(id)&&candidateIds.get(id)!==name)add('candidate-id-collision','不同来源拼写生成相同候选 ID：'+id,{sourceRowId:rowId});candidateIds.set(id,name);}catch{add('spelling-anomaly','来源词目无法生成稳定 ID',{sourceRowId:rowId});}
  const chosen=explicit.get(rowId),candidates=byName.get(normalizeHeadword(row.headword))||[],sourceForms=[...new Set([row.headword,...list(row.variants)].map(normalizeHeadword))];
  const base={sourceRowId:rowId,headword:row.headword};
  const targetSpecs=chosen?(Array.isArray(chosen.targets)?chosen.targets:[chosen]):candidates.length===1?[{entryId:candidates[0].id}]:[];
  if(!targetSpecs.length){add(candidates.length>1?'candidate-id-collision':'missing-entry',candidates.length>1?'同一拼写对应多个候选，需显式映射':'缺少对应内容词条',base);rows.push({...base,status:'missing'});continue;}
  const relation=chosen?.variantRelation,relationTypes=['orthographic','separate-lexemes','grammar-forms'];
  if(row.variants?.length&&(!relationTypes.includes(relation)||!person(chosen?.reviewer)||!date(chosen?.reviewedAt)))add('variant-relation-review','来源替代形式尚未分类并复核，不能默认作为互换拼写',base);
  if(sourceForms.includes('a')&&sourceForms.includes('an')&&relation!=='grammar-forms')add('variant-relation-review','a/an 是语法条件不同的形式，需分别映射',base);
  if(sourceForms.includes('actor')&&sourceForms.includes('actress')&&relation!=='separate-lexemes')add('variant-relation-review','actor/actress 是不同词，需分别映射',base);
  const separate=relation==='separate-lexemes'||relation==='grammar-forms',targets=[],targetIds=new Set();
  if(separate&&(targetSpecs.length<sourceForms.length||new Set(targetSpecs.map(target=>target.entryId)).size!==targetSpecs.length))add('variant-target-coverage','不同词或语法形式必须由不同词条完整覆盖',base);
  for(const target of targetSpecs){
   const entry=byId.get(target?.entryId),where={...base,entryId:target?.entryId||null};
   if(!entry){add('missing-entry','缺少映射的内容词条',where);continue;}
   if(targetIds.has(entry.id))add('candidate-id-collision','一来源行重复指定相同词条',where);targetIds.add(entry.id);
   const ambiguous=!!row.homograph||!!row.spellingAnomaly||!/^[A-Za-z][A-Za-z' -]*$/.test(row.headword||'');
   if(ambiguous&&!(chosen?.homographReviewed===true&&person(chosen.reviewer)&&date(chosen.reviewedAt)))add('ambiguous-row','同形异义或拼写异常行尚未显式复核',where);
   const names=[entry.word,...list(entry.variants)].map(normalizeHeadword);
   if(separate&&list(entry.variants).some(variant=>sourceForms.includes(normalizeHeadword(variant))&&normalizeHeadword(variant)!==normalizeHeadword(entry.word)))add('variant-as-answer','不同词或语法形式不能登记为该词的可互换答案变体',where);
   if(!sourceForms.some(name=>names.includes(name))&&!(chosen?.spellingReviewed===true&&person(chosen.reviewer)&&date(chosen.reviewedAt)))add('spelling-mapping','映射词条与来源拼写不对应，需显式拼写复核',where);
   if(!chosen&&entry.senses?.length!==1)add('sense-mapping-required','多义词需显式选择必需义项，不能按拼写自动猜测',where);
   const senseIds=chosen?list(target.senseIds):entry.senses?.length===1?[entry.senses[0].id]:[];
   if(!senseIds.length||new Set(senseIds).size!==senseIds.length)add('sense-mapping','义项映射为空或重复',where);
   if(entry.senses?.length>1&&chosen&&!Array.isArray(target.requiredSenseIds))add('required-senses-undecided','多义词映射需明确必需义项列表',where);
   for(const id of senseIds){if(senseOwners.get(id)!==entry)add('sense-owner','义项不属于指定词条：'+id,where);else desired.add(id);}
   for(const id of [...list(row.requiredSenseIds),...list(target.requiredSenseIds)])if(!senseIds.includes(id))add('required-sense-missing','缺少必需义项：'+id,where);
   if(entry.status!=='published')add('not-published','词条尚未发布：'+entry.id,{...where,status:entry.status});
   if(!(reviewsById.get(entry.id)||[]).some(record=>publicationReviewValid(entry,record,{verifier:reviewVerifier})))add('human-review-missing','缺少当前内容哈希的发布审核证据',where);
   targets.push({entryId:entry.id,senseIds,contentHash:entryHash(entry),status:entry.status});
  }
  if(separate)for(const form of sourceForms)if(!targets.some(target=>normalizeHeadword(byId.get(target.entryId)?.word)===form))add('variant-target-coverage','来源形式缺少独立词条：'+form,base);
  if(relation==='orthographic'&&(targets.length!==1||!sourceForms.every(form=>{const entry=byId.get(targets[0]?.entryId);return [entry?.word,...list(entry?.variants)].map(normalizeHeadword).includes(form);})))add('variant-target-coverage','拼写变体需由同一词条明确收录全部异拼',base);
  const senseIds=targets.flatMap(target=>target.senseIds);
  suggestions.push(chosen||{sourceRowId:rowId,entryId:targets[0]?.entryId,senseIds,requiredSenseIds:[...senseIds]});
  rows.push({...base,entryId:targets.length===1?targets[0].entryId:null,targets,senseIds,mapping:chosen?'explicit':'unique-match'});
 }
 for(const id of explicit.keys())if(!sourceIds.has(id))add('unknown-source-row','映射引用了范围外来源行：'+id);
 const proposed=structuredClone(booksDocument),book=proposed.books.find(book=>book.id===bookId)||{...mapping?.book,id:bookId,name:mapping?.book?.name||(bookId==='gd-upgrade'?'广东专升本英语（2021课标基准）':scope.id),access:mapping?.book?.access||'free',units:[]};
 if(!existingBook)proposed.books.push(book);
 const existingUnitIds=new Set(),held=new Set();
 for(const old of list(book.units)){
  if(existingUnitIds.has(old.id))add('unit-id-collision','原课程单元 ID 重复：'+old.id);existingUnitIds.add(old.id);
  for(const id of list(old.words)){if(held.has(id))add('membership-collision','原课程重复词条：'+id);held.add(id);}
 }
 if(new Set(existingBooks.map(book=>book.id)).size!==existingBooks.length)add('book-id-collision','原课程存在重复词书 ID');
 const added=[...desired].filter(id=>!held.has(id)),prefix='scope-'+scope.id.replace(/[^A-Za-z0-9_-]/g,'_')+'-';let serial=1;
 if(added.length&&book.units.length&&book.units.at(-1).words.length<20)book.sealedPartialUnits=[...new Set([...list(book.sealedPartialUnits),book.units.at(-1).id])];
 const appended=[];
 for(let i=0;i<added.length;i+=20){while(existingUnitIds.has(prefix+String(serial).padStart(3,'0')))serial++;const unit={id:prefix+String(serial).padStart(3,'0'),name:'词汇扩展 '+serial,words:added.slice(i,i+20)};serial++;book.units.push(unit);appended.push(unit);}
 const words=entriesToWords(entries);
 if(!structure.length){
  const catalog={books:proposed.books,words};for(const message of validateCatalog(catalog))add('catalog-invalid',message);
  for(const issue of checkContent(catalog).errors)add('quality-error',issue.id+' '+issue.message);
  for(const id of desired){const word=words[id];if(!word)continue;const refs=[id,...word.distractors].map(value=>optionReference(catalog,value));try{const options=meaningChoices(catalog,{options:refs.map(ref=>ref.word),optionRefs:refs,answerId:id,meaning:word.meaning});if(new Set(options.map(option=>option.label.normalize('NFKC').trim())).size!==options.length)add('choice-collision','认义选项释义重复：'+id);}catch(error){add('choice-label',id+' '+error.message);}}
 }
 return {schema:1,scopeId:scope.id,bookId,scopeHash:binding,sourceSha256:source.sha256,booksHash:scopeHash(booksDocument),canApply:issues.length===0,rangeVerification:confirmed?'confirmed':auditConfirmed?'independent-audit':'unconfirmed',issues,warnings,counts:{sourceRows:scope.entries.length,mappedRows:rows.filter(row=>row.senseIds?.length).length,requiredSenses:desired.size,existingSenses:held.size,addedSenses:added.length,addedUnits:appended.length},rows,appendedUnits:appended,proposedBooks:proposed,suggestedMapping:{schema:1,scopeId:scope.id,bookId,scopeHash:binding,sourceSha256:source.sha256,rows:suggestions}};
}

function read(file){const body=fs.readFileSync(file);return {value:JSON.parse(body),sha256:digest(body)};}
export function loadCompilation({root=ROOT,scopeId,mappingPath}={}){
 if(!/^[A-Za-z0-9_-]+$/.test(scopeId||''))throw new Error('scope ID 无效');
 const scope=read(path.join(root,'content/scopes',scopeId+'.json')).value;
 if(!/^[A-Za-z0-9_-]+$/.test(scope.sourceId||''))throw new Error('source ID 无效');
 const source=read(path.join(root,'content/sources',scope.sourceId+'.json')).value;
 const readArrays=directory=>fs.existsSync(directory)?fs.readdirSync(directory).filter(name=>name.endsWith('.json')).sort().flatMap(name=>{const value=read(path.join(directory,name)).value;return Array.isArray(value)?value:[value];}):[];
 let audit=null,auditSha256=null;if(source.independentAudit?.path){const file=path.resolve(root,source.independentAudit.path);if(!file.startsWith(path.resolve(root,'content/sources')+path.sep))throw new Error('审计路径越界');const loaded=read(file);audit=loaded.value;auditSha256=loaded.sha256;}
 return {booksDocument:read(path.join(root,'content/books.json')).value,entries:readArrays(path.join(root,'content/words')),scope,source,mapping:mappingPath?read(path.resolve(root,mappingPath)).value:null,reviews:readArrays(path.join(root,'content/reviews')),audit,auditSha256};
}
export function applyCompilation({root=ROOT,scopeId,mappingPath}={}){
 const verifier=createPublicationReviewVerifier({root}),plan=compileVocabulary({...loadCompilation({root,scopeId,mappingPath}),reviewVerifier:verifier});if(!plan.canApply){const error=new Error('课程编排被门禁阻止：'+plan.issues.map(issue=>issue.code).join(', '));error.plan=plan;throw error;}
 verifier.verifySources();
 const file=path.join(root,'content/books.json');if(scopeHash(read(file).value)!==plan.booksHash)throw new Error('课程文件已修改，需重新生成计划');
 const temporary=file+'.'+randomBytes(8).toString('hex')+'.tmp';try{fs.writeFileSync(temporary,JSON.stringify(plan.proposedBooks,null,2)+'\n',{flag:'wx'});fs.renameSync(temporary,file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}return plan;
}
export function previewCompilation({root=ROOT,scopeId,mappingPath}={}){
 const verifier=createPublicationReviewVerifier({root}),plan=compileVocabulary({...loadCompilation({root,scopeId,mappingPath}),reviewVerifier:verifier});verifier.verifySources();return plan;
}
export function main(args=process.argv.slice(2)){
 let scopeId,mappingPath,output,apply=false;
 while(args.length){const arg=args.shift();if(arg==='--scope')scopeId=args.shift();else if(arg==='--mapping')mappingPath=args.shift();else if(arg==='--preview'){if(args[0]&&!args[0].startsWith('--'))output=args.shift();}else if(arg==='--apply')apply=true;else throw new Error('未知参数：'+arg);}
 const plan=apply?applyCompilation({scopeId,mappingPath}):previewCompilation({scopeId,mappingPath}),body=JSON.stringify(plan,null,2)+'\n';if(output)fs.writeFileSync(path.resolve(output),body);else console.log(body);return plan;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))try{main();}catch(error){console.error(error.message);if(error.plan)console.error(JSON.stringify(error.plan));process.exitCode=1;}
