package org.itda.drishtilocal;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.Build;

public final class PortalAlerts {
    private static final String CHANNEL = "portal_updates";
    private static final int ID = 812;
    private PortalAlerts() {}

    public static void ensureChannel(Context context) {
        NotificationChannel channel = new NotificationChannel(CHANNEL, "Portal updates", NotificationManager.IMPORTANCE_DEFAULT);
        channel.setDescription("Unread updates from the signed-in portal");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        context.getSystemService(NotificationManager.class).createNotificationChannel(channel);
    }

    static void update(Context activity, int unread) {
        post(activity, unread, false);
    }

    static void post(Context activity, int unread, boolean appointment) {
        int id = appointment ? 813 : ID;
        NotificationManager manager = activity.getSystemService(NotificationManager.class);
        if (unread <= 0) { manager.cancel(id); return; }
        if (Build.VERSION.SDK_INT >= 33 && activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        ensureChannel(activity);
        if (!manager.areNotificationsEnabled()) return;
        Intent open = new Intent(activity, MainActivity.class)
            .putExtra("alerts", true).putExtra("appointments", appointment).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent tap = PendingIntent.getActivity(activity, id, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        manager.notify(id, new Notification.Builder(activity, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("Aarogya Drishti")
            .setContentText(appointment ? "A saved appointment is coming up. Tap to check its current status." : "You have unread portal updates. Tap to review.")
            .setVisibility(Notification.VISIBILITY_PRIVATE)
            .setNumber(Math.min(unread, 999)).setAutoCancel(true)
            .setContentIntent(tap).build());
    }
}
