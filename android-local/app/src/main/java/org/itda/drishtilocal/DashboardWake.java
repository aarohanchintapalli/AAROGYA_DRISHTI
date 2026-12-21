package org.itda.drishtilocal;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import java.util.List;
import java.util.function.Consumer;
import java.util.regex.Pattern;

/** Main thread only. The WebView receives a signal, never ambient transcripts. */
final class DashboardWake {
    private static final Pattern PHRASE = Pattern.compile(
        "(?:^|[^\\p{L}\\p{M}])(?:hey|hello|hi|hai|హే|హాయ్|హలో|हे|हाय|हैलो|हेलो)[\\s,!.]*" +
        "(?:drishti|dristi|drishty|drushti|dhristi|dristy|दृष्टि|द्रष्टि|दृष्टी|దృష్టి|ద్రిష్టి)(?![\\p{L}\\p{M}])",
        Pattern.CASE_INSENSITIVE);
    private final Activity activity;
    private final Consumer<String> signal;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private boolean resumed;
    private String language;
    private int failures;
    private OfflineWake offline;
    private boolean preferBundled;

    DashboardWake(Activity activity, Consumer<String> signal) {
        this.activity = activity;
        this.signal = signal;
    }

    void setResumed(boolean visible) {
        resumed = visible;
        if (!visible) stop();
        else if (language != null) begin();
    }

    void setEnabled(boolean enabled, String lang) {
        stop();
        failures = 0;
        language = !enabled ? null : ("hi-IN".equals(lang) || "te-IN".equals(lang) ? lang : "en-IN");
        if (enabled && resumed) begin();
    }

    private void stop() {
        if (offline != null) offline.stop();
        timer.removeCallbacksAndMessages(null);
        SpeechRecognizer old = recognizer;
        recognizer = null;
        if (old != null) {
            old.cancel();
            old.destroy();
        }
    }

    private void finish(String result) {
        setEnabled(false, null);
        signal.accept(result);
    }

    private void useBundled() {
        stop();
        preferBundled = true;
        if (offline == null) offline = new OfflineWake(activity.getApplicationContext());
        offline.start(this::finish);
    }

    private void begin() {
        if (activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            finish("permission");
            return;
        }
        try {
            boolean local = Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity);
            if (preferBundled || !local) {
                useBundled();
                return;
            }
            recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity);
            recognizer.setRecognitionListener(new Listener(recognizer));
            listen();
        } catch (RuntimeException e) {
            useBundled();
        }
    }

    private void listen() {
        if (recognizer == null) return;
        try {
            recognizer.startListening(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3));
        } catch (RuntimeException e) {
            useBundled();
        }
    }

    private final class Listener implements RecognitionListener {
        private final SpeechRecognizer owner;
        Listener(SpeechRecognizer owner) { this.owner = owner; }

        private void check(Bundle results, boolean complete) {
            if (owner != recognizer) return;
            List<String> choices = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            if (choices != null) for (String text : choices) {
                if (text != null && PHRASE.matcher(text).find()) {
                    finish("wake");
                    return;
                }
            }
            if (complete) retry(false);
        }

        private void retry(boolean fault) {
            failures = fault ? failures + 1 : 0;
            if (failures >= 3) { useBundled(); return; }
            timer.removeCallbacksAndMessages(null);
            timer.postDelayed(DashboardWake.this::listen, fault ? 1500L * failures : 500L);
        }

        @Override public void onPartialResults(Bundle b) { check(b, false); }
        @Override public void onResults(Bundle b) { check(b, true); }
        @Override public void onError(int error) {
            if (owner != recognizer) return;
            if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) finish("permission");
            else if (error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ||
                     error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED) useBundled();
            else retry(error != SpeechRecognizer.ERROR_NO_MATCH && error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT);
        }
        @Override public void onReadyForSpeech(Bundle b) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rms) {}
        @Override public void onBufferReceived(byte[] bytes) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onEvent(int event, Bundle b) {}
    }
}
