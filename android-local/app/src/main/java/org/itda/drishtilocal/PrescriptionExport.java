package org.itda.drishtilocal;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.util.Base64;
import android.widget.Toast;
import java.io.OutputStream;
import java.io.IOException;
import java.util.Arrays;

final class PrescriptionExport {
    static final int SAVE = 251;
    private final Activity activity;
    private byte[] pending;
    PrescriptionExport(Activity activity) { this.activity = activity; }

    private void message(String text) {
        Toast.makeText(activity.getApplicationContext(), text, Toast.LENGTH_LONG).show();
    }
    void choose(String encoded) {
        if (pending != null) return;
        try {
            if (encoded == null || encoded.length() > 8_388_608) throw new IllegalArgumentException();
            pending = Base64.decode(encoded, Base64.NO_WRAP);
            if (pending.length < 5 || pending[0]!='%' || pending[1]!='P' || pending[2]!='D' || pending[3]!='F' || pending[4]!='-') throw new IllegalArgumentException();
            Intent save = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("application/pdf").putExtra(Intent.EXTRA_TITLE, "Drishti-prescription.pdf");
            activity.startActivityForResult(save, SAVE);
        } catch (RuntimeException error) {
            clear();
            message("Could not open the PDF save dialog. Please try again.");
        }
    }

    void finish(Uri destination) {
        if (destination == null || !"content".equals(destination.getScheme())) { clear(); return; }
        if (pending == null) { message("Please download the prescription again."); return; }
        final byte[] bytes = pending;
        pending = null;
        new Thread(() -> {
            boolean saved = false;
            try (OutputStream stream = activity.getContentResolver().openOutputStream(destination, "w")) {
                if (stream == null) throw new IOException();
                stream.write(bytes);
                stream.flush();
                saved = true;
            } catch (IOException | RuntimeException error) { saved = false; }
            finally { Arrays.fill(bytes, (byte) 0); }
            String result = saved ? "Prescription PDF saved to the selected folder." : "Could not save the PDF. Try a different folder.";
            activity.runOnUiThread(() -> message(result));
        }, "DrishtiPdf").start();
    }

    void clear() {
        if (pending != null) Arrays.fill(pending, (byte) 0);
        pending = null;
    }
}
