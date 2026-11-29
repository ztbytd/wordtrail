// T23: generate redeem codes. Run on the server where DATABASE_URL is set:
//   node --env-file=/etc/wordtrail/wordtrail.env scripts/redeem-codes.mjs --book cet6 --count 20 --days 365
// Plain codes are printed once to stdout; the database keeps only digests.
import fs from 'node:fs';
import {createPostgresPool} from '../server/postgres.mjs';
import {generateCodes} from '../server/entitlements.mjs';

export function parseArgs(argv){
 const out={count:1,days:null,maxUses:1,expires:null,note:''},names={'--book':'book','--count':'count','--days':'days','--max-uses':'maxUses','--expires':'expires','--note':'note'};
 for(let i=0;i<argv.length;i+=2){
  const key=names[argv[i]];if(!key||argv[i+1]===undefined)throw new Error('用法: --book <词书ID> [--count N] [--days N] [--max-uses N] [--expires YYYY-MM-DD] [--note 文本]');
  const value=argv[i+1];
  out[key]=['count','days','maxUses'].includes(key)?Number(value):value;
 }
 if(!out.book)throw new Error('需要 --book');
 let expiresAt=null;
 if(out.expires){if(!/^\d{4}-\d{2}-\d{2}$/.test(out.expires)||Number.isNaN(Date.parse(out.expires+'T00:00:00+08:00')))throw new Error('--expires 需为 YYYY-MM-DD');expiresAt=Date.parse(out.expires+'T23:59:59+08:00');}
 return {bookId:out.book,count:out.count,days:out.days,maxUses:out.maxUses,expiresAt,note:out.note};
}

async function main(){
 let options;try{options=parseArgs(process.argv.slice(2));}catch(error){console.error(error.message);process.exitCode=1;return;}
 const catalog=JSON.parse(fs.readFileSync(new URL('../content/books.json',import.meta.url),'utf8'));
 if(!catalog.books.some(book=>book.id===options.bookId)){console.error('词书不存在: '+options.bookId);process.exitCode=1;return;}
 let pool;
 try{pool=await createPostgresPool();for(const code of await generateCodes(pool,options))console.log(code);}
 catch(error){console.error('生成失败: '+error.message);process.exitCode=1;}
 finally{await pool?.end();}
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))await main();
