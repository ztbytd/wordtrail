import test from 'node:test';
import assert from 'node:assert/strict';
import {pronunciationText,usesContextPronunciation} from '../shared/pronunciation.mjs';
import {question} from '../shared/core.mjs';
import {createPracticePages} from '../client/pages/practice.mjs';
import {createWordPage} from '../client/pages/word.mjs';

test('heteronym audio uses the current question sentence for legacy and added sense IDs',()=>{
 for(const [id,word,cloze]of [
  ['lead','lead','This pipe contains ____ and must not carry drinking water.'],
  ['lead_sense_guide','lead','Please ____ the visitors to their seats.'],
  ['wind','wind','The strong ____ shook the trees.'],
  ['wind_sense_clock','wind','Turn the key to ____ the clock.'],
  ['minute_sense_tiny','minute','A microscope reveals each ____ detail.'],
  ['read','read','Yesterday I ____ that book.']
 ]){
  assert(usesContextPronunciation(word));
  assert.equal(pronunciationText({id,word,cloze,contexts:[{cloze:'Wrong sense ____.'}]}),cloze.replace('____',word));
 }
});

test('ordinary words retain isolated playback and missing or malformed contexts safely fall back',()=>{
 assert.equal(pronunciationText({word:'apple',contexts:[{cloze:'Eat the ____.'}]}),'apple');
 assert.equal(pronunciationText({word:'wind'}),'wind');
 assert.equal(pronunciationText({word:'wind',cloze:'Two ____ and ____ blanks.'}),'wind');
 assert.equal(pronunciationText({word:'wind',cloze:'No blank.',contexts:[{cloze:'Please ____ the watch.'}]}),'Please wind the watch.');
 assert.equal(pronunciationText(null),'');
});

function h(type,props,children){
 if(arguments.length===2&&(Array.isArray(props)||props===null||typeof props!=='object'||props.type))return {type,props:{},children:props};
 return {type,props:props??{},children};
}
function nodes(value){
 if(Array.isArray(value))return value.flatMap(nodes);
 return value&&typeof value==='object'?[value,...nodes(value.children)]:[];
}
function text(value){
 if(Array.isArray(value))return value.map(text).join('');
 return value&&typeof value==='object'?text(value.children):String(value??'');
}
function fixture({word='wind',id='wind_sense_clock',skill='listening'}={}){
 const w={id,entryId:id,word,pos:'v.',meaning:'给钟表等上发条',contexts:[{cloze:'Turn the key to ____ the clock.',translation:'转动钥匙给这个钟上发条。'}],distractors:['press','stamp','rest']};
 const C={words:{[id]:w,...Object.fromEntries(['press','stamp','rest'].map(x=>[x,{id:x,word:x,meaning:x,pos:'v.'}]))},aliases:{},books:[{id:'cet4',units:[]}]};
 const q=question(C,id,skill),calls=[],s={run:{id:'run',index:0,queue:[q],baseCount:1,kind:'review'},events:[],answer:'',checked:false,nearMiss:'',drafts:{},now:0};
 const noop=()=>{},ctx={C,h,s,say:(...args)=>calls.push(args),currentQ:{value:q},state:{value:{}},book:{value:C.books[0]},lessons:{value:[]},Field:'Field',icon:()=>null,
  button:(children,onClick,props={})=>h('button',{...props,onClick},children),primary:(children,onClick)=>h('button',{onClick},children),textButton:()=>null,
  sectionTitle:()=>null,dashboardHeader:()=>null,bookmarkButton:()=>null,guestProgressNotice:()=>null,advance:noop,exitRun:noop,go:noop,openHint:noop,openPopup:noop,openWord:noop,persistLocal:noop,resetQuestion:noop,submit:noop,createRun:noop,resume:noop};
 return {ctx,q,w,s,C,calls,pages:createPracticePages(ctx)};
}

test('listening page speaks the actual sentence at both speeds with question-audio evidence and a Chinese target',()=>{
 const x=fixture(),tree=x.pages.exercise(),flat=nodes(tree);
 flat.find(node=>node.props['aria-label']==='播放句子').props.onClick();
 flat.find(node=>node.props['aria-label']==='慢速播放').props.onClick();
 assert.deepEqual(x.calls,[['Turn the key to wind the clock.',1,true],['Turn the key to wind the clock.',.55,true]]);
 assert(text(tree).includes('听句子，选出对应的单词'));
 assert(text(tree).includes('给钟表等上发条'));
 assert(!text(tree).includes('Turn the key'));
 assert.equal(x.q.id,'wind_sense_clock|listening|0');
 assert.equal(x.q.answerValue,'@sense:wind_sense_clock');
});

test('ordinary listening still speaks a word without introducing a Chinese answer cue',()=>{
 const x=fixture({word:'clock',id:'clock'}),tree=x.pages.exercise();
 nodes(tree).find(node=>node.props['aria-label']==='播放单词').props.onClick();
 assert.deepEqual(x.calls,[['clock',1,true]]);
 assert(text(tree).includes('选择你听到的单词'));
 assert(!text(tree).includes('给钟表等上发条'));
});

test('meaning, preview and summary audio use the selected sense without recording listening evidence',()=>{
 const x=fixture({skill:'meaning'});
 nodes(x.pages.exercise()).find(node=>node.props['aria-label']==='朗读wind').props.onClick();
 nodes(x.pages.intro()).find(node=>node.props['aria-label']==='朗读wind').props.onClick();
 x.s.summary={run:{...x.s.run,bookId:'cet4'},stats:{valid:1,correct:1,corrected:0,skipped:0},result:{}};
 nodes(x.pages.summary()).find(node=>node.props['aria-label']==='朗读wind').props.onClick();
 assert.deepEqual(x.calls,[['Turn the key to wind the clock.'],['Turn the key to wind the clock.'],['Turn the key to wind the clock.']]);
});

test('word-sheet headline playback follows the opened sense, while example playback remains unchanged',()=>{
 const x=fixture(),old={...x.w,id:'wind',entryId:'wind',meaning:'风',contexts:[{cloze:'The strong ____ shook the trees.',translation:'强风摇动树木。'}]};
 x.C.words.wind=old;
 const page=createWordPage(x.ctx);
 nodes(page.wordSheet(x.w.id)).find(node=>node.props['aria-label']==='朗读单词').props.onClick();
 nodes(page.wordSheet('wind')).find(node=>node.props['aria-label']==='朗读单词').props.onClick();
 nodes(page.wordSheet(x.w.id)).find(node=>node.props['aria-label']==='朗读例句').props.onClick();
 assert.deepEqual(x.calls,[['Turn the key to wind the clock.'],['The strong wind shook the trees.'],['Turn the key to wind the clock.',.9]]);
});
