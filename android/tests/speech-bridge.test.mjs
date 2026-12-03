import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createSpeechController} from '../../client/audio.mjs';

const source = fs.readFileSync(new URL('../app/src/main/assets/speech-bridge.js', import.meta.url), 'utf8');
const english = {voiceURI: 'english-local', name: 'English', lang: 'en-US', localService: true, default: true};

function fixture({frame = false, bridge = true} = {}) {
  const messages = [];
  const window = {Date, Math, ...(bridge ? {WordtrailNative: {postMessage: value => messages.push(JSON.parse(value))}} : {})};
  window.window = window;
  window.top = frame ? {} : window;
  const context = vm.createContext(window);
  vm.runInContext(source, context);
  return {window, messages, synth: window.speechSynthesis,
    deliver: value => window.WordtrailNative.onmessage({data: JSON.stringify(value)}),
    voices: list => window.WordtrailNative.onmessage({data: JSON.stringify({type: 'voices', voices: list})}),
    speakRequest: () => messages.filter(message => message.type === 'speak').at(-1),
    reloadShim: () => vm.runInContext(source, context)};
}

test('the bridge is installed before app code, once, and never inside a child frame', () => {
  const x = fixture();
  assert.equal(x.synth.__wordtrailNative, true);
  assert.equal(x.messages[0].type, 'voices');
  const synth = x.synth;
  x.reloadShim();
  assert.equal(x.window.speechSynthesis, synth);
  assert.equal(x.messages.length, 1);
  assert.equal(fixture({frame: true}).synth, undefined);
  assert.equal(fixture({bridge: false}).synth, undefined);
});

test('voiceschanged publishes English voices only, returns a copy, and supports removing listeners', () => {
  const x = fixture();
  let listenerCalls = 0, propertyCalls = 0;
  const listener = () => listenerCalls++;
  x.synth.addEventListener('voiceschanged', listener);
  x.synth.onvoiceschanged = () => propertyCalls++;
  x.voices([{voiceURI: 'zh', name: 'Chinese', lang: 'zh-CN'}, english]);
  assert.equal(listenerCalls, 1);
  assert.equal(propertyCalls, 1);
  assert.equal(x.synth.getVoices().length, 1);
  const voices = x.synth.getVoices();
  voices.length = 0;
  assert.equal(x.synth.getVoices().length, 1);
  x.voices([english]);
  assert.equal(listenerCalls, 1);
  x.synth.removeEventListener('voiceschanged', listener);
  x.voices([]);
  assert.equal(listenerCalls, 1);
  assert.equal(propertyCalls, 2);
});

test('native initialization can supply a voice after the real controller starts waiting', t => {
  const x = fixture();
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    voiceWaitMs: 1000, playbackTimeoutMs: 1000});
  t.after(() => controller.destroy());
  controller.speak('Please choose a word.');
  assert.equal(x.speakRequest(), undefined);
  x.voices([english]);
  assert.equal(x.speakRequest().text, 'Please choose a word.');
  assert.equal(x.synth.pending, true);
});

test('only actual native start then completion marks real listening audio as played', t => {
  const x = fixture();
  x.voices([english]);
  const played = [], states = [];
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    onPlayed: value => played.push(value), onState: value => states.push(value)});
  t.after(() => controller.destroy());
  controller.speak('This is the correct word.', {questionAudio: true, context: {runId: 'one', index: 3}});
  const request = x.speakRequest();
  assert.equal(request.voice, english.voiceURI);
  assert.equal(played.length, 0);
  x.deliver({type: 'start', id: request.id});
  assert.equal(x.synth.speaking, true);
  assert.equal(x.synth.pending, false);
  assert.equal(played.length, 0);
  x.deliver({type: 'end', id: request.id});
  assert.deepEqual(played, [{runId: 'one', index: 3}]);
  assert.equal(x.synth.speaking, false);
  assert.equal(states.at(-1).playing, false);
  x.deliver({type: 'end', id: request.id});
  assert.equal(played.length, 1);
});

test('cancel and late callbacks from an old word never mark the new question as played', t => {
  const x = fixture();
  x.voices([english]);
  const played = [];
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    onPlayed: value => played.push(value)});
  t.after(() => controller.destroy());
  controller.speak('First word.', {questionAudio: true, context: {index: 0}});
  const first = x.speakRequest();
  x.deliver({type: 'start', id: first.id});
  controller.speak('Second word.', {questionAudio: true, context: {index: 1}});
  const second = x.speakRequest();
  assert.notEqual(first.id, second.id);
  x.deliver({type: 'end', id: first.id});
  x.deliver({type: 'error', id: first.id, error: 'canceled'});
  assert.equal(played.length, 0);
  x.deliver({type: 'start', id: second.id});
  controller.stop();
  x.deliver({type: 'end', id: second.id});
  assert.equal(played.length, 0);
  assert.equal(x.synth.speaking, false);
});

