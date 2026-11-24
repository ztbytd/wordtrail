export class RequestError extends Error{
 constructor(message,{code='NETWORK',status=0}={}){super(message);this.name='RequestError';this.code=code;this.status=status;}
}

export function normalizeBasePath(value=''){
 if(typeof value!=='string')return '';
 const path=value.trim().replace(/\/+$/,'');
 return path&&/^\/(?:[a-zA-Z0-9_-]+\/?)+$/.test(path)?path:'';
}

export async function requestJSON(fetcher,url,{method='GET',body,expectedUserId,timeoutMs=8000,basePath=globalThis.window?.WORDTRAIL_CONFIG?.basePath}={}){
 const prefix=normalizeBasePath(basePath),target=typeof url==='string'&&/^\/api(?:\/|\?|$)/.test(url)?prefix+url:url;
 const controller=new AbortController();let timer;
 const headers={'accept':'application/json'};
 if(expectedUserId)headers['x-wordtrail-user']=expectedUserId;
 if(body!==undefined)headers['content-type']='application/json';
 const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{reject(new RequestError('网络响应较慢，稍后会自动重试。',{code:'TIMEOUT'}));controller.abort();},timeoutMs);});
 try{
  return await Promise.race([timeout,(async()=>{
   const response=await fetcher(target,{method,headers,cache:'no-store',credentials:'same-origin',signal:controller.signal,...body!==undefined?{body:JSON.stringify(body)}:{}});
   let data;try{data=await response.json();}catch{throw new RequestError('服务暂时不可用。',{status:response.status});}
   if(!response.ok)throw new RequestError(data.error||'暂时无法保存进度。',{code:data.code||([401,409,428].includes(response.status)?'SESSION_CHANGED':'NETWORK'),status:response.status});
   if(expectedUserId&&data.userId!==expectedUserId)throw new RequestError('登录状态已变化。',{code:'SESSION_CHANGED',status:409});
   return data;
  })()]);
 }catch(error){if(error instanceof RequestError)throw error;throw new RequestError('网络暂时不可用，进度会在联网后保存。');}
 finally{clearTimeout(timer);}
}

const SESSION_KEY='wordtrail:last-session';
export function readLastSession(storage){
 try{const value=JSON.parse(storage.getItem(SESSION_KEY)||'null');if(value?.signedIn&&typeof value.userId==='string'&&value.userId.length>0&&value.userId.length<=200)return {signedIn:true,userId:value.userId,verified:false};}catch{}
 return {signedIn:false,userId:null,verified:false};
}
export function rememberSession(storage,identity){
 try{storage.setItem(SESSION_KEY,JSON.stringify({signedIn:!!identity?.signedIn,userId:identity?.signedIn?identity.userId:null}));}catch{}
}
