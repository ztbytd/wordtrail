// T22: daily metrics job, started by the systemd timer (deploy/wordtrail-metrics.timer).
//   node scripts/compute-metrics.mjs                    the last 3 finished days (China time)
//   node scripts/compute-metrics.mjs --days 60          the last 60 finished days (backfill)
//   node scripts/compute-metrics.mjs --day 2026-11-28   one day
import {dayKey} from '../shared/core.mjs';
import {createPostgresPool} from '../server/postgres.mjs';
import {refreshMetrics,shiftDay} from '../server/metrics.mjs';

export function daysToCompute(argv,now=Date.now()){
 const yesterday=shiftDay(dayKey(now),-1);
 if(argv[0]==='--day'){
  if(argv.length!==2||!/^\d{4}-\d{2}-\d{2}$/.test(argv[1])||dayKey(Date.parse(argv[1]+'T12:00:00+08:00'))!==argv[1])throw new Error('--day 需为 YYYY-MM-DD');
  return [argv[1]];
 }
 let count=3;
 if(argv[0]==='--days'){count=Number(argv[1]);if(argv.length!==2||!Number.isInteger(count)||count<1||count>400)throw new Error('--days 需为 1 至 400');}
 else if(argv.length)throw new Error('用法: compute-metrics.mjs [--day YYYY-MM-DD | --days N]');
 return Array.from({length:count},(_,index)=>shiftDay(yesterday,-(count-1-index)));
}

async function main(){
 let days;try{days=daysToCompute(process.argv.slice(2));}catch(error){console.error(error.message);process.exitCode=1;return;}
 let pool;
 try{pool=await createPostgresPool();await refreshMetrics(pool,days);console.log('Wordtrail metrics updated: '+days[0]+' to '+days.at(-1));}
 catch{console.error('Wordtrail metrics failed; check database access and migrations.');process.exitCode=1;}
 finally{await pool?.end();}
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))await main();
