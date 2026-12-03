// Short, original feedback tones. All audio is generated locally, including offline.
const TONES={
 correct:[{frequency:523.25,at:0,duration:.14},{frequency:783.99,at:.09,duration:.18}],
 incorrect:[{frequency:349.23,at:0,duration:.14},{frequency:261.63,at:.08,duration:.15}]
};

export function createFeedbackAudio({AudioContext,enabled=()=>true}={}){
 let context=null,active=null,generation=0,destroyed=false;
 const retiring=new Set();
 const allowed=()=>{try{return !!enabled();}catch{return false;}};
 const disconnect=node=>{try{node.disconnect();}catch{}};

 function dispose(group){
  if(!group||group.disposed)return;
  group.disposed=true;retiring.delete(group);
  for(const note of group.notes){
   note.oscillator.onended=null;
   try{note.oscillator.stop();}catch{}
   disconnect(note.oscillator);disconnect(note.gain);
  }
  disconnect(group.master);
  if(active===group)active=null;
 }
 function finishNote(group,note){
  if(group.disposed||note.finished)return;
  note.finished=true;note.oscillator.onended=null;
  disconnect(note.oscillator);disconnect(note.gain);
  if(group.notes.every(value=>value.finished)){
   group.disposed=true;disconnect(group.master);retiring.delete(group);
   if(active===group)active=null;
  }
 }
 function retire(group){
  if(!group||group.disposed)return;
  if(context?.state!=='running'){dispose(group);return;}
  try{
   const now=context.currentTime;
   group.master.gain.cancelScheduledValues(now);
   group.master.gain.setValueAtTime(.18,now);
   group.master.gain.linearRampToValueAtTime(0,now+.008);
   retiring.add(group);
   for(const note of group.notes)if(!note.finished)note.oscillator.stop(now+.01);
  }catch{dispose(group);}
 }
 function stop(){
  generation++;
  // Keep at most one very short release tail during rapid repeated interactions.
  for(const group of [...retiring])dispose(group);
  const previous=active;active=null;retire(previous);
 }
 function schedule(ctx,tones){
  const group={master:null,notes:[],disposed:false};
  active=group;
  try{
   group.master=ctx.createGain();group.master.gain.setValueAtTime(.18,ctx.currentTime);
   group.master.connect(ctx.destination);
   const start=ctx.currentTime+.012;
   for(const tone of tones){
    const note={oscillator:ctx.createOscillator(),gain:ctx.createGain(),finished:false};
    group.notes.push(note);
    const at=start+tone.at,end=at+tone.duration;
    note.oscillator.type='sine';note.oscillator.frequency.setValueAtTime(tone.frequency,at);
    note.gain.gain.setValueAtTime(0,at);
    note.gain.gain.linearRampToValueAtTime(.4,at+.012);
    note.gain.gain.exponentialRampToValueAtTime(.0001,end-.008);
    note.gain.gain.linearRampToValueAtTime(0,end);
    note.oscillator.connect(note.gain);note.gain.connect(group.master);
    note.oscillator.onended=()=>finishNote(group,note);
    note.oscillator.start(at);note.oscillator.stop(end);
   }
   return true;
  }catch{dispose(group);return false;}
 }
 // The constructor and resume call run in the caller's user gesture, before any await.
 // Resolve false if the browser refuses audio; a lesson never waits for this promise.
 async function play(result){
  if(destroyed||(result!=='correct'&&result!=='incorrect'))return false;
  stop();const token=generation;
  if(!allowed()||typeof AudioContext!=='function')return false;
  try{
   if(!context||context.state==='closed')context=new AudioContext({latencyHint:'interactive'});
   const ctx=context;
   if(ctx.state!=='running')await ctx.resume();
   if(destroyed||token!==generation||ctx!==context||ctx.state!=='running'||!allowed())return false;
   return schedule(ctx,TONES[result]);
  }catch{return false;}
 }
 function destroy(){
  if(destroyed)return;
  destroyed=true;generation++;
  dispose(active);active=null;
  for(const group of [...retiring])dispose(group);
  const previous=context;context=null;
  try{const closed=previous?.close?.();closed?.catch?.(()=>{});}catch{}
 }
 return {play,stop,destroy};
}
