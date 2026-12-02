// T23: redeem codes and entitlements. Access decisions themselves live in
// shared/entitlements.mjs; this file only stores and grants them.
import {randomBytes,randomUUID,createHash} from 'node:crypto';

const DAY=86400000,ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789',CODE_PATTERN=/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/;
const INVALID='兑换码无效或已用完';
class Rejected extends Error{}

export const normalizeCode=value=>String(value??'').toUpperCase().replace(/[\s-]/g,'');
export const hashCode=code=>createHash('sha256').update('redeem:'+normalizeCode(code)).digest('hex');
export const isCodeShape=code=>CODE_PATTERN.test(normalizeCode(code));
// 32 symbols divide 256 evenly, so every symbol is equally likely.
export const newCode=()=>[...randomBytes(12)].map(byte=>ALPHABET[byte%32]).join('').replace(/(.{4})(.{4})(.{4})/,'$1-$2-$3');

// Creates codes and returns the plain text once. Only digests are stored.
export async function generateCodes(pool,{bookId,count=1,days=null,maxUses=1,expiresAt=null,note='',now=Date.now()}){
 if(typeof bookId!=='string'||!bookId)throw new Error('需要词书ID');
 if(!Number.isInteger(count)||count<1||count>1000)throw new Error('数量需为 1 至 1000');
 if(days!==null&&!(Number.isInteger(days)&&days>0))throw new Error('天数需为正整数');
 if(!Number.isInteger(maxUses)||maxUses<1)throw new Error('可用次数需为正整数');
 if(expiresAt!==null&&!Number.isFinite(expiresAt))throw new Error('兑换截止时间无效');
 const codes=[];
 while(codes.length<count){
  const code=newCode();
  try{
   await pool.query('INSERT INTO redeem_codes (code_hash,book_id,days,max_uses,used_count,created_at,expires_at,note) VALUES ($1,$2,$3,$4,0,$5,$6,$7)',[hashCode(code),bookId,days,maxUses,now,expiresAt,String(note).slice(0,200)]);
   codes.push(code);
  }catch(error){if(error.code!=='23505')throw error;}
 }
 return codes;
}

export function createEntitlements({pool,transaction,now,limiter,response,HttpError,catalog}){
 async function list(userId){
  const rows=(await pool.query('SELECT book_id,source,granted_at,expires_at FROM entitlements WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>$2) ORDER BY granted_at',[userId,now()])).rows;
  return rows.map(row=>({bookId:row.book_id,source:row.source,grantedAt:Number(row.granted_at),expiresAt:row.expires_at==null?null:Number(row.expires_at)}));
 }

 async function redeem(user,raw){
  let data;try{data=JSON.parse(Buffer.from(raw||'').toString('utf8'));}catch{throw new HttpError(400,'请求格式无效');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw new HttpError(400,'请求格式无效');
  if(limiter.take('redeem:'+user.id,10,15*60000))throw new HttpError(429,'尝试次数较多，请稍后重试');
  const code=normalizeCode(data.code);
  if(!CODE_PATTERN.test(code))throw new HttpError(400,INVALID);
  const hash=hashCode(code),time=now();
  if((await pool.query('SELECT id FROM entitlements WHERE user_id=$1 AND code_hash=$2',[user.id,hash])).rows.length)throw new HttpError(409,'你已经兑换过这个兑换码');
  let granted;
  try{
   granted=await transaction(pool,async client=>{
    // Lock an existing parent row even for the first grant. Different codes
    // for this account then observe each other's committed extension. Always
    // take this lock before the code row to keep the lock order consistent.
    if(!(await client.query('SELECT id FROM wordtrail_users WHERE id=$1 FOR UPDATE',[user.id])).rows.length)return null;
    if((await client.query('SELECT id FROM entitlements WHERE user_id=$1 AND code_hash=$2',[user.id,hash])).rows.length)throw new HttpError(409,'你已经兑换过这个兑换码');
    // One conditional UPDATE both checks and uses the code, so two requests for
    // the last use cannot both succeed.
    const row=(await client.query('UPDATE redeem_codes SET used_count=used_count+1 WHERE code_hash=$1 AND used_count<max_uses AND (expires_at IS NULL OR expires_at>$2) RETURNING book_id,days',[hash,time])).rows[0];
    if(!row)return null;
    // A code for a book that no longer exists is refused and not consumed.
    if(!catalog.books.some(book=>book.id===row.book_id))throw new Rejected();
    const active=(await client.query('SELECT expires_at FROM entitlements WHERE user_id=$1 AND book_id=$2 AND (expires_at IS NULL OR expires_at>$3)',[user.id,row.book_id,time])).rows.map(item=>item.expires_at==null?null:Number(item.expires_at));
    // Time adds on top of the current entitlement; a permanent one stays permanent.
    const expiresAt=row.days==null||active.includes(null)?null:Math.max(time,...active)+row.days*DAY;
    await client.query('INSERT INTO entitlements (id,user_id,book_id,source,code_hash,granted_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),user.id,row.book_id,'code',hash,time,expiresAt]);
    return {bookId:row.book_id,expiresAt};
   });
  }catch(error){
   if(error.code==='23505')throw new HttpError(409,'你已经兑换过这个兑换码');
   if(error instanceof Rejected)throw new HttpError(400,INVALID);
   throw error;
  }
  if(!granted)throw new HttpError(400,INVALID);
  return response({redeemed:true,bookId:granted.bookId,expiresAt:granted.expiresAt,entitlements:await list(user.id)});
 }

 const ROUTES={'/api/entitlements':'GET','/api/redeem':'POST'};
 async function route(path,method,body,user){
  if(method!==ROUTES[path])return response({error:'请求方法无效'},405,{allow:ROUTES[path]});
  if(!user)return response({error:'请先登录'},401);
  if(path==='/api/entitlements')return response({entitlements:await list(user.id)});
  return redeem(user,body);
 }
 return {list,redeem,route};
}
