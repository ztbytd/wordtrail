// T20 transactional mail. SMTP settings come from the environment; without
// SMTP_HOST every message is written to the log instead (development, tests and
// servers that have no mail service yet).
import net from 'node:net';
import tls from 'node:tls';
import {randomBytes,randomUUID} from 'node:crypto';

const HOUR=3600000,LOOPBACK=['127.0.0.1','localhost','::1'];

export function mailConfig(env=process.env){
 if(!env.SMTP_HOST)return null;
 const host=env.SMTP_HOST,port=Number(env.SMTP_PORT||587);
 if(!Number.isInteger(port)||port<1||port>65535)throw new Error('SMTP_PORT is invalid');
 const secure=env.SMTP_SECURE||(port===465?'tls':'starttls');
 if(!['tls','starttls','none'].includes(secure))throw new Error('SMTP_SECURE must be tls, starttls or none');
 // An unencrypted connection is only acceptable to a relay on this machine.
 if(secure==='none'&&!LOOPBACK.includes(host))throw new Error('SMTP_SECURE=none is only allowed for a local relay');
 if(!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(env.MAIL_FROM||''))throw new Error('MAIL_FROM is required when SMTP_HOST is set');
 return {host,port,secure,user:env.SMTP_USER||'',pass:env.SMTP_PASS||'',from:env.MAIL_FROM,fromName:env.MAIL_FROM_NAME||'词途',helo:env.SMTP_HELO||'localhost'};
}

const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function template({intro,action,link,note}){
 return {
  text:'你好：\n\n'+intro+'\n\n'+link+'\n\n'+note+'\n\n词途',
  html:'<!doctype html><html><body style="font-family:sans-serif;line-height:1.7;color:#1f2937"><p>你好：</p><p>'+esc(intro)+'</p>'
   +'<p><a href="'+esc(link)+'" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#2563eb;color:#ffffff;text-decoration:none">'+esc(action)+'</a></p>'
   +'<p style="font-size:13px;color:#6b7280">按钮打不开时，把这个链接复制到浏览器：<br>'+esc(link)+'</p><p style="font-size:13px;color:#6b7280">'+esc(note)+'</p><p>词途</p></body></html>'
 };
}
export const resetMail=link=>({subject:'重置词途密码',...template({intro:'我们收到了重置词途账户密码的请求。打开下面的链接设置新密码，链接 30 分钟内有效，只能使用一次。设置成功后，其他设备上的登录会全部退出。',action:'设置新密码',link,note:'如果不是你本人操作，忽略这封邮件即可，密码不会改变。'})});
export const verifyMail=link=>({subject:'验证你的词途邮箱',...template({intro:'感谢使用词途。打开下面的链接确认这是你的邮箱，链接 7 天内有效。验证不影响学习，只是确认这个地址能收到词途的邮件。',action:'验证邮箱',link,note:'如果你没有注册词途，忽略这封邮件即可。'})});

const b64=s=>Buffer.from(s,'utf8').toString('base64').replace(/.{1,76}/g,'$&\r\n');
const header=s=>/^[\x20-\x7e]*$/.test(s)?s:'=?UTF-8?B?'+Buffer.from(s,'utf8').toString('base64')+'?=';
export function buildMessage(cfg,{to,subject,text,html},now=Date.now()){
 if(/[\r\n<>]/.test(to)||/[\r\n]/.test(subject))throw new Error('Invalid mail header');
 const boundary='wt_'+randomBytes(12).toString('hex'),domain=cfg.from.split('@')[1];
 const part=(type,body)=>['--'+boundary,'Content-Type: '+type+'; charset=UTF-8','Content-Transfer-Encoding: base64','',b64(body)].join('\r\n');
 return ['From: '+header(cfg.fromName)+' <'+cfg.from+'>','To: <'+to+'>','Subject: '+header(subject),'Date: '+new Date(now).toUTCString(),'Message-ID: <'+randomUUID()+'@'+domain+'>','MIME-Version: 1.0','Content-Type: multipart/alternative; boundary="'+boundary+'"'].join('\r\n')
  +'\r\n\r\n'+part('text/plain',text)+'\r\n'+part('text/html',html)+'\r\n--'+boundary+'--\r\n';
}

