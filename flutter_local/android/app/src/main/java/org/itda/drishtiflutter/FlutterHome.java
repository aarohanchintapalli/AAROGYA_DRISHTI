package org.itda.drishtiflutter;

import android.content.Intent;
import io.flutter.embedding.android.FlutterActivity;
import io.flutter.embedding.engine.FlutterEngine;
import io.flutter.plugin.common.MethodChannel;
import org.itda.drishtilocal.MainActivity;
import java.util.Arrays;

public final class FlutterHome extends FlutterActivity {
    @Override public void configureFlutterEngine(FlutterEngine engine) {
        super.configureFlutterEngine(engine);
        new MethodChannel(engine.getDartExecutor().getBinaryMessenger(),"org.itda.drishti/local")
            .setMethodCallHandler((call,result)->{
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
