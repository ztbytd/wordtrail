// T23: who may use which book. This is the only place that decides access, so
// the server, the web client and later native clients cannot disagree.
//
// A book is `free` unless books.json marks it `premium`. A premium book lets
// everyone try its first unit; the rest needs an active entitlement for that
// book. An entitlement is {bookId, expiresAt}, with expiresAt null for no end.
export const FREE_TRIAL_UNITS=1;

function isActive(entitlement,now){
 return entitlement.expiresAt===null||(Number.isFinite(entitlement.expiresAt)&&entitlement.expiresAt>now);
}

export function bookAccess(book,entitlements=[],now=Date.now()){
 if(!book||typeof book!=='object')return {premium:false,full:false,freeUnits:0,expiresAt:null};
 const units=Array.isArray(book.units)?book.units.length:0;
 if(book.access!=='premium')return {premium:false,full:true,freeUnits:units,expiresAt:null};
 const active=(Array.isArray(entitlements)?entitlements:[]).filter(item=>item&&item.bookId===book.id&&isActive(item,now));
 if(!active.length)return {premium:true,full:false,freeUnits:Math.min(FREE_TRIAL_UNITS,units),expiresAt:null};
 // A permanent grant outlasts any dated one.
 const permanent=active.some(item=>item.expiresAt===null);
 return {premium:true,full:true,freeUnits:units,expiresAt:permanent?null:Math.max(...active.map(item=>item.expiresAt))};
}

export function unitAccessible(book,unitIndex,entitlements=[],now=Date.now()){
 if(!Number.isInteger(unitIndex)||unitIndex<0)return false;
 const access=bookAccess(book,entitlements,now);
 return access.full||unitIndex<access.freeUnits;
}