// Reads complete SMTP replies (multi-line replies end at "250 ...").
function replies(){
 let buffer='',lines=[],failure=null;const ready=[],waiting=[];
 return {
  push(text){buffer+=text;let i;while((i=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,i).replace(/\r$/,'');buffer=buffer.slice(i+1);lines.push(line);if(/^\d{3}(?: |$)/.test(line)){const reply={code:Number(line.slice(0,3)),lines};lines=[];const w=waiting.shift();w?w.resolve(reply):ready.push(reply);}}},
  fail(error){if(failure)return;failure=error;for(const w of waiting.splice(0))w.reject(error);},
  next(){if(ready.length)return Promise.resolve(ready.shift());if(failure)return Promise.reject(failure);return new Promise((resolve,reject)=>waiting.push({resolve,reject}));}
 };
}

export async function smtpSend(cfg,message,{now=Date.now(),timeout=15000}={}){
 const reader=replies();let socket;
 const attach=s=>{socket=s;s.on('data',d=>reader.push(d.toString('utf8')));s.on('error',e=>reader.fail(e));s.on('close',()=>reader.fail(new Error('SMTP connection closed')));s.setTimeout(timeout,()=>{reader.fail(new Error('SMTP timeout'));s.destroy();});};
 const expect=async codes=>{const reply=await reader.next();if(!codes.includes(reply.code))throw Object.assign(new Error('SMTP reply '+reply.code),{smtpCode:reply.code});return reply;};
 const command=(line,codes)=>{socket.write(line+'\r\n');return expect(codes);};
 attach(cfg.secure==='tls'?tls.connect({host:cfg.host,port:cfg.port,servername:cfg.host}):net.connect({host:cfg.host,port:cfg.port}));
 try{
  await expect([220]);
  let hello=await command('EHLO '+cfg.helo,[250]);
  if(cfg.secure==='starttls'){
   if(!hello.lines.some(line=>/STARTTLS/i.test(line)))throw new Error('SMTP server does not offer STARTTLS');
   await command('STARTTLS',[220]);
   const plain=socket;plain.removeAllListeners('data');plain.removeAllListeners('error');plain.removeAllListeners('close');plain.setTimeout(0);
   const secured=tls.connect({socket:plain,servername:cfg.host});
   await new Promise((resolve,reject)=>{secured.once('secureConnect',resolve);secured.once('error',reject);});
   attach(secured);hello=await command('EHLO '+cfg.helo,[250]);
  }
  if(cfg.user)await command('AUTH PLAIN '+Buffer.from('\0'+cfg.user+'\0'+cfg.pass,'utf8').toString('base64'),[235]);
  await command('MAIL FROM:<'+cfg.from+'>',[250]);
  await command('RCPT TO:<'+message.to+'>',[250,251]);
  await command('DATA',[354]);
  socket.write(buildMessage(cfg,message,now).replace(/^\./gm,'..')+'.\r\n');await expect([250]);
  await command('QUIT',[221]).catch(()=>{});
 }finally{socket.destroy();}
}

const mask=address=>String(address).replace(/^(.).*?(@.*)$/,'$1***$2');
export function createMailer({env=process.env,now=Date.now,log=line=>console.log(line),transport=smtpSend,perHour=5,retryDelayMs=2000}={}){
 const cfg=mailConfig(env),recent=new Map();
 function allow(to){
  const time=now(),list=(recent.get(to)||[]).filter(at=>at>time-HOUR);
  if(recent.size>10000)for(const [key,value] of recent)if(!value.some(at=>at>time-HOUR))recent.delete(key);
  if(list.length>=perHour){recent.set(to,list);return false;}
  list.push(time);recent.set(to,list);return true;
 }
 async function send(message){
  const to=String(message.to||'').trim().toLowerCase();
  if(!allow(to)){log(JSON.stringify({level:'warn',event:'mail_limited',to:mask(to)}));return {sent:false,reason:'limited'};}
  // No mail service yet: the whole message goes to the log so links still work.
  if(!cfg){log(JSON.stringify({level:'info',event:'mail_logged',to,subject:message.subject,text:message.text}));return {sent:false,reason:'logged'};}
  for(let attempt=1;;attempt++){
   try{await transport(cfg,{...message,to},{now:now()});return {sent:true};}
   catch(error){
    // Permanent refusals (5xx) are not retried; other failures get one more try.
    if(attempt<2&&!(error.smtpCode>=500)){await new Promise(resolve=>setTimeout(resolve,retryDelayMs));continue;}
    log(JSON.stringify({level:'error',event:'mail_failed',to:mask(to),reason:String(error.message).slice(0,200)}));return {sent:false,reason:'failed'};
   }
  }
 }
 return {configured:!!cfg,send};
}
