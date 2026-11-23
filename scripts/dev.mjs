import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {api} from '../server/api.mjs';
import {catalog} from './validate-content.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));process.chdir(root);
const port=Number(process.env.PORT||4317);fs.mkdirSync('.local',{recursive:true});const db=new DatabaseSync('.local/wordtrail.sqlite');
db.exec('PRAGMA foreign_keys=ON');db.exec('CREATE TABLE IF NOT EXISTS local_migrations (name TEXT PRIMARY KEY)');
for(const name of fs.readdirSync('drizzle').filter(n=>n.endsWith('.sql')).sort())if(!db.prepare('SELECT name FROM local_migrations WHERE name=?').get(name)){db.exec('BEGIN');try{db.exec(fs.readFileSync('drizzle/'+name,'utf8'));db.prepare('INSERT INTO local_migrations(name) VALUES(?)').run(name);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
function statement(sql,args=[]){return {bind(...a){return statement(sql,a);},async all(){return {results:db.prepare(sql).all(...args),success:true};},async run(){return db.prepare(sql).run(...args);}};}
const DB={prepare:sql=>statement(sql),async batch(statements){db.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}};
const server=http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://127.0.0.1:'+port);
 if(url.pathname==='/signin-with-chatgpt'){const to=url.searchParams.get('return_to');res.writeHead(302,{'set-cookie':'wt_local_login=1; HttpOnly; SameSite=Lax; Path=/','location':to?.startsWith('/')&&!to.startsWith('//')?to:'/'});res.end();return;}
 const headers=new Headers();for(const [key,value]of Object.entries(req.headers))if(!key.startsWith('oai-authenticated-')&&value)headers.set(key,Array.isArray(value)?value.join(','):value);
 if((req.headers.cookie||'').split(';').some(v=>v.trim()==='wt_local_login=1'))headers.set('oai-authenticated-user-id','local_development_user');
 let response;
 if(url.pathname.startsWith('/api/')){const parts=[];for await(const part of req)parts.push(part);response=await api(new Request(url,{method:req.method,headers,body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(parts)}),{DB},catalog());}
 else{const assets=JSON.parse(fs.readFileSync('build/assets.json','utf8'));const asset=assets[url.pathname];response=asset?new Response(asset.body,{headers:{'content-type':asset.type,'cache-control':'no-store'}}):new Response('Not found',{status:404});}
 res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch(e){console.error(e.message);res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'本地服务错误'}));}});
server.listen(port,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+port));
