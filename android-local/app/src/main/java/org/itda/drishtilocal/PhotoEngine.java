package org.itda.drishtilocal;

import ai.onnxruntime.*;
import android.content.res.AssetFileDescriptor;
import android.content.res.AssetManager;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.io.FileInputStream;
import java.nio.*;
import java.nio.channels.FileChannel;
import java.util.*;
import java.util.concurrent.*;
import org.json.JSONArray;

/** Fixed-size tensors only. File paths, network access and photo storage are never exposed to JS. */
final class PhotoEngine {
    private final AssetManager assets;
    private final WebView view;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Map<String, OrtSession> sessions = new HashMap<>();
    private final List<ByteBuffer> buffers = new ArrayList<>();
    private volatile boolean closed;
    PhotoEngine(WebView web) { view=web; assets=web.getContext().getAssets(); }

    private OrtSession session(String key) throws Exception {
        if (sessions.containsKey(key)) return sessions.get(key);
        String name;
        switch(key) {
            case "mouth": name="mouth-clip-v1"; break;
            case "oral": name="oral_model"; break;
            case "dental": name="dental_model"; break;
            default: throw new IllegalArgumentException();
        }
        try (AssetFileDescriptor fd=assets.openFd("models/"+name+".onnx");
             FileInputStream stream=fd.createInputStream();
             OrtSession.SessionOptions options=new OrtSession.SessionOptions()) {
            options.setIntraOpNumThreads(3);
            options.setInterOpNumThreads(1);
            ByteBuffer buffer=stream.getChannel().map(FileChannel.MapMode.READ_ONLY,fd.getStartOffset(),fd.getLength());
            OrtSession model=OrtEnvironment.getEnvironment().createSession(buffer,options);
            sessions.put(key,model);
            buffers.add(buffer);
            return model;
        }
    }

    @JavascriptInterface public void predict(int id, String key, String encoded) {
        if (closed || encoded==null || encoded.length()>810000) return;
        worker.execute(()->{
            String reply="null";
            try {
                byte[] bytes=Base64.decode(encoded,Base64.NO_WRAP);
                if (bytes.length!=224*224*3*4) throw new IllegalArgumentException();
                FloatBuffer x=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
                OrtSession model=session(key);
                try (OnnxTensor tensor=OnnxTensor.createTensor(OrtEnvironment.getEnvironment(),x,new long[]{1,3,224,224});
                     OrtSession.Result out=model.run(Collections.singletonMap(key.equals("mouth")?"pixel_values":"input",tensor))) {
                    reply=new JSONArray(((float[][])out.get(0).getValue())[0]).toString();
                }
            } catch(Exception | LinkageError e) {
                android.util.Log.e("Drishti","On-device model failed: "+key+" "+e.getClass().getSimpleName());
            }
            final String json=reply;
            if (!closed) view.post(()->{ if(!closed) view.evaluateJavascript("window.drishtiResult?.("+id+","+json+")",null); });
        });
    }
    void close(){
        closed=true;
        worker.execute(()->{
            for (OrtSession s:sessions.values()) try { s.close(); } catch(OrtException ignored) {}
            sessions.clear();
            buffers.clear();
        });
        worker.shutdown();
    }
}