test('native error or completion without start remains failed listening, never success', t => {
  const x = fixture();
  x.voices([english]);
  const played = [], states = [];
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    onPlayed: value => played.push(value), onState: value => states.push(value)});
  t.after(() => controller.destroy());
  controller.speak('First.', {questionAudio: true});
  x.deliver({type: 'end', id: x.speakRequest().id});
  assert.equal(played.length, 0);
  assert.match(states.at(-1).audioError, /朗读未完成/);
  controller.speak('Second.', {questionAudio: true});
  x.deliver({type: 'start', id: x.speakRequest().id});
  x.deliver({type: 'error', id: x.speakRequest().id, error: 'synthesis-failed'});
  assert.equal(played.length, 0);
  assert.match(states.at(-1).audioError, /朗读未完成/);
});

test('rate, pitch, volume and text are bounded before sending native requests', () => {
  const x = fixture();
  x.voices([english]);
  const utterance = new x.window.SpeechSynthesisUtterance('  A word.  ');
  utterance.rate = 100; utterance.pitch = -10; utterance.volume = 100;
  x.synth.speak(utterance);
  const request = x.speakRequest();
  assert.equal(request.text, 'A word.');
  assert.equal(request.rate, 1.5);
  assert.equal(request.pitch, .5);
  assert.equal(request.volume, 1);
  const oversized = new x.window.SpeechSynthesisUtterance('x'.repeat(2001));
  let error = '';
  oversized.onerror = event => { error = event.error; };
  x.synth.speak(oversized);
  assert.equal(error, 'invalid-text');
  assert.equal(x.speakRequest(), request);
  assert.equal(x.synth.pending, false);
});

test('invalid native messages cannot complete speech and missing English voices cannot start it', () => {
  const x = fixture();
  x.window.WordtrailNative.onmessage({data: 'broken'});
  x.deliver(null);
  const utterance = new x.window.SpeechSynthesisUtterance('A word.');
  let ended = 0, failed = '';
  utterance.onend = () => ended++;
  utterance.onerror = event => { failed = event.error; };
  x.synth.speak(utterance);
  assert.equal(failed, 'voice-unavailable');
  assert.equal(x.speakRequest(), undefined);
  x.deliver({type: 'end', id: 'unrelated'});
  assert.equal(ended, 0);
});

test('Android voice quality survives the bridge and a metadata update refreshes the list once', () => {
  const x = fixture();
  let changes = 0;
  x.synth.addEventListener('voiceschanged', () => changes++);
  x.voices([{...english, quality: 200, latency: 100}]);
  const first = x.synth.getVoices()[0];
  assert.equal(first.quality, 200);
  assert.equal(first.latency, 100);
  x.voices([{...english, quality: 500, latency: 300}]);
  assert.equal(changes, 2);
  assert.equal(x.synth.getVoices()[0].quality, 500);
  x.voices([{...english, quality: 500, latency: 300}]);
  assert.equal(changes, 2);
});

test('normal, slow and normal again retain distinct rates and the same voice through the real controller', t => {
  const x = fixture();
  x.voices([{...english, quality: 500}]);
  const played = [];
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    onPlayed: value => played.push(value)});
  t.after(() => controller.destroy());
  const ids = new Set();
  for (const rate of [1, .55, 1]) {
    controller.speak('Please review this word.', {rate, questionAudio: true, context: {rate}});
    const request = x.speakRequest();
    assert.equal(request.rate, rate);
    assert.equal(request.voice, english.voiceURI);
    ids.add(request.id);
    x.deliver({type: 'start', id: request.id});
    x.deliver({type: 'end', id: request.id});
  }
  assert.equal(ids.size, 3);
  assert.deepEqual(played.map(value => value.rate), [1, .55, 1]);
});

test('a native engine rate error cannot count as completed listening or overwrite a later playback', t => {
  const x = fixture();
  x.voices([english]);
  const states = [], played = [];
  const controller = createSpeechController({synth: x.synth, Utterance: x.window.SpeechSynthesisUtterance,
    onState: value => states.push(value), onPlayed: value => played.push(value)});
  t.after(() => controller.destroy());
  controller.speak('First word.', {rate: .55, questionAudio: true});
  const failed = x.speakRequest();
  x.deliver({type: 'error', id: failed.id, error: 'rate-unavailable'});
  assert.equal(played.length, 0);
  assert.equal(states.at(-1).playing, false);
  assert.match(states.at(-1).audioError, /朗读未完成/);
  controller.speak('Next word.', {rate: 1, questionAudio: true});
  const next = x.speakRequest();
  x.deliver({type: 'start', id: next.id});
  x.deliver({type: 'end', id: failed.id});
  assert.equal(played.length, 0);
  x.deliver({type: 'end', id: next.id});
  assert.equal(played.length, 1);
});
