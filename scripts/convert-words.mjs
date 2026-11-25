// One-time conversion of the legacy content/words.txt into content/words/*.json.
// Each word goes to the file of the first book unit that lists it
// (content/words/<book>-<unit>.json); words no unit lists go to extra.json.
// The script refuses to write unless the converted entries rebuild exactly the
// same catalog words as the text file.
// Usage: node scripts/convert-words.mjs [--write]
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {parseWords,entriesToWords,validateEntries} from '../shared/core.mjs';

export function convertWords(text,books){
 const words=parseWords(text),files=new Map(),placed=new Set();
 const entry=w=>({id:w.id,word:w.word,status:'published',version:1,senses:[{id:w.id,meaning:w.meaning,contexts:w.contexts.map(ctx=>({cloze:ctx.cloze,translation:ctx.translation})),distractors:[...w.distractors]}]});
 for(const b of books.books)for(const u of b.units){
  const list=u.words.filter(id=>words[id]&&!placed.has(id)).map(id=>{placed.add(id);return entry(words[id]);});
  if(list.length)files.set(b.id+'-'+u.id+'.json',list);
 }
 const rest=Object.keys(words).filter(id=>!placed.has(id));
 if(rest.length)files.set('extra.json',rest.map(id=>entry(words[id])));
 const entries=[...files.values()].flat(),errors=validateEntries(entries);
 if(errors.length)throw new Error(errors.join('\n'));
 const rebuilt=entriesToWords(entries);
 if(Object.keys(rebuilt).length!==Object.keys(words).length||Object.keys(words).some(id=>!isDeepStrictEqual(rebuilt[id],words[id])))throw new Error('转换结果与原词条不一致');
 return files;
}

if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop())){
 const content=new URL('../content/',import.meta.url),source=new URL('words.txt',content),dir=new URL('words/',content);
 if(!fs.existsSync(source)){console.log(JSON.stringify({convert:'skipped',reason:'content/words.txt 不存在'}));process.exit(0);}
 const files=convertWords(fs.readFileSync(source,'utf8'),JSON.parse(fs.readFileSync(new URL('books.json',content),'utf8')));
 if(process.argv.includes('--write')){
  fs.mkdirSync(dir,{recursive:true});
  for(const [name,list] of files){if(fs.existsSync(new URL(name,dir)))throw new Error('文件已存在，未覆盖：'+name);}
  for(const [name,list] of files)fs.writeFileSync(new URL(name,dir),JSON.stringify(list,null,2)+'\n');
 }
 console.log(JSON.stringify({convert:process.argv.includes('--write')?'written':'checked',files:[...files].map(([name,list])=>({name,entries:list.length}))}));
}
