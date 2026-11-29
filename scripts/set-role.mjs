// T22: give or remove the admin role (the data page is admin-only).
//   node --env-file=/etc/wordtrail/wordtrail.env scripts/set-role.mjs you@example.com admin
//   node --env-file=/etc/wordtrail/wordtrail.env scripts/set-role.mjs you@example.com user
import {createPostgresPool} from '../server/postgres.mjs';

async function main(){
 const [email,role]=process.argv.slice(2);
 if(!email||!['admin','user'].includes(role)||process.argv.length!==4){console.error('用法: set-role.mjs <邮箱> <admin|user>');process.exitCode=1;return;}
 let pool;
 try{
  pool=await createPostgresPool();
  const result=await pool.query('UPDATE wordtrail_users SET role=$1 WHERE email=$2',[role,email.trim().toLowerCase()]);
  if(!result.rowCount){console.error('没有找到这个账号');process.exitCode=1;return;}
  console.log('已设置为 '+role);
 }catch{console.error('设置失败，请检查数据库连接和迁移。');process.exitCode=1;}
 finally{await pool?.end();}
}
if(process.argv[1]&&import.meta.url.endsWith(process.argv[1].replaceAll('\\','/').split('/').pop()))await main();
