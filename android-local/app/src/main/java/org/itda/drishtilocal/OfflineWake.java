package org.itda.drishtilocal;

import android.content.Context;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/** Foreground keyword detection for phones without Android on-device speech services. */
final class OfflineWake {
    private static final String MODEL = "vosk-model-small-en-us-0.15";
    private static final int RATE = 16000;
    // Drishti isn't in the English lexicon. Restrict the decoder to full phonetic
    // alternatives and leave [unk] in the grammar so unrelated speech can be rejected.
    private static final List<String> PHRASES = Arrays.asList(
        "hey trish tea", "hey dress tea", "hey drift tea",
        "hello trish tea", "hello dress tea", "hello drift tea");
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile int generation;

    OfflineWake(Context context) {
        this.context = context;
    }

    void stop() {
        generation++;
    }

    void start(Consumer<String> signal) {
        int id = ++generation;
        WORKER.execute(() -> {
            if (generation != id) return;
            String status;
            try {
                status = listen(id);
            } catch (SecurityException e) {
                status = "permission";
            } catch (IOException | JSONException | RuntimeException | LinkageError e) {
                status = "unsupported";
            }
            String result = status;
            if (result != null) main.post(() -> {
                if (generation == id) signal.accept(result);
            });
        });
    }

    private String listen(int id) throws IOException, JSONException {
        File folder = unpack();
        if (generation != id) return null;
        String grammar = new JSONArray(PHRASES).put("[unk]").toString();
        try (Model model = new Model(folder.getAbsolutePath());
             Recognizer decoder = new Recognizer(model, RATE, grammar)) {
            if (generation != id) return null;
            int mono = AudioFormat.CHANNEL_IN_MONO;
            int format = AudioFormat.ENCODING_PCM_16BIT;
            int minimum = AudioRecord.getMinBufferSize(RATE, mono, format);
            if (minimum <= 0) return "unsupported";
            AudioRecord mic = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,
                RATE, mono, format, Math.max(minimum, RATE));
            try {
                if (generation != id) return null;
                mic.startRecording();
                if (mic.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) return "unsupported";
                short[] samples = new short[RATE / 10];
                while (generation == id) {
                    int size = mic.read(samples, 0, samples.length);
                    if (size <= 0) return "unsupported";
                    if (decoder.acceptWaveForm(samples, size)) {
                        String text = new JSONObject(decoder.getResult()).optString("text");
                        if (PHRASES.contains(text)) return "wake";
                    }
                }
                return null;
            } finally {
                mic.release();
            }
        }
    }

    // One serial worker owns extraction. Only cache a complete, versioned model.
    private File unpack() throws IOException {
        File dir = new File(context.getNoBackupFilesDir(), MODEL);
        File complete = new File(dir, ".complete");
        if (complete.isFile()) return dir;
        String prefix = dir.getCanonicalPath() + File.separator;
        byte[] buffer = new byte[65536];
        try (ZipInputStream zip = new ZipInputStream(context.getAssets().open("wake/" + MODEL + ".zip"))) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory()) continue;
                File file = new File(context.getNoBackupFilesDir(), entry.getName());
                if (!file.getCanonicalPath().startsWith(prefix)) throw new IOException("Invalid model path");
                Files.createDirectories(file.toPath().getParent());
                try (OutputStream out = Files.newOutputStream(file.toPath())) {
                    int n;
                    while ((n = zip.read(buffer)) != -1) out.write(buffer, 0, n);
                }
            }
        }
        if (!new File(dir, "am/final.mdl").isFile() || !complete.createNewFile()) throw new IOException("Incomplete model");
        return dir;
    }
}
