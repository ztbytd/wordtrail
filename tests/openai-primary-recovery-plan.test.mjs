import test from 'node:test';
import assert from 'node:assert/strict';
import {buildPrimaryRecoveryPlan} from '../scripts/plan-openai-primary-recovery.mjs';

const manifest={items:['a','b','c','d','e'].map(id=>({id,word:id}))};
test('saved drafts, raw responses and uncertain dispatches are never automatic regeneration candidates',()=>{
 const state={kind:'compact-openai-vocabulary',accepted:[{entry:{id:'a'}}],rejected:[{entry:{id:'b'}}],records:{1:{ids:['a','b'],status:'complete'},2:{ids:['c'],status:'failed',phase:'review',normalizedEntries:[{id:'c'}]},3:{ids:['d'],status:'failed',phase:'generate',generateRawResponse:{content:'partial paid output'}},4:{ids:['e'],status:'failed',phase:'generate'}}},before=JSON.stringify(state);
 const plan=buildPrimaryRecoveryPlan({manifest,states:{'0001':state}});
 assert.deepEqual(plan.items.map(row=>row.disposition),['accepted-draft','rejected-draft','review-dispatch-uncertain','saved-generation-raw','generate-dispatch-uncertain']);assert(plan.items.every(row=>!row.automaticGeneration));assert.equal(JSON.stringify(state),before);
});
test('only unstarted or queued inputs are safe for the original pinned resume',()=>{
 const plan=buildPrimaryRecoveryPlan({manifest,states:{'0001':{kind:'compact-openai-vocabulary',accepted:[],rejected:[],records:{1:{ids:['a'],status:'pending'},2:{ids:['b'],status:'failed'}}}}});
 assert.equal(plan.items[0].disposition,'queued-no-dispatch-evidence');assert.equal(plan.items[1].automaticGeneration,false);assert.equal(plan.items[2].disposition,'never-started');assert.equal(plan.counts.unsentInputs,4);
});
test('a master-complete chunk with missing outputs remains an explicit completeness gap',()=>{
 const plan=buildPrimaryRecoveryPlan({manifest,summary:{chunks:{'0001':{status:'complete',input:5}}},states:{'0001':{kind:'compact-openai-vocabulary',accepted:[{entry:{id:'a'}}],rejected:[],records:{1:{ids:['a'],status:'complete'},2:{ids:['b'],status:'failed',generateResponse:{entries:[]}}}}}});
 assert.equal(plan.counts.existingDraftOutputs,1);assert.equal(plan.counts.missingDraftOutputs,4);assert.equal(plan.counts.completedChunksWithGaps,1);assert.deepEqual(plan.warnings[0].missingOutputIds,['b','c','d','e']);
});
test('record identity conflicts block automatic regeneration and manifest mismatches reject the plan',()=>{
 const plan=buildPrimaryRecoveryPlan({manifest,states:{'0001':{kind:'compact-openai-vocabulary',records:{1:{ids:['outside'],status:'failed'}},accepted:[],rejected:[]}}});assert(plan.items.every(row=>row.disposition==='evidence-conflict'&&!row.automaticGeneration));
 assert.throws(()=>buildPrimaryRecoveryPlan({manifest,summary:{manifestHash:'incorrect'}}),/mismatch/);
});
test('a present state lock blocks recovery suggestions for in-progress records',()=>{
 const plan=buildPrimaryRecoveryPlan({manifest,states:{'0001':{locked:true,state:{kind:'compact-openai-vocabulary',records:{1:{ids:['a'],status:'pending',phase:'review',generateResponse:{entries:[]}}},accepted:[],rejected:[]}}}});
 assert(plan.items.every(row=>row.disposition==='active-or-locked-run'&&!row.automaticGeneration));
});
