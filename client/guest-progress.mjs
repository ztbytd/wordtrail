const REMINDER_KEY='wordtrail:guest-progress-reminder:v1';

export function createGuestProgress({s,localAuth,getStorage,h,button,openAuth}){
 let seen=false;
 s.guestProgressReminder=false;
 const guest=()=>localAuth&&!s.identity?.signedIn;
 function dismissGuestProgressReminder(){s.guestProgressReminder=false;}
 function prepareGuestProgressReminder(run){
  s.guestProgressReminder=false;
  if(!guest()||run?.kind!=='lesson'||seen)return;
  let storage;
  try{
   storage=getStorage?.();
   if(storage?.getItem(REMINDER_KEY)==='1'){seen=true;return;}
  }catch{}
  // Keep a memory guard too: unavailable storage must not repeat the reminder.
  seen=true;s.guestProgressReminder=true;
  try{storage?.setItem(REMINDER_KEY,'1');}catch{}
 }
 function guestProgressNotice(mode='summary'){
  if(!guest()||!['onboarding','summary'].includes(mode)||(mode==='summary'&&!s.guestProgressReminder))return null;
  const onboarding=mode==='onboarding',unavailable=!!(s.storageUnavailable||s.localSaveUnavailable);
  const title=unavailable?'登录保存这次学习进度':onboarding?'登录后，换设备也能接着学':'这次进度只保存在这台设备';
  const detail=unavailable?'当前设备无法长期保存记录，登录后可保存到账号。':onboarding?'不登录也能学，进度只保存在这台设备。':'登录后，当前进度会存到账号，换设备也能继续。';
  return h('section',{class:['guest-progress-notice',onboarding?'is-onboarding':'is-summary'],'aria-label':'学习进度保存说明'},[
   h('div',{class:'guest-progress-main'},[
    h('div',{class:'guest-progress-copy'},[h('h2',title),h('p',detail)])
   ]),
   h('div',{class:'guest-progress-actions'},[
    button('登录保存进度',()=>{dismissGuestProgressReminder();openAuth();},{type:'primary',class:'guest-progress-login app-button'}),
    onboarding?null:button('暂时不用',dismissGuestProgressReminder,{class:'guest-progress-dismiss w2-text-button app-button'})
   ])
  ]);
 }
 return {guestProgressNotice,prepareGuestProgressReminder,dismissGuestProgressReminder};
}
