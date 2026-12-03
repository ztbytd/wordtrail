/* App-only SpeechSynthesis adapter. Native messages are allowed only on the trusted main frame. */
(() => {
  'use strict';
  if (window.top !== window || !window.WordtrailNative || window.__wordtrailSpeechBridge) return;
  const transport = window.WordtrailNative;
  const listeners = new Map();
  const page = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let sequence = 0, active = null, available = [], lastVoiceRequest = -Infinity;

  function dispatch(target, type, details = {}) {
    const event = Object.assign({type, target, currentTarget: target}, details);
    const callback = target['on' + type];
    if (typeof callback === 'function') { try { callback.call(target, event); } catch (error) { report(error); } }
    if (target === synth) for (const listener of [...(listeners.get(type) || [])]) {
      try { typeof listener === 'function' ? listener.call(target, event) : listener.handleEvent(event); }
      catch (error) { report(error); }
    }
  }
  function report(error) { if (typeof window.reportError === 'function') window.reportError(error); }
  function send(value) { transport.postMessage(JSON.stringify(value)); }
  function stop(notify = true) {
    const job = active;
    active = null;
    try { send({type: 'cancel'}); } catch (_) { }
    if (job && notify) dispatch(job.utterance, 'error', {utterance: job.utterance, error: 'canceled'});
  }
  function fail(job, error) {
    if (active !== job) return;
    active = null;
    dispatch(job.utterance, 'error', {utterance: job.utterance, error});
  }
  class Utterance {
    constructor(text = '') {
      this.text = String(text);
      this.lang = 'en-US'; this.voice = null; this.rate = 1; this.pitch = 1; this.volume = 1;
      this.onstart = null; this.onend = null; this.onerror = null;
    }
  }
  const synth = {
    __wordtrailNative: true,
    onvoiceschanged: null,
    get speaking() { return !!active?.started; },
    get pending() { return !!active && !active.started; },
    get paused() { return false; },
    getVoices() {
      // Recheck after returning from system voice settings; initialization also pushes a fresh list.
      if (Date.now() - lastVoiceRequest >= 500) {
        lastVoiceRequest = Date.now();
        try { send({type: 'voices'}); } catch (_) { }
      }
      return available.slice();
    },
    addEventListener(type, listener) {
      if (!listener) return;
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    cancel() { stop(); },
    speak(utterance) {
      if (!utterance || typeof utterance.text !== 'string') throw new TypeError('A speech utterance is required');
      stop();
      const job = {id: 'wt-' + page + '-' + (++sequence), utterance, started: false};
      active = job;
      const text = utterance.text.trim();
      const voice = available.find(candidate => candidate.voiceURI === utterance.voice?.voiceURI) || available[0];
      if (!text || text.length > 2000 || !voice) { fail(job, !voice ? 'voice-unavailable' : 'invalid-text'); return; }
      const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
      try {
        send({type: 'speak', id: job.id, text, voice: voice.voiceURI,
          rate: Math.max(.5, Math.min(1.5, finite(utterance.rate, 1))),
          pitch: Math.max(.5, Math.min(2, finite(utterance.pitch, 1))),
          volume: Math.max(0, Math.min(1, finite(utterance.volume, 1)))});
      } catch (_) { fail(job, 'synthesis-failed'); }
    }
  };
  transport.onmessage = event => {
    let message;
    try { message = JSON.parse(event.data); } catch (_) { return; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'voices') {
      const next = Array.isArray(message.voices) ? message.voices.filter(voice =>
        voice && typeof voice.voiceURI === 'string' && /^en(?:[-_]|$)/i.test(voice.lang || '')
      ).map(voice => Object.freeze({voiceURI: voice.voiceURI, name: String(voice.name || voice.voiceURI),
        lang: String(voice.lang), localService: !!voice.localService, default: !!voice.default,
        quality: Number.isFinite(voice.quality) ? Math.max(0, Math.min(500, voice.quality)) : 0,
        latency: Number.isFinite(voice.latency) ? Math.max(0, Math.min(500, voice.latency)) : 0})) : [];
      if (JSON.stringify(next) !== JSON.stringify(available)) { available = next; dispatch(synth, 'voiceschanged'); }
      return;
    }
    const job = active;
    if (!job || message.id !== job.id) return;
    if (message.type === 'start' && !job.started) {
      job.started = true;
      dispatch(job.utterance, 'start', {utterance: job.utterance});
    } else if (message.type === 'end') {
      if (!job.started) { fail(job, 'not-started'); return; }
      active = null;
      dispatch(job.utterance, 'end', {utterance: job.utterance});
    } else if (message.type === 'error') fail(job, String(message.error || 'synthesis-failed'));
  };
  Object.defineProperty(window, 'SpeechSynthesisUtterance', {configurable: true, value: Utterance});
  Object.defineProperty(window, 'speechSynthesis', {configurable: true, value: synth});
  Object.defineProperty(window, '__wordtrailSpeechBridge', {value: true});
  synth.getVoices();
})();
