// Run with the independent Node runtime and --env-file=/etc/wordtrail/wordtrail.env.
// Credentials travel only in process environment, never command arguments or reports.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import pg from 'pg';

const {Client}=pg;
const quote=value=>'"'+value.replaceAll('"','""')+'"';
const base='/var/backups/wordtrail';
let connection;
try{
 connection=new URL(process.env.DATABASE_URL||'');
 if(!['postgresql:','postgres:'].includes(connection.protocol)||decodeURIComponent(connection.pathname.slice(1))!=='wordtrail'||decodeURIComponent(connection.username)!=='wordtrail'||!['localhost','127.0.0.1','[::1]'].includes(connection.hostname))throw new Error('Invalid database settings');
}catch{console.error('Wordtrail requires a valid local URL for the independent wordtrail database and role.');process.exit(1);}
const pgEnv={...process.env,PGHOST:connection.hostname.replace(/^\[|\]$/g,''),PGPORT:connection.port||'5432',PGUSER:decodeURIComponent(connection.username),PGPASSWORD:decodeURIComponent(connection.password),PGDATABASE:'wordtrail',PGCONNECT_TIMEOUT:'10'};
for(const key of ['sslmode','sslrootcert','sslcert','sslkey'])if(connection.searchParams.has(key))pgEnv['PG'+key.toUpperCase()]=connection.searchParams.get(key);

