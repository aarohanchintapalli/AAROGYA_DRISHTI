package org.itda.drishtilocal;

import android.Manifest;
import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.*;
import android.webkit.*;
import android.widget.FrameLayout;
import androidx.core.content.FileProvider;
import java.io.*;
import java.net.URLConnection;
import java.util.*;

public final class MainActivity extends Activity {
    private static final String ROOT="https://appassets.androidplatform.net";
    private WebView web;
    private PhotoEngine engine;
    private final PrescriptionExport export = new PrescriptionExport(this);
    private boolean inPortal() {
        if (isDestroyed() || isFinishing() || web == null || web.getUrl() == null) return false;
        Uri u = Uri.parse(web.getUrl());
        return local(u) && "1".equals(u.getQueryParameter("portal"));
    }
    private final DashboardWake wake = new DashboardWake(this, result -> {
        if (inPortal()) web.evaluateJavascript("window.dispatchEvent(new CustomEvent('drishti:wake',{detail:'" + result + "'}))", null);
    });
    private final class PortalBridge {
        @JavascriptInterface public void setWake(boolean enabled, String language) {
            runOnUiThread(() -> wake.setEnabled(enabled && inPortal(), language));
        }
        @JavascriptInterface public void savePrescription(String pdf) {
            runOnUiThread(() -> { if (inPortal()) export.choose(pdf); });
        }
        @JavascriptInterface public void syncAlerts(String grant, int count, String latest) {
            runOnUiThread(() -> { if (inPortal()) AlertJob.sync(MainActivity.this, grant, count, latest); });
        }
        @JavascriptInterface public void syncAppointments(String times) {
            runOnUiThread(() -> { if (inPortal()) AppointmentReminder.sync(MainActivity.this, times); });
        }
        @JavascriptInterface public void clearAlerts() {
            runOnUiThread(() -> { if (inPortal()) AlertJob.clear(MainActivity.this); });
        }
        @JavascriptInterface public void notifyUnread(int count) {
            runOnUiThread(() -> { if (inPortal()) PortalAlerts.update(MainActivity.this, count); });
        }
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getBooleanExtra("alerts", false) && inPortal())
            web.evaluateJavascript(intent.getBooleanExtra("appointments",false)
                ? "window.dispatchEvent(new Event('drishti:appointments'))"
                : "window.dispatchEvent(new Event('drishti:notifications'))", null);
    }
    private ValueCallback<Uri[]> chooser;
    private PermissionRequest camera;
    private Uri output;
    private final java.util.concurrent.atomic.AtomicReference<Uri> firstPhoto =
        new java.util.concurrent.atomic.AtomicReference<>();
    private File temp;
    private static final int CAPTURE=70, PICK=71, CAMERA=72, WEB_CAMERA=73;
    private static boolean local(Uri u) {
        return "https".equals(u.getScheme()) && "appassets.androidplatform.net".equals(u.getHost()) && (u.getPort()==-1 || u.getPort()==443);
    }
    private WebResourceResponse serve(WebResourceRequest request) {
        Uri url=request.getUrl();
        String path=url.getPath();
        WebResourceResponse blocked=new WebResourceResponse("text/plain","UTF-8",404,"Not found",null,new ByteArrayInputStream(new byte[0]));
        if (path==null || path.contains("..")) return blocked;
        if (!local(url)) {
            if(request.isForMainFrame() || !"https".equals(url.getScheme()) || (url.getPort()!=-1 && url.getPort()!=443)) return blocked;
            if("aarogya-drishti-ai.onrender.com".equals(url.getHost()) && "/api/analyze-oral-image".equals(path)) return null;
            if("aarogya-drishti-api.onrender.com".equals(url.getHost()) && (path.startsWith("/api/") || path.startsWith("/socket.io/"))) return null;
            return blocked;
        }
        if (path.startsWith("/api/") || path.startsWith("/socket.io/")) return blocked;
        if(path.equals("/selected-photo") && !request.isForMainFrame()){
            Uri photo=firstPhoto.getAndSet(null);
            if(photo==null) return blocked;
            try {
                android.graphics.ImageDecoder.Source source=android.graphics.ImageDecoder.createSource(getContentResolver(),photo);
                android.graphics.Bitmap image=android.graphics.ImageDecoder.decodeBitmap(source,(decoder,info,src)->{
                    int w=info.getSize().getWidth(), h=info.getSize().getHeight();
                    if (!Arrays.asList("image/jpeg","image/png","image/webp","image/heif","image/heic").contains(info.getMimeType())
                            || info.isAnimated() || (long)w*h>64000000L) throw new IllegalArgumentException();
                    decoder.setAllocator(android.graphics.ImageDecoder.ALLOCATOR_SOFTWARE);
                    double factor=Math.min(1.0,1920.0/Math.max(w,h));
                    decoder.setTargetSize(Math.max(1,(int)Math.round(w*factor)),Math.max(1,(int)Math.round(h*factor)));
                });
                ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                try {
                    if(!image.compress(android.graphics.Bitmap.CompressFormat.JPEG,92,bytes) || bytes.size()>8388608)return blocked;
                } finally { image.recycle(); }
                return new WebResourceResponse("image/jpeg",null,200,"OK",Collections.singletonMap("Cache-Control","no-store"),new ByteArrayInputStream(bytes.toByteArray()));
            }catch(IOException | RuntimeException e){return blocked;}
        }
        String name=path.equals("/")?"index.html":path.substring(1);
        if(name.endsWith(".onnx")) return blocked;
        String mime=URLConnection.guessContentTypeFromName(name);
        if(name.endsWith(".js") || name.endsWith(".mjs")) mime="application/javascript";
        if(name.endsWith(".css")) mime="text/css";
        if(name.endsWith(".svg")) mime="image/svg+xml";
        if(name.endsWith(".json")) mime="application/json";
        if(name.endsWith(".woff2")) mime="font/woff2";
        try {
            Map<String,String> headers=new HashMap<>();
            headers.put("Cache-Control","no-store");
            headers.put("Content-Security-Policy","default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data: https://aarogya-drishti-api.onrender.com wss://aarogya-drishti-api.onrender.com https://aarogya-drishti-ai.onrender.com; frame-src 'none'; object-src 'none'; form-action 'self'; base-uri 'none'");
            return new WebResourceResponse(mime==null?"application/octet-stream":mime,"UTF-8",200,"OK",headers,getAssets().open(name));
        } catch(IOException e) { return blocked; }
    }
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        FrameLayout frame=new FrameLayout(this);
        frame.setBackgroundColor(Color.rgb(14,47,62));
        frame.setOnApplyWindowInsetsListener((v,insets)->{
            v.setPadding(insets.getSystemWindowInsetLeft(),insets.getSystemWindowInsetTop(),insets.getSystemWindowInsetRight(),insets.getSystemWindowInsetBottom());
            return insets.consumeSystemWindowInsets();
        });
        web=new WebView(this);
        frame.addView(web);
        setContentView(frame);
        web.setBackgroundColor(Color.rgb(244,249,248));
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        // The remote WebRTC stream arrives asynchronously after the user joins.
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setGeolocationEnabled(false);
        settings.setSupportMultipleWindows(false);
        engine=new PhotoEngine(web);
        web.addJavascriptInterface(engine,"DrishtiDevice");
        web.addJavascriptInterface(new PortalBridge(),"DrishtiPortal");
        web.setWebViewClient(new WebViewClient(){
            @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) {
                wake.setEnabled(false, null);
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r){
                return !local(r.getUrl()) || !"/".equals(r.getUrl().getPath());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView v,WebResourceRequest r){return serve(r);}
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public boolean onShowFileChooser(WebView v,ValueCallback<Uri[]> cb,FileChooserParams params){
                finishChoice(null);
                chooser=cb;
                if(params.isCaptureEnabled()){
                    if(checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) capture();
                    else requestPermissions(new String[]{Manifest.permission.CAMERA},CAMERA);
                }else{
                    Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                    String[] types=params.getAcceptTypes();
                    boolean photo=types.length>0 && Arrays.stream(types).allMatch(t->t.startsWith("image/"));
                    pick.setType(photo?"image/*":"*/*");
                    if(photo) pick.putExtra(Intent.EXTRA_MIME_TYPES,Arrays.asList(types).contains("image/webp")
                        ?new String[]{"image/jpeg","image/png","image/webp"}:new String[]{"image/jpeg","image/png"});
                    try {startActivityForResult(pick,PICK);}catch(ActivityNotFoundException e){finishChoice(null);}
                }
                return true;
            }
            @Override public void onPermissionRequest(PermissionRequest req){
                if(!local(req.getOrigin()) || camera!=null){req.deny();return;}
                List<String> missing=new ArrayList<>();
                for(String resource:req.getResources()){
                    String permission;
                    if(PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) permission=Manifest.permission.RECORD_AUDIO;
                    else if(PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) permission=Manifest.permission.CAMERA;
                    else {req.deny();return;}
                    if(checkSelfPermission(permission)!=PackageManager.PERMISSION_GRANTED) missing.add(permission);
                }
                if(missing.isEmpty()) req.grant(req.getResources());
                else {camera=req;requestPermissions(missing.toArray(new String[0]),WEB_CAMERA);}
            }
            @Override public void onPermissionRequestCanceled(PermissionRequest req){if(req==camera)camera=null;}
        });
        File dir=new File(getCacheDir(),"camera");
        File[] old=dir.listFiles();
        if(old!=null) for(File f:old) if(f.lastModified()<System.currentTimeMillis()-3600000) f.delete();
        String action=getPackageName().equals("org.itda.drishtiflutter") ? getIntent().getStringExtra("entry") : null;
        String lang=getIntent().getStringExtra("language");
        Uri.Builder start=Uri.parse(ROOT+"/").buildUpon();
        if (getIntent().getBooleanExtra("alerts", false))
            start.appendQueryParameter("portal","1").appendQueryParameter("alerts",getIntent().getBooleanExtra("appointments",false) ? "appointments" : "1");
        if ("connect".equals(action))
            start.appendQueryParameter("entry",action);
        if (Arrays.asList("te","hi","en").contains(lang))
            start.appendQueryParameter("language",lang);
        if("camera".equals(action) || "gallery".equals(action)){
            // File controls need a browser gesture. Flutter taps use Android's picker directly.
            chooser=uris->{
                if(isFinishing() || isDestroyed())return;
                if(uris==null || uris.length==0){finish();return;}
                firstPhoto.set(uris[0]);
                web.loadUrl(start.appendQueryParameter("entry","selected").build().toString());
            };
            if("camera".equals(action)){
                if(checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED) capture();
                else requestPermissions(new String[]{Manifest.permission.CAMERA},CAMERA);
            }else{
                Intent pick=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                pick.setType("image/*").putExtra(Intent.EXTRA_MIME_TYPES,new String[]{"image/jpeg","image/png","image/webp","image/heif","image/heic"});
                try {startActivityForResult(pick,PICK);}catch(ActivityNotFoundException e){finishChoice(null);}
            }
        } else web.loadUrl(start.build().toString());
    }
    private void finishChoice(Uri uri){
        if(chooser!=null) chooser.onReceiveValue(uri==null?null:new Uri[]{uri});
        chooser=null;
    }
    private void capture(){
        try {
            if(temp!=null)temp.delete();
            File dir=new File(getCacheDir(),"camera");
            dir.mkdirs();
            temp=File.createTempFile("capture",".jpg",dir);
            output=FileProvider.getUriForFile(this,getPackageName()+".photos",temp);
            Intent intent=new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT,output);
            intent.setClipData(ClipData.newRawUri("photo",output));
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent,CAPTURE);
        } catch(Exception e){finishChoice(null);}
    }
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] grants){
        super.onRequestPermissionsResult(code,permissions,grants);
        boolean ok=grants.length>0 && grants[0]==PackageManager.PERMISSION_GRANTED;
        if(code==CAMERA){if(ok)capture();else finishChoice(null);}
        if(code==WEB_CAMERA && camera!=null){
            if(ok && Arrays.stream(grants).allMatch(g->g==PackageManager.PERMISSION_GRANTED))camera.grant(camera.getResources());else camera.deny();
            camera=null;
        }
    }
    @Override protected void onActivityResult(int code,int result,Intent data){
        super.onActivityResult(code,result,data);
        if(code == PrescriptionExport.SAVE){
            export.finish(result == RESULT_OK && data != null ? data.getData() : null);
            return;
        }
        Uri uri=code==CAPTURE?output:data==null?null:data.getData();
        if(code==CAPTURE && output!=null) revokeUriPermission(output,Intent.FLAG_GRANT_WRITE_URI_PERMISSION|Intent.FLAG_GRANT_READ_URI_PERMISSION);
        finishChoice(result==RESULT_OK && uri!=null && "content".equals(uri.getScheme())?uri:null);
    }
    @Override public void onBackPressed(){
        if(web.canGoBack())web.goBack();else super.onBackPressed();
    }
    @Override protected void onResume() {
        super.onResume();
        wake.setResumed(true);
    }
    @Override protected void onPause() {
        wake.setResumed(false);
        super.onPause();
    }
    @Override public void onDestroy(){
        wake.setEnabled(false, null);
        finishChoice(null);
        export.clear();
        engine.close();
        web.destroy();
        if(temp!=null)temp.delete();
        super.onDestroy();
    }
}
