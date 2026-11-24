function copyContext(context){
 if(context===undefined||context===null)return null;
 try{return JSON.parse(JSON.stringify(context));}catch{return null;}
}
const appState=(view,popup='',context=null)=>({wordtrail:true,view:typeof view==='string'?view:'home',popup:typeof popup==='string'?popup:'',context:copyContext(context)});

export function createNavigation({host,read,apply}){
 let listening=false,destroyed=false,pendingPopupBack=false;
 const history=host?.history;
 const current=()=>read?.()||{view:'home',popup:'',context:null};
 function onPopstate(event){
  if(destroyed)return;
  pendingPopupBack=false;
  if(event?.state?.wordtrail===true)apply(appState(event.state.view,event.state.popup,event.state.context),{fromHistory:true});
 }
 function listen(){
  if(!listening&&typeof host?.addEventListener==='function'){
   host.addEventListener('popstate',onPopstate);listening=true;
  }
 }
 function commit(state,replace){
  if(destroyed)return null;
  listen();
  // History can be unavailable in a restricted webview; page navigation still works.
  try{history?.[replace?'replaceState':'pushState']?.(state,'');}catch{}
  apply(state,{fromHistory:false});return state;
 }
 function init(view){
  if(destroyed)return null;
  pendingPopupBack=false;
  const state=current();return commit(appState(view??state.view,'',state.context),true);
 }
 function go(view,{replace=false,context}={}){
  if(destroyed)return null;
  const state=current(),target=appState(view,'',context===undefined?state.context:context);
  return commit(target,replace||!!state.popup||(state.view===view&&!state.popup));
 }
 function openPopup(kind,context){
  if(destroyed)return null;
  if(!kind)return closePopup();
  const state=current();
  return commit(appState(state.view,kind,context===undefined?state.context:context),!!state.popup);
 }
 function closePopup(){
  if(destroyed)return null;
  const saved=history?.state;
  if(saved?.wordtrail===true&&saved.popup&&typeof history?.back==='function'){
   if(pendingPopupBack)return null;
   pendingPopupBack=true;
   try{history.back();return null;}catch{pendingPopupBack=false;}
  }
  const state=current(),target=appState(state.view,'',state.context);
  apply(target,{fromHistory:false});return target;
 }
 function destroy(){
  if(destroyed)return;
  destroyed=true;pendingPopupBack=false;
  if(listening)host.removeEventListener?.('popstate',onPopstate);
  listening=false;
 }
 return {init,go,openPopup,closePopup,destroy};
}
