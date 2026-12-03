import test from 'node:test';
import assert from 'node:assert/strict';
import {createProfilePage,calendarDateValue} from '../client/pages/profile.mjs';

function fixture(prefs={}){
 const h=(type,props,children)=>{if(children===undefined&&(props==null||typeof props!=='object'||Array.isArray(props))){children=props;props={};}return {type,props:props||{},children};};
 const button=(label,onClick,props={})=>h('Button',{...props,onClick},label);
 const state={value:{learned:new Set(),completed:{},runs:{},streak:0,xp:0,newWords:20,reviewLimit:100,examDate:'',theme:'system',...prefs}};
 const s={now:new Date(2026,11,4,12).getTime(),events:[],identity:null},saved=[],opened=[];let closed=0;
 const context={C:{books:[{id:'cet4',name:'四级'}],words:{}},Calendar:'Calendar',Stepper:'Stepper',book:{value:{id:'cet4',name:'四级'}},button,h,icon:name=>h('Icon',{name}),s,state,localAuth:false,openPopup:kind=>opened.push(kind),closePopup:()=>closed++,primary:(label,onClick)=>button(label,onClick),sectionTitle:title=>h('h2',title),textButton:button,weekStrip:()=>h('div'),setPreferences:patch=>{saved.push(patch);Object.assign(state.value,patch);}};
 return {...createProfilePage(context),s,state,saved,opened,get closed(){return closed;}};
}
function nodes(value){if(Array.isArray(value))return value.flatMap(nodes);if(!value||typeof value!=='object')return [];return [value,...nodes(typeof value.children==='function'?value.children():value.children)];}
const click=(value,label)=>{const node=nodes(value).find(n=>n.type==='Button'&&(n.props['aria-label']===label||n.children===label));assert(node,'button '+label);node.props.onClick();};

test('daily goals are editable rows and choosing a custom count only saves after confirmation',()=>{
 const x=fixture();click(x.profile(),'每日新词，20 个');assert.deepEqual(x.opened,['study-goal']);
 const stepper=nodes(x.studyGoalSheet()).find(n=>n.type==='Stepper');assert.equal(stepper.props.integer,true);assert.equal(stepper.props.min,1);assert.equal(stepper.props.max,200);
 stepper.props['onUpdate:modelValue']('37');assert.equal(x.saved.length,0);click(x.studyGoalSheet(),'保存');
 assert.deepEqual(x.saved,[{newWords:37,goal:15}]);assert.equal(x.closed,1);
 click(x.profile(),'每日新词，37 个');assert.equal(nodes(x.studyGoalSheet()).find(n=>n.type==='Stepper').props.modelValue,37);
});

test('review limits accept nonpreset integers and reject blank, fractional and out-of-range input',()=>{
 const x=fixture();click(x.profile(),'每日复习上限，100 个');
 for(const value of ['',0,-1,2.5,1001,Infinity]){nodes(x.studyGoalSheet()).find(n=>n.type==='Stepper').props['onUpdate:modelValue'](value);click(x.studyGoalSheet(),'保存');assert.equal(x.saved.length,0);assert(x.s.countSettingError);}
 nodes(x.studyGoalSheet()).find(n=>n.type==='Stepper').props['onUpdate:modelValue']('137');click(x.studyGoalSheet(),'保存');assert.deepEqual(x.saved,[{reviewLimit:137}]);
});

test('preset selection is transactional and a cancelled edit leaves current preferences intact',()=>{
 const x=fixture({newWords:37});click(x.profile(),'每日新词，37 个');click(x.studyGoalSheet(),'10 个');assert.equal(x.s.countSettingValue,10);assert.equal(x.state.value.newWords,37);assert.equal(x.saved.length,0);
 click(x.profile(),'每日新词，37 个');assert.equal(x.s.countSettingValue,37);
});

test('exam date uses the component calendar and commits a local calendar day without UTC shifting',()=>{
 const x=fixture({examDate:'2027-06-18'});assert(!nodes(x.profile()).some(n=>n.type==='input'&&n.props.type==='date'));
 click(x.profile(),'考试日期，2027-06-18');assert.equal(x.opened.at(-1),'exam-date');
 const calendar=nodes(x.examDateSheet()).find(n=>n.type==='Calendar');assert(calendar);assert.equal(calendar.props.poppable,false);assert.equal(calendar.props.switchMode,'year-month');assert.equal(calendarDateValue(calendar.props.defaultDate),'2027-06-18');assert.equal(x.saved.length,0);
 calendar.props.onConfirm(new Date(2028,1,29));assert.deepEqual(x.saved,[{examDate:'2028-02-29'}]);assert.equal(x.closed,1);
 click(x.profile(),'清除');assert.equal(x.state.value.examDate,'');
});

test('calendar date formatting handles invalid input and opening a past date does not save a replacement',()=>{
 assert.equal(calendarDateValue(null),'');assert.equal(calendarDateValue(new Date(NaN)),'');assert.equal(calendarDateValue(new Date(2027,0,1)),'2027-01-01');
 const x=fixture({examDate:'2020-01-01'});click(x.profile(),'考试日期，2020-01-01');assert.equal(calendarDateValue(nodes(x.examDateSheet()).find(n=>n.type==='Calendar').props.defaultDate),'2026-12-04');assert.equal(x.saved.length,0);
});
