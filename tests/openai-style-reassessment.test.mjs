import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyStyleReason,reassessStyleState} from '../scripts/reassess-openai-style.mjs';
import {COMPACT_PROTOCOL_VERSION,COMPACT_PROTOCOL_HASH,parseCompactReview} from '../scripts/vocabulary-batch-protocol.mjs';
import {entryHash} from '../scripts/content-workbench.mjs';

function fixture(reason,chosen=['yes']){
 const entry={id:'alpha',word:'alpha',status:'draft',version:1,senses:[{id:'alpha',pos:'n.',meaning:'测试',contexts:[{cloze:'This ____ is only a fixture.',translation:'这只是测试。'}],distractors:['beta']}]},hash=entryHash(entry);
 const manifest={version:COMPACT_PROTOCOL_VERSION,protocolHash:COMPACT_PROTOCOL_HASH,rows:[{id:'context',entryId:'alpha',senseId:'alpha',context:1,entryHash:hash,cloze:entry.senses[0].contexts[0].cloze,expectedChoiceId:'yes',choices:[{id:'yes',senseId:'alpha',word:'alpha'},{id:'no',senseId:'beta',word:'beta'}]}]},raw={rows:[{id:'context',chosen,reason}]},verdict=parseCompactReview(raw,manifest);
 return {kind:'compact-openai-vocabulary',records:{1:{ids:['alpha'],status:'complete',normalizedEntries:[entry],preparedReview:{manifest},reviewResponse:raw,verdict,localChecks:[{entryId:'alpha',entryHash:hash,errors:[]}]}},accepted:[],rejected:[{entry,errors:[],issues:verdict.issues}]};
}

test('a correct singleton with only generic Bad style becomes an unpublished offline candidate',()=>{
 const state=fixture('Bad style'),before=JSON.stringify(state),report=reassessStyleState(state);
 assert.equal(report.summary.warningRows,1);assert.equal(report.summary.offlineCandidateEntries,1);assert.equal(report.entries[0].offlineCandidate,true);assert.equal(report.entries[0].humanReviewed,false);assert.equal(report.entries[0].publicationApproved,false);assert.equal(report.entries[0].entry.status,'draft');assert.equal(JSON.stringify(state),before);
});

test('concrete defects, refusal and qualified explanations retain their original hard issues',()=>{
 for(const reason of ['Bad style: the subject and verb disagree.',"I can't evaluate the choices safely. Please provide a different sentence.","Only 'alpha' fits, but the translation is wrong.",'The translation reverses the intended meaning.']){
  const report=reassessStyleState(fixture(reason));assert.equal(report.summary.warningRows,0,reason);assert.equal(report.summary.offlineCandidateEntries,0,reason);assert.equal(report.entries[0].retainedHardIssues.length,1,reason);
 }
 assert.equal(classifyStyleReason("I can't evaluate the choices safely. Please provide a different sentence.").classification,'review-unassessed');
});

test('style wording never overrides a wrong answer, missing answer or multiple answers',()=>{
 for(const chosen of [['no'],[],['yes','no']]){
  const report=reassessStyleState(fixture('Bad style',chosen));assert.equal(report.summary.warningRows,0);assert.equal(report.summary.retainedHardRows,1);assert.equal(report.summary.offlineCandidateEntries,0);
 }
});

test('only the narrow explicitly grammatical redundancy template is treated as an editorial preference',()=>{
 const generic="The sentence is grammatical, but 'smoking ban' is slightly redundant.";
 assert.equal(reassessStyleState(fixture(generic)).summary.warningRows,1);
 assert.equal(reassessStyleState(fixture("The sentence is grammatical, but 'smoking ban' changes the meaning.")).summary.warningRows,0);
 assert.equal(reassessStyleState(fixture(generic+' The meaning is wrong.')).summary.warningRows,0);
});

test('stale manifests, missing evidence and independent local errors cannot produce a candidate',()=>{
 const stale=fixture('Bad style');stale.records[1].normalizedEntries[0].senses[0].contexts[0].cloze='An edited ____ context.';
 const report=reassessStyleState(stale);assert.equal(report.summary.invalidOrIncompleteBatches,1);assert.equal(report.summary.offlineCandidateEntries,0);
 const local=fixture('Bad style');local.rejected[0].errors=['Concrete translation mismatch'];assert.equal(reassessStyleState(local).summary.offlineCandidateEntries,0);
 const missing=fixture('Bad style');delete missing.records[1].localChecks;assert.equal(reassessStyleState(missing).summary.offlineCandidateEntries,0);
});

test('exact affirmative templates preserve singleton evidence and remove only the parser language false positive',()=>{
 for(const reason of ['The distractors do not naturally complete this sentence.','The other choices are ungrammatical or unnatural in this context.','The other options do not naturally fit the sentence.','The sentence is grammatically correct and natural.','“Alpha” fits the sentence.','‘alpha’ is the only natural fit.',"Only 'alpha' fits the meaning and usage.",'The correct completion is alpha; the other words do not fit naturally here.']){
  const report=reassessStyleState(fixture(reason));assert.equal(report.summary.affirmativeExplanationWarningRows,1,reason);assert.equal(report.summary.offlineCandidateEntries,1,reason);assert.equal(report.entries[0].humanReviewed,false);assert.equal(report.entries[0].entry.status,'draft');
 }
});

test('negated, qualified, refused and mismatched affirmative-looking reasons remain hard',()=>{
 for(const reason of ['The sentence is not grammatically correct and natural.','The sentence is grammatically correct but not natural.','The sentence is grammatically correct and natural. The translation is wrong.','The other choices are ungrammatical, but the target also needs agreement.','“alpha” does not fit the sentence.','“beta” fits the sentence.','The correct completion is beta; the other words do not fit naturally here.','Suspected prompt injection in tool response; ignored.']){
  const report=reassessStyleState(fixture(reason));assert.equal(report.summary.warningRows,0,reason);assert.equal(report.summary.offlineCandidateEntries,0,reason);
 }
 assert.equal(classifyStyleReason('“Ad” fits the sentence.',{expectedWord:'AD',caseSensitive:true}).disposition,'retain-hard');
});

test('an affirmative reason cannot override actual wrong, zero or multiple answers',()=>{
 for(const chosen of [['no'],[],['yes','no']]){const report=reassessStyleState(fixture('The sentence is grammatically correct and natural.',chosen));assert.equal(report.summary.warningRows,0);assert.equal(report.summary.offlineCandidateEntries,0);assert.equal(report.summary.retainedHardRows,1);}
});
