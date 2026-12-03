export const NORMAL_SPEECH_RATE=1;
export const SLOW_SPEECH_RATE=.55;

const language=voice=>String(voice?.lang||'').toLowerCase().replaceAll('_','-');
const localeRank=voice=>/^en-us(?:-|$)/.test(language(voice))?3:/^en-gb(?:-|$)/.test(language(voice))?2:language(voice)==='en'?1:0;
const quality=voice=>Number.isFinite(voice?.quality)?voice.quality:0;
const naturalRank=voice=>{
 const name=String(voice?.name||'');
 if(/\b(natural|neural|enhanced|premium|wavenet|studio|journey)\b/i.test(name))return 2;
 return /\bgoogle\b.*\benglish\b/i.test(name)?1:0;
};
const identity=voice=>[language(voice),String(voice?.name||''),String(voice?.voiceURI||'')].join('\0');

// Voice enumeration order is device-dependent. Prefer standard English and
// engine-reported quality, then natural voices, with a stable final tie-break.
// Keep the actual SpeechSynthesisVoice instance returned by the engine.
export function selectEnglishVoice(voices){
 if(!Array.isArray(voices))return undefined;
 return voices.filter(voice=>/^en(?:-|$)/.test(language(voice))).sort((a,b)=>{
  const ranked=localeRank(b)-localeRank(a)||quality(b)-quality(a)||naturalRank(b)-naturalRank(a)||Number(!!b.default)-Number(!!a.default);
  if(ranked)return ranked;
  const left=identity(a),right=identity(b);
  return left<right?-1:left>right?1:0;
 })[0];
}
