import fs from 'node:fs';
import {parseWords,validateCatalog} from '../shared/core.mjs';
export function catalog(){const c={...JSON.parse(fs.readFileSync(new URL('../content/books.json',import.meta.url),'utf8')),words:parseWords(fs.readFileSync(new URL('../content/words.txt',import.meta.url),'utf8'))};const errors=validateCatalog(c);if(errors.length)throw new Error(errors.join('\n'));return c;}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop())){const c=catalog();console.log(JSON.stringify({version:c.version,books:c.books.map(b=>({id:b.id,senses:b.units.flatMap(u=>u.words).length})),uniqueSenses:Object.keys(c.words).length,contexts:Object.keys(c.words).length*2}));}
