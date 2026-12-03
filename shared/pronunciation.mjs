// A context cue for heteronyms, not a phoneme override. Browser voices may still
// choose a different pronunciation; the displayed IPA remains authoritative.
const CONTEXT_WORDS=new Set([
 'abuse','abstract','accent','address','advocate','affect','alternate','appropriate',
 'associate','attribute','axes','bass','bow','buffet','close','compact','compound',
 'conduct','confine','conflict','console','construct','content','contest','contract',
 'contrast','converse','convert','convict','coordinate','decrease','defect','deliberate',
 'desert','digest','discharge','discount','dove','duplicate','elaborate','entrance',
 'estimate','excuse','export','extract','frequent','graduate','house','import',
 'incense','incline','increase','insult','intimate','invalid','lead','learned','live',
 'minute','moderate','mouth','object','perfect','permit','polish','present','proceeds',
 'produce','progress','project','protest','read','rebel','record','recount','refill',
 'refund','refuse','reject','relay','research','resume','retake','row','second',
 'segment','separate','sow','subject','subordinate','suspect','survey','tear',
 'transfer','transport','underestimate','upset','use','wind','wound'
]);

export function usesContextPronunciation(word){
 return typeof word==='string'&&CONTEXT_WORDS.has(word.trim().toLowerCase());
}

/** Use the actual question/sense sentence, never a sentence from another sense. */
export function pronunciationText(item){
 const word=typeof item?.word==='string'?item.word:'';
 if(!usesContextPronunciation(word))return word;
 const candidates=[item.cloze,...(Array.isArray(item.contexts)?item.contexts.map(row=>row?.cloze):[])];
 for(const cloze of candidates)if(typeof cloze==='string'&&(cloze.match(/_{2,}/g)||[]).length===1){
  return cloze.replace(/_{2,}/,()=>word);
 }
 return word;
}
