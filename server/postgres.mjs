import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Only SQL produced by the shared API enters this adapter. Preserve question
// marks in quoted SQL/comments while translating its D1 positional parameters.
export function postgresSQL(sql){
 const ignore=/^\s*INSERT\s+OR\s+IGNORE\s+INTO\b/i.test(sql);
 let source=sql.replace(/^(\s*)INSERT\s+OR\s+IGNORE\s+INTO\b/i,'$1INSERT INTO'),out='',index=0,i=0;
 while(i<source.length){
  const char=source[i],next=source[i+1];
  if(char==="'"||char==='"'){
   const quote=char;out+=char;i++;
   while(i<source.length){const value=source[i++];out+=value;if(value===quote){if(source[i]===quote){out+=source[i++];}else break;}}
  }else if(char==='-'&&next==='-'){
   const end=source.indexOf('\n',i),stop=end<0?source.length:end;out+=source.slice(i,stop);i=stop;
  }else if(char==='/'&&next==='*'){
   let depth=1;out+='/*';i+=2;while(i<source.length&&depth){if(source.slice(i,i+2)==='/*'){depth++;out+='/*';i+=2;}else if(source.slice(i,i+2)==='*/'){depth--;out+='*/';i+=2;}else out+=source[i++];}
  }else if(char==='$'&&/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.test(source.slice(i))){
   const tag=/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(source.slice(i))[0],end=source.indexOf(tag,i+tag.length),stop=end<0?source.length:end+tag.length;out+=source.slice(i,stop);i=stop;
  }else{out+=char==='?'?'$'+(++index):char;i++;}
 }
 return ignore?out.replace(/;?\s*$/,' ON CONFLICT DO NOTHING'):out;
}

function normalizeRow(row){
 const result={...row};
 for(const key of ['occurred_at','created_at','started_at','changed_at','expires_at'])if(typeof result[key]==='string'&&/^\d+$/.test(result[key])){const number=Number(result[key]);if(Number.isSafeInteger(number))result[key]=number;}
 return result;
}

export async function transaction(pool,work){
 const client=await pool.connect();
 try{await client.query('BEGIN');const result=await work(client);await client.query('COMMIT');return result;}
 catch(error){try{await client.query('ROLLBACK');}catch{}throw error;}
 finally{client.release();}
}

export function createPostgresDatabase(pool){
 function statement(sql,args=[]){
  const text=postgresSQL(sql);
  return {bind(...values){return statement(sql,values);},async all(){const result=await pool.query(text,args);return {results:result.rows.map(normalizeRow),success:true};},async run(){const result=await pool.query(text,args);return {success:true,meta:{changes:result.rowCount}};},execute:client=>client.query(text,args)};
 }
 return {prepare:sql=>statement(sql),batch:statements=>transaction(pool,async client=>{const results=[];for(const statement of statements)results.push(await statement.execute(client));return results;})};
}

export async function createPostgresPool(connectionString=process.env.DATABASE_URL){
 if(!connectionString)throw new Error('DATABASE_URL is required');
 const {Pool}=await import('pg');
 const pool=new Pool({connectionString,max:10,idleTimeoutMillis:30000,connectionTimeoutMillis:5000,statement_timeout:10000,query_timeout:12000});
 // Connection failures are reported to the caller without logging credentials.
 pool.on('error',()=>{});
 return pool;
}

export async function migrate(pool,{directory=new URL('../postgres/',import.meta.url)}={}){
 const files=(await fs.readdir(directory)).filter(name=>/^\d+[A-Za-z0-9_-]*\.sql$/.test(name)).sort(),applied=[];
 await transaction(pool,async client=>{
  await client.query("SELECT pg_advisory_xact_lock(hashtext('wordtrail_schema_migrations'))");
  await client.query('CREATE TABLE IF NOT EXISTS wordtrail_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at BIGINT NOT NULL)');
  const previous=new Map((await client.query('SELECT name,checksum FROM wordtrail_migrations')).rows.map(row=>[row.name,row.checksum]));
  for(const name of files){
   const sql=await fs.readFile(new URL(name,directory),'utf8'),checksum=createHash('sha256').update(sql).digest('hex');
   if(previous.has(name)){if(previous.get(name)!==checksum)throw new Error('An applied Wordtrail migration has changed');continue;}
   await client.query(sql);await client.query('INSERT INTO wordtrail_migrations (name,checksum,applied_at) VALUES ($1,$2,$3)',[name,checksum,Date.now()]);applied.push(name);
  }
 });
 return applied;
}

const invokedPath=process.argv[1]?await fs.realpath(process.argv[1]).catch(()=>null):null;
if(invokedPath&&import.meta.url===pathToFileURL(invokedPath).href){
 if(process.argv[2]!=='migrate'){console.error('Usage: node server/postgres.mjs migrate');process.exitCode=1;}
 else{let pool;try{pool=await createPostgresPool();const applied=await migrate(pool);console.log('Wordtrail migrations complete: '+applied.length);}catch{console.error('Wordtrail migration failed; inspect database access and migration state.');process.exitCode=1;}finally{await pool?.end();}}
}
