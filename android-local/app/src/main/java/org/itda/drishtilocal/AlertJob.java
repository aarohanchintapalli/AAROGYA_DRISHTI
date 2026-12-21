package org.itda.drishtilocal;

import android.app.job.*;
import android.app.NotificationManager;
import android.content.*;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.*;
import android.util.Base64;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/** Periodic count-only check. Never receives a login or refresh token. */
public final class AlertJob extends JobService {
    private static final int JOB = 815;
    private static final String KEY = "portalAlertGrant";
    private static final String URL_COUNT = "https://aarogya-drishti-api.onrender.com/api/v1/notifications/android-count";
    private static final ExecutorService io = Executors.newSingleThreadExecutor();
    private static final Handler main = new Handler(Looper.getMainLooper());
    private static int generation;
    private JobParameters active;
    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(KEY, MODE_PRIVATE);
    }
    private static SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY)) return (SecretKey)store.getKey(KEY,null);
        KeyGenerator generator = KeyGenerator.getInstance("AES","AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY,KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
        return generator.generateKey();
    }
    private static String seal(String grant) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        byte[] bytes = cipher.doFinal(grant.getBytes(StandardCharsets.UTF_8));
        byte[] iv = cipher.getIV();
        if (iv.length != 12) throw new IOException();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(iv); out.write(bytes);
        return Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP);
    }
    private static String open(String encrypted) throws Exception {
        byte[] bytes = Base64.decode(encrypted,Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128, Arrays.copyOf(bytes,12)));
        return new String(cipher.doFinal(bytes,12,bytes.length-12), StandardCharsets.UTF_8);
    }

    static void clear(Context c) {
        generation++;
        prefs(c).edit().clear().apply();
        c.getSystemService(JobScheduler.class).cancel(JOB);
        PortalAlerts.update(c,0);
        AppointmentReminder.clear(c);
    }

    static void sync(Context context, String grant, int count, String latest) {
        Context c = context.getApplicationContext();
        if (!c.getSystemService(NotificationManager.class).areNotificationsEnabled()) { clear(c); return; }
        if (grant == null || grant.length()>4096 || !grant.matches("[A-Za-z0-9_.-]+") || count<0) return;
        SharedPreferences p = prefs(c);
        p.edit().putInt("count",count).putString("latest",latest).apply();
        JobScheduler scheduler = c.getSystemService(JobScheduler.class);
        long age = System.currentTimeMillis() - p.getLong("issued",0);
        if (age >= 0 && age < 3600000L && scheduler.getPendingJob(JOB)!=null) return;
        int epoch = ++generation;
        io.execute(() -> {
            try {
                String sealed = seal(grant);
                main.post(() -> {
                    if (epoch != generation) return;
                    p.edit().putString("grant",sealed).putLong("issued",System.currentTimeMillis()).apply();
                    if (scheduler.getPendingJob(JOB)==null) {
                        try {
                            scheduler.schedule(new JobInfo.Builder(JOB,new ComponentName(c,AlertJob.class))
                                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(15*60000L).build());
                        } catch (IllegalStateException | SecurityException unavailable) {
                            p.edit().remove("grant").remove("issued").apply();
                        }
                    }
                });
            } catch (Exception ignored) { /* retry next foreground sync */ }
        });
    }

    private static JSONObject poll(String grant) throws Exception {
        HttpURLConnection conn = (HttpURLConnection)new URL(URL_COUNT).openConnection();
        try {
            conn.setConnectTimeout(12000); conn.setReadTimeout(12000);
            conn.setInstanceFollowRedirects(false); conn.setUseCaches(false);
            conn.setRequestProperty("Authorization","Bearer "+grant);
            int status = conn.getResponseCode();
            if (status==401 || status==403) return null;
            if (status!=200) throw new IOException();
            try (InputStream in = conn.getInputStream()) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] bytes = new byte[1024];
                for (int n; (n=in.read(bytes))!=-1;) {
                    if (out.size()+n>8192) throw new IOException();
                    out.write(bytes,0,n);
                }
                return new JSONObject(out.toString("UTF-8")).getJSONObject("data");
            }
        } finally { conn.disconnect(); }
    }
    @Override public boolean onStartJob(JobParameters params) {
        SharedPreferences p = prefs(this);
        String sealed = p.getString("grant",null);
        if (sealed==null || !getSystemService(NotificationManager.class).areNotificationsEnabled()) {
            clear(this); return false;
        }
        active = params;
        int epoch = generation;
        io.execute(() -> {
            try {
                JSONObject result = poll(open(sealed));
                main.post(() -> {
                    if (params != active || epoch != generation) return;
                    if (result == null) { clear(this); return; }
                    int count = result.optInt("unreadCount",-1);
                    String latest = result.optString("latestId","");
                    if (count<0) return;
                    if (count==0 || count>p.getInt("count",0) || !latest.equals(p.getString("latest","")))
                        PortalAlerts.update(this,count);
                    p.edit().putInt("count",count).putString("latest",latest).apply();
                });
            } catch (Exception ignored) { /* retry next time without logging credentials */ }
            finally { main.post(() -> { if (active==params) { active=null; jobFinished(params,false); } }); }
        });
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) { active=null; return false; }
}