function command(program,args,{env=process.env,stdout,stdin,logFile}={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(program,args,{env,stdio:[stdin?'pipe':'ignore',stdout??'ignore','pipe']});
  const log=logFile?fs.createWriteStream(logFile,{flags:'a',mode:0o600}):null;
  child.stderr.on('data',data=>log?.write(data));
  let finished=false;
  const timeout=setTimeout(()=>{child.kill('SIGKILL');},300000);
  const finish=(error)=>{if(finished)return;finished=true;clearTimeout(timeout);log?.end();error?reject(error):resolve();};
  child.on('error',()=>finish(new Error(program+' could not start')));
  child.on('close',code=>finish(code===0?null:new Error(program+' failed; inspect the private backup log')));
  if(stdin){stdin.on('error',()=>child.kill('SIGKILL'));child.stdin.on('error',()=>{});stdin.pipe(child.stdin);}
 });
}
async function connect(database='wordtrail'){
 const url=new URL(connection);url.pathname='/'+database;
 const client=new Client({connectionString:url.href,connectionTimeoutMillis:10000,statement_timeout:120000});
 await client.connect();return client;
}
async function fingerprints(client){
 const tables=(await client.query("SELECT n.nspname AS schema,c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' ORDER BY n.nspname,c.relname")).rows;
 const result=[];
 for(const table of tables){
  const digest=createHash('sha256');let rows=0;
  await client.query('DECLARE wordtrail_fingerprint NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS row FROM '+quote(table.schema)+'.'+quote(table.name)+' t ORDER BY to_jsonb(t)::text COLLATE "C"');
  try{for(;;){const page=(await client.query('FETCH FORWARD 1000 FROM wordtrail_fingerprint')).rows;if(!page.length)break;for(const row of page){digest.update(row.row+'\n');rows++;}}}
  finally{await client.query('CLOSE wordtrail_fingerprint');}
  result.push({schema:table.schema,table:table.name,rows,sha256:digest.digest('hex')});
 }
 return result;
}
async function fileHash(file){const digest=createHash('sha256');for await(const data of fs.createReadStream(file))digest.update(data);return digest.digest('hex');}
function backupDirectory(input){
 const directory=path.resolve(input||'');
 if(!directory.startsWith(base+'/')||directory.includes('\n'))throw new Error('Backup directory must be below '+base);
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 if(fs.realpathSync(directory)!==directory)throw new Error('Backup directory must not use symbolic links');
 fs.chmodSync(directory,0o700);return directory;
}
async function administrative(sql,logFile){
 await command('runuser',['-u','postgres','--','psql','-X','-qAt','-v','ON_ERROR_STOP=1','--dbname=postgres','-c',sql],{logFile});
}
export async function verifyBackup(directory){
 directory=backupDirectory(directory);
 const baseline=JSON.parse(fs.readFileSync(path.join(directory,'database-baseline.json'),'utf8'));
 const dump=path.join(directory,'wordtrail.pgdump');
 if(baseline.database!=='wordtrail'||await fileHash(dump)!==baseline.dumpSha256)throw new Error('Backup checksum or database identity mismatch');
 const name='wordtrail_verify_'+Date.now()+'_'+randomBytes(4).toString('hex');
 const logFile=path.join(directory,'database-verify.log');let created=false,client;
 try{
  await administrative('CREATE DATABASE '+quote(name)+' OWNER wordtrail TEMPLATE template0',logFile);created=true;
  // Root opens the dump; the postgres OS user never needs access to root-only paths.
  await command('pg_restore',['--exit-on-error','--no-owner','--no-acl','--dbname='+name,dump],{env:{...pgEnv,PGDATABASE:name},logFile});
  client=await connect(name);await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const restored=await fingerprints(client);await client.query('COMMIT');
  if(JSON.stringify(restored)!==JSON.stringify(baseline.tables))throw new Error('Restored table counts or content hashes differ');
  const report={verifiedAt:new Date().toISOString(),database:'wordtrail',isolationDatabase:name,dumpSha256:baseline.dumpSha256,tables:restored};
  fs.writeFileSync(path.join(directory,'database-verified.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  return report;
 }finally{
  if(client)await client.end().catch(()=>{});
  if(created)await administrative('DROP DATABASE '+quote(name)+' WITH (FORCE)',logFile);
 }
}
async function backup(directory,verify){
 directory=backupDirectory(directory);
 const dump=path.join(directory,'wordtrail.pgdump');
 if(fs.existsSync(dump)||fs.existsSync(path.join(directory,'database-baseline.json')))throw new Error('Refusing to replace an existing database backup');
 const client=await connect();let descriptor;
 try{
  const version=Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);
  if(version<160000||version>=170000)throw new Error('PostgreSQL 16 server is required');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const snapshot=(await client.query('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot;
  descriptor=fs.openSync(dump,'wx',0o600);
  await command('pg_dump',['--format=custom','--no-owner','--no-acl','--snapshot='+snapshot],{env:pgEnv,stdout:descriptor,logFile:path.join(directory,'database-backup.log')});
  fs.closeSync(descriptor);descriptor=undefined;
  const tables=await fingerprints(client);
  await client.query('COMMIT');
  const baseline={createdAt:new Date().toISOString(),database:'wordtrail',serverVersion:version,dumpSha256:await fileHash(dump),tables};
  fs.writeFileSync(path.join(directory,'database-baseline.json'),JSON.stringify(baseline,null,2)+'\n',{mode:0o600});
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}
 finally{if(descriptor!==undefined)fs.closeSync(descriptor);await client.end();}
 if(verify)await verifyBackup(directory);
 console.log(JSON.stringify({backup:directory,restoreVerified:verify}));
}
const [action,directory,...options]=process.argv.slice(2);
try{
 if(action==='backup')await backup(directory,options.includes('--verify'));
 else if(action==='verify'){const report=await verifyBackup(directory);console.log(JSON.stringify({restoreVerified:true,tables:report.tables.length}));}
 else throw new Error('Usage: database.mjs backup|verify /var/backups/wordtrail/<id> [--verify]');
}catch(error){
 // Deliberately avoid raw driver errors, connection strings, SQL text, and credentials.
 console.error('Wordtrail database operation failed: '+(error.code&&/^[A-Z0-9_]+$/.test(error.code)?error.code:'check private backup logs and connection settings'));
 process.exitCode=1;
}
