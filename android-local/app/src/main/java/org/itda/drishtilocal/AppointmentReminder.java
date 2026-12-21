package org.itda.drishtilocal;

import android.app.*;
import android.content.*;
import java.util.TreeSet;
import org.json.JSONArray;

/** Only start times from the last confirmed schedule are stored. */
public final class AppointmentReminder extends BroadcastReceiver {
    private static final long LEAD = 15 * 60_000L;
    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("appointmentTimes", Context.MODE_PRIVATE);
    }
    private static PendingIntent alarm(Context c) {
        return PendingIntent.getBroadcast(c, 814, new Intent(c, AppointmentReminder.class), PendingIntent.FLAG_IMMUTABLE);
    }
    static void sync(Context c, String json) {
        try {
            long now = System.currentTimeMillis();
            TreeSet<Long> times = new TreeSet<>();
            JSONArray array = new JSONArray(json);
            for (int i=0; i<array.length(); i++) {
                long time = array.optLong(i,0);
                if (time > now && time <= now + 365L*86400000) times.add(time);
                if (times.size()>128) times.pollLast();
            }
            String key = new JSONArray(times).toString();
            if (!key.equals(prefs(c).getString("times",""))) {
                c.getSystemService(NotificationManager.class).cancel(813);
                prefs(c).edit().putString("times",key).apply();
            }
            schedule(c, times, false);
        } catch (Exception ignored) { /* device disabled alarms or invalid schedule */ }
    }
    private static void schedule(Context c, TreeSet<Long> times, boolean fired) {
        long now = System.currentTimeMillis();
        long last = prefs(c).getLong("last",0);
        Long next = times.higher(Math.max(last,now));
        AlarmManager manager = c.getSystemService(AlarmManager.class);
        if (fired && next != null && next <= now+LEAD) {
            PortalAlerts.post(c,1,true);
            prefs(c).edit().putLong("last",next).apply();
            next = times.higher(next);
        }
        long target = next == null ? 0 : next;
        if (!fired && target != 0 && prefs(c).getLong("target",0)==target &&
                prefs(c).getLong("boot",-1)==android.provider.Settings.Global.getInt(c.getContentResolver(),"boot_count",-2)) return;
        manager.cancel(alarm(c));
        if (target != 0) {
            long notifyAt = Math.max(now+1000,target-LEAD);
            if (notifyAt-now < 10*60000L) manager.set(AlarmManager.RTC_WAKEUP, notifyAt, alarm(c));
            else manager.setWindow(AlarmManager.RTC_WAKEUP, notifyAt, 10*60000L, alarm(c));
        }
        prefs(c).edit().putLong("target",target).putLong("boot",android.provider.Settings.Global.getInt(c.getContentResolver(),"boot_count",-2)).apply();
    }
    static void clear(Context c) {
        c.getSystemService(AlarmManager.class).cancel(alarm(c));
        c.getSystemService(NotificationManager.class).cancel(813);
        prefs(c).edit().clear().apply();
    }
    @Override public void onReceive(Context c, Intent intent) {
        try {
            TreeSet<Long> times = new TreeSet<>();
            JSONArray array = new JSONArray(prefs(c).getString("times","[]"));
            for(int i=0;i<array.length();i++) times.add(array.getLong(i));
            schedule(c,times,true);
        } catch (Exception ignored) { clear(c); }
    }
}
