package com.wordtrail.app;

import android.content.Context;
import android.media.AudioAttributes;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import androidx.webkit.JavaScriptReplyProxy;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/** App-only SpeechSynthesis transport. The Activity enforces origin and main-frame checks. */
public final class SpeechBridge {
    private static final int MAX_MESSAGE = 8192;
    private static final int MAX_TEXT = 2000;
    private static final String DEFAULT_ENGLISH = "wordtrail-default-en-US";
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Map<String, Voice> voices = new LinkedHashMap<>();
    private final TextToSpeech engine;
    private JavaScriptReplyProxy voiceSubscriber;
    private boolean ready;
    private boolean closed;
    private long sequence;
    private Job active;

    private static final class Job {
        final String requestId;
        final String engineId;
        final JavaScriptReplyProxy reply;
        boolean started;
        Job(String requestId, String engineId, JavaScriptReplyProxy reply) {
            this.requestId = requestId;
            this.engineId = engineId;
            this.reply = reply;
        }
    }

    public SpeechBridge(Context context) {
        // Post init even for engines which invoke their callback synchronously.
        engine = new TextToSpeech(context.getApplicationContext(),
                status -> main.post(() -> initialize(status)));
    }

    private void initialize(int status) {
        if (closed) return;
        ready = status == TextToSpeech.SUCCESS;
        if (ready) {
            engine.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { main.post(() -> started(id)); }
                @Override public void onDone(String id) { main.post(() -> finished(id)); }
                @Override public void onError(String id) { main.post(() -> failed(id, "synthesis-failed")); }
                @Override public void onError(String id, int code) { main.post(() -> failed(id, "synthesis-failed")); }
                @Override public void onStop(String id, boolean interrupted) { main.post(() -> failed(id, "canceled")); }
            });
        }
        refreshVoices();
        sendVoices(voiceSubscriber);
    }

    /** Called only after the host has checked the HTTPS origin and isMainFrame. */
    public void onMessage(String payload, JavaScriptReplyProxy reply) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(() -> onMessage(payload, reply));
            return;
        }
        if (closed || payload == null || payload.length() > MAX_MESSAGE) return;
        try {
            JSONObject message = new JSONObject(payload);
            String type = message.optString("type");
            if ("voices".equals(type)) {
                voiceSubscriber = reply;
                refreshVoices();
                sendVoices(reply);
            } else if ("cancel".equals(type)) {
                cancel();
            } else if ("speak".equals(type)) {
                speak(message, reply);
            }
        } catch (JSONException ignored) {
            // Malformed page messages neither start audio nor alter an active job.
        }
    }

    private void refreshVoices() {
        voices.clear();
        if (!ready || closed) return;
        try {
            Set<Voice> available = engine.getVoices();
            List<Voice> english = new ArrayList<>();
            if (available != null) for (Voice voice : available) {
                if (voice != null && voice.getLocale() != null
                        && "en".equalsIgnoreCase(voice.getLocale().getLanguage())
                        && (voice.getFeatures() == null || !voice.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED))) english.add(voice);
            }
            english.sort(Comparator.comparingInt((Voice voice) -> englishLocalePriority(voice.getLocale()))
                    .thenComparing(Comparator.comparingInt(Voice::getQuality).reversed())
                    .thenComparing(Voice::isNetworkConnectionRequired)
                    .thenComparingInt(Voice::getLatency)
                    .thenComparing(Voice::getName));
            for (Voice voice : english) voices.put(voice.getName(), voice);
            // Some vendor engines support English but do not enumerate Voice objects.
            if (voices.isEmpty() && engine.isLanguageAvailable(Locale.US) >= TextToSpeech.LANG_AVAILABLE
                    && engine.setLanguage(Locale.US) >= TextToSpeech.LANG_AVAILABLE) voices.put(DEFAULT_ENGLISH, null);
        } catch (RuntimeException ignored) {
            voices.clear();
        }
    }

    private static int englishLocalePriority(Locale locale) {
        if ("US".equalsIgnoreCase(locale.getCountry())) return 0;
        if ("GB".equalsIgnoreCase(locale.getCountry())) return 1;
        return 2;
    }

    private void sendVoices(JavaScriptReplyProxy reply) {
        if (reply == null || closed) return;
        JSONArray list = new JSONArray();
        for (Map.Entry<String, Voice> entry : voices.entrySet()) {
            Voice voice = entry.getValue();
            try {
                list.put(new JSONObject().put("voiceURI", entry.getKey()).put("name", entry.getKey())
                        .put("lang", voice == null ? "en-US" : voice.getLocale().toLanguageTag())
                        .put("localService", voice == null || !voice.isNetworkConnectionRequired())
                        .put("quality", voice == null ? 0 : voice.getQuality())
                        .put("latency", voice == null ? 0 : voice.getLatency())
                        .put("default", list.length() == 0));
            } catch (JSONException ignored) { /* Values are fixed strings and booleans. */ }
        }
        try { post(reply, new JSONObject().put("type", "voices").put("voices", list)); }
        catch (JSONException ignored) { /* Values are fixed. */ }
    }

    private void speak(JSONObject message, JavaScriptReplyProxy reply) {
        String id = message.optString("id");
        if (!id.matches("[A-Za-z0-9_-]{1,128}")) return;
        String text = message.optString("text").trim();
        String voiceId = message.optString("voice");
        if (text.isEmpty() || text.length() > MAX_TEXT) { event(reply, id, "error", "invalid-text"); return; }
        if (!ready || !voices.containsKey(voiceId)) { event(reply, id, "error", "voice-unavailable"); return; }
        cancel();
        try {
            Voice voice = voices.get(voiceId);
            int selected = voice == null ? engine.setLanguage(Locale.US) : engine.setVoice(voice);
            if (selected < TextToSpeech.SUCCESS) { event(reply, id, "error", "voice-unavailable"); return; }
            // Select the voice before applying every request's rate: engines can reset it on setVoice().
            if (engine.setSpeechRate(bounded(message.optDouble("rate", 1), .5f, 1.5f, 1)) == TextToSpeech.ERROR) {
                event(reply, id, "error", "rate-unavailable"); return;
            }
            if (engine.setPitch(bounded(message.optDouble("pitch", 1), .5f, 2, 1)) == TextToSpeech.ERROR) {
                event(reply, id, "error", "pitch-unavailable"); return;
            }
            Job job = new Job(id, "wordtrail-" + (++sequence), reply);
            active = job;
            Bundle parameters = new Bundle();
            parameters.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, bounded(message.optDouble("volume", 1), 0, 1, 1));
            if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, parameters, job.engineId) == TextToSpeech.ERROR)
                failed(job.engineId, "synthesis-failed");
        } catch (RuntimeException ignored) {
            Job job = active;
            active = null;
            if (job != null) event(job.reply, job.requestId, "error", "synthesis-failed");
            else event(reply, id, "error", "synthesis-failed");
        }
    }

    private static float bounded(double value, float min, float max, float fallback) {
        return Double.isFinite(value) ? (float) Math.max(min, Math.min(max, value)) : fallback;
    }

    private void started(String id) {
        Job job = active;
        if (closed || job == null || !job.engineId.equals(id) || job.started) return;
        job.started = true;
        event(job.reply, job.requestId, "start", "");
    }

    private void finished(String id) {
        Job job = active;
        if (closed || job == null || !job.engineId.equals(id)) return;
        active = null;
        // Only an actual engine onDone following onStart counts as completed audio.
        event(job.reply, job.requestId, job.started ? "end" : "error", job.started ? "" : "not-started");
    }

    private void failed(String id, String error) {
        Job job = active;
        if (closed || job == null || !job.engineId.equals(id)) return;
        active = null;
        event(job.reply, job.requestId, "error", error);
    }

    private static void event(JavaScriptReplyProxy reply, String id, String type, String error) {
        try { post(reply, new JSONObject().put("type", type).put("id", id).put("error", error)); }
        catch (JSONException ignored) { /* Values are fixed strings. */ }
    }

    private static void post(JavaScriptReplyProxy reply, JSONObject message) {
        try { if (reply != null) reply.postMessage(message.toString()); }
        catch (RuntimeException ignored) { /* The document may have navigated or been destroyed. */ }
    }

    /** Invalidates the active ID before stop(), so late callbacks cannot complete a new word. */
    public void cancel() {
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post(this::cancel); return; }
        Job job = active;
        active = null;
        if (!closed) try { engine.stop(); } catch (RuntimeException ignored) { }
        if (job != null) event(job.reply, job.requestId, "error", "canceled");
    }

    public void shutdown() {
        if (Looper.myLooper() != Looper.getMainLooper()) { main.post(this::shutdown); return; }
        if (closed) return;
        cancel();
        closed = true;
        ready = false;
        voiceSubscriber = null;
        voices.clear();
        try { engine.shutdown(); } catch (RuntimeException ignored) { }
    }
}
