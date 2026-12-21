package org.itda.drishtiflutter;

import android.content.Intent;
import android.content.pm.PackageManager;
import android.Manifest;
import android.os.Build;
import android.provider.Settings;
import android.net.Uri;
import java.util.ArrayList;
import org.itda.drishtilocal.PortalAlerts;
import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;
import org.itda.drishtilocal.MainActivity;
import java.util.Arrays;

public final class FlutterHome extends FlutterActivity {
    @Override public void onPostResume() {
        super.onPostResume();
        PortalAlerts.ensureChannel(this);
        final android.content.SharedPreferences setup = getSharedPreferences("permissions", MODE_PRIVATE);
        if (setup.getBoolean("startupRequested", false)) return;
        ArrayList<String> needed = new ArrayList<>();
        needed.add(Manifest.permission.CAMERA);
        needed.add(Manifest.permission.RECORD_AUDIO);
        if (Build.VERSION.SDK_INT >= 33) needed.add(Manifest.permission.POST_NOTIFICATIONS);
        needed.removeIf(p -> checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED);
        setup.edit().putBoolean("startupRequested", true).apply();
        if (!needed.isEmpty()) requestPermissions(needed.toArray(new String[0]), 141);
    }

    @Override public void configureFlutterEngine(FlutterEngine engine) {
        super.configureFlutterEngine(engine);
        new MethodChannel(engine.getDartExecutor().getBinaryMessenger(),"org.itda.drishti/local")
            .setMethodCallHandler((call,result)->{
                if ("permissions".equals(call.method)) {
                    startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                    result.success(null); return;
                }
                if(!"open".equals(call.method)) { result.notImplemented(); return; }
                String action=call.argument("action"), language=call.argument("language");
                if(!Arrays.asList("camera","gallery","samples","connect").contains(action)
                    || !Arrays.asList("en","te","hi").contains(language)){
                    result.error("invalid","Unknown action",null); return;
                }
                startActivity(new Intent(this,MainActivity.class)
                    .putExtra("entry",action).putExtra("language",language));
                result.success(null);
            });
    }
}
