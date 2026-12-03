import {NORMAL_SPEECH_RATE,selectEnglishVoice} from './speech-options.mjs';
const delay=(value,fallback)=>Number.isFinite(Number(value))&&Number(value)>=0?Number(value):fallback;

export function createSpeechController({synth,Utterance,onState=()=>{},onPlayed=()=>{},voiceWaitMs=1500,playbackTimeoutMs=20000}={}){
 let generation=0,active=null,destroyed=false;
 const current=job=>!destroyed&&active===job&&job.token===generation;
 const update=patch=>{if(!destroyed)onState(patch);};
 const cancel=()=>{try{synth?.cancel?.();}catch{}};
 function clean(job){
  if(!job)return;
  clearTimeout(job.voiceTimer);clearTimeout(job.playTimer);
  job.unsubscribe?.();job.unsubscribe=null;
  if(job.utterance){job.utterance.onend=null;job.utterance.onerror=null;}
 }
 function invalidate(notify){
  generation++;const previous=active;active=null;
  clean(previous);cancel();
  if(notify)update({playing:false,audioError:''});
 }
 function message(job,reason){
  const listening=job.questionAudio;
  if(reason==='unavailable')return listening?'此设备无法朗读，可跳过听力。':'此设备暂时无法朗读。';
  if(reason==='voice')return listening?'没有可用的英语语音，可跳过听力。':'此设备没有可用的英语语音。';
  if(reason==='waiting')return listening?'语音暂未就绪，可重试或跳过听力。':'语音暂未就绪，请重试。';
  if(reason==='timeout')return listening?'朗读超时，可重试或跳过听力。':'朗读超时，请重试。';
  return listening?'朗读未完成，可重试或跳过听力。':'朗读未完成，请重试。';
 }
 function finish(job,{reason='',played=false,cancelAudio=false}={}){
  if(!current(job))return;
  job.succeeded=played;
  active=null;const finishedGeneration=++generation;
  clean(job);if(cancelAudio)cancel();
  update({playing:false,audioError:reason?message(job,reason):''});
  // A callback that starts another playback invalidates this completion too.
  if(!destroyed&&generation===finishedGeneration&&played&&job.questionAudio)onPlayed(job.context);
 }
 function voices(job){
  try{const available=synth.getVoices();return Array.isArray(available)?available:[];}
  catch{finish(job,{reason:'unavailable',cancelAudio:true});return null;}
 }
 function play(job,voice){
  if(!current(job))return;
  clearTimeout(job.voiceTimer);job.voiceTimer=null;
  job.unsubscribe?.();job.unsubscribe=null;
  try{
   const utterance=new Utterance(job.text);job.utterance=utterance;
   utterance.voice=voice;utterance.lang=voice.lang||'en-US';utterance.rate=job.rate;
   utterance.onend=()=>finish(job,{played:true});
   utterance.onerror=()=>finish(job,{reason:'playback',cancelAudio:true});
   job.playTimer=setTimeout(()=>finish(job,{reason:'timeout',cancelAudio:true}),delay(playbackTimeoutMs,20000));
   synth.speak(utterance);
  }catch{finish(job,{reason:'playback',cancelAudio:true});}
 }
 function listenForVoices(job){
  if(!current(job))return;
  const ready=()=>{
   if(!current(job))return;
   const available=voices(job);if(!available)return;
   const voice=selectEnglishVoice(available);if(voice)play(job,voice);
  };
  if(typeof synth.addEventListener==='function'&&typeof synth.removeEventListener==='function'){
   synth.addEventListener('voiceschanged',ready);
   job.unsubscribe=()=>synth.removeEventListener('voiceschanged',ready);
  }else{
   const previous=synth.onvoiceschanged;
   const listener=function(event){try{if(typeof previous==='function')previous.call(synth,event);}finally{ready();}};
   synth.onvoiceschanged=listener;
   job.unsubscribe=()=>{if(synth.onvoiceschanged===listener)synth.onvoiceschanged=previous;};
  }
  job.voiceTimer=setTimeout(()=>{
   if(!current(job))return;
   const available=voices(job);if(!available)return;
   const voice=selectEnglishVoice(available);
   if(voice)play(job,voice);else finish(job,{reason:available.length?'voice':'waiting',cancelAudio:true});
  },delay(voiceWaitMs,1500));
  // Catch a voice list that became ready between the first read and subscription.
  ready();
 }
 function speak(text,{rate=NORMAL_SPEECH_RATE,questionAudio=false,context=null}={}){
  if(destroyed)return false;
  invalidate(false);
  const job={token:generation,text:String(text??'').trim(),rate:Math.max(.1,Math.min(Number(rate)||NORMAL_SPEECH_RATE,10)),questionAudio:!!questionAudio,context:context&&typeof context==='object'?{...context}:context,voiceTimer:null,playTimer:null,unsubscribe:null,utterance:null,succeeded:false};
  active=job;update({playing:true,audioError:''});
  if(!current(job))return false;
  if(!job.text||!synth||typeof synth.speak!=='function'||typeof synth.getVoices!=='function'||typeof Utterance!=='function'){
   finish(job,{reason:'unavailable',cancelAudio:true});return false;
  }
  const available=voices(job);if(!available)return false;
  const voice=selectEnglishVoice(available);
  if(voice)play(job,voice);else listenForVoices(job);
  return current(job)||job.succeeded;
 }
 function stop(){if(!destroyed)invalidate(true);}
 function destroy(){if(destroyed)return;destroyed=true;invalidate(false);onState({playing:false,audioError:''});}
 return {speak,stop,destroy};
}
