package de.catnip.app;

// Dauerhafte Benachrichtigung in der Statusleiste (wie bei Wetter-Apps):
// kleines Symbol mit Text (z. B. "3h" seit dem letzten Füttern), Titel/Text mit Ampel, Uhr zählt live hoch.
// Ausgeklappt eine Mini-Übersicht (eine Zeile pro Aufgabe, Katzen, nächster Termin, Vorrat) – auch auf dem Sperrbildschirm.
// Gespeist von stillen FCM-Datennachrichten (type=status) und von der App selbst (CatnipNative.setStatus).

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.graphics.drawable.IconCompat;

import java.util.Map;

public class StatusNotifier {
    static final String CH_STATUS = "overview";   // Standard-Wichtigkeit (lautlos), damit sie auf dem Sperrbildschirm steht
    static final String CH_STATUS_OLD = "status"; // alter Kanal (niedrige Wichtigkeit = auf dem Sperrbildschirm oft versteckt)
    static final String CH_MIAU = "miau";
    static final String CH_CARE = "care";
    static final int ID = 4711;
    static final String[] KEYS = {"title", "text", "icon_text", "when", "level", "worst", "lines", "widget"};

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("catnip_status", Context.MODE_PRIVATE);
    }

    static boolean enabled(Context c) {
        return prefs(c).getBoolean("enabled", true);
    }

    /** Kanäle anlegen (idempotent). Der Miau-Kanal spielt res/raw/miau. */
    static void ensureChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        if (nm.getNotificationChannel(CH_STATUS_OLD) != null) {
            try { nm.deleteNotificationChannel(CH_STATUS_OLD); } catch (Exception ignored) {}
        }
        if (nm.getNotificationChannel(CH_STATUS) == null) {
            NotificationChannel ch = new NotificationChannel(CH_STATUS, "Übersicht & Sperrbildschirm", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("Dauerhafte Mini-Übersicht: Futter, Katzenklo, Katzen, nächster Termin – auch auf dem Sperrbildschirm");
            ch.setShowBadge(false);
            ch.setSound(null, null);
            ch.enableVibration(false);
            ch.enableLights(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_MIAU) == null) {
            NotificationChannel ch = new NotificationChannel(CH_MIAU, "Miau", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Miau von deiner Schwester / deinem Bruder");
            Uri sound = Uri.parse(ContentResolver.SCHEME_ANDROID_RESOURCE + "://" + c.getPackageName() + "/raw/miau");
            ch.setSound(sound, new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 120, 80, 160});
            nm.createNotificationChannel(ch);
        }
        if (nm.getNotificationChannel(CH_CARE) == null) {
            NotificationChannel ch = new NotificationChannel(CH_CARE, "Pflege-Ampel", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Futter/Katzenklo wird gelb, rot oder schwarz");
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
    }

    /** Neue Daten speichern und anzeigen. */
    static void update(Context c, Map<String, String> data) {
        SharedPreferences.Editor e = prefs(c).edit();
        for (String k : KEYS) {
            String v = data.get(k);
            if (v != null) e.putString(k, v);
        }
        if (data.get("widget") != null) e.putLong("widget_at", System.currentTimeMillis());
        e.apply();
        show(c);
        CatnipWidget.refreshAll(c); // Widget auch bei ausgeschalteter Statusleiste aktuell halten
    }

    static void setEnabled(Context c, boolean on) {
        prefs(c).edit().putBoolean("enabled", on).apply();
        if (on) show(c); else cancel(c);
    }

    static void cancel(Context c) {
        try { NotificationManagerCompat.from(c).cancel(ID); } catch (Exception ignored) {}
    }

    static int levelColor(int lv) {
        switch (lv) {
            case 1: return Color.rgb(242, 200, 75);   // gelb
            case 2: return Color.rgb(239, 90, 82);    // rot
            case 3: return Color.rgb(20, 20, 20);     // schwarz
            default: return Color.rgb(76, 195, 138);  // grün
        }
    }

    static void show(Context c) {
        if (!enabled(c)) { cancel(c); return; }
        SharedPreferences p = prefs(c);
        String title = p.getString("title", null);
        if (title == null) return; // noch keine Daten
        ensureChannels(c);
        String text = p.getString("text", "");
        String iconText = p.getString("icon_text", "🐾");
        long when = 0;
        try { when = Long.parseLong(p.getString("when", "0")); } catch (Exception ignored) {}
        int lv = 0;
        try { lv = Integer.parseInt(p.getString("level", "0")); } catch (Exception ignored) {}

        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open == null) open = new Intent(c, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pi = PendingIntent.getActivity(c, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String lines = p.getString("lines", "");
        NotificationCompat.Style style;
        if (lines != null && !lines.trim().isEmpty()) {
            NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle().setBigContentTitle(title);
            int n = 0;
            for (String line : lines.split("\n")) {
                if (line.trim().isEmpty()) continue;
                if (++n > 9) break;
                inbox.addLine(line);
            }
            style = inbox;
        } else {
            style = new NotificationCompat.BigTextStyle().bigText(text);
        }

        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_STATUS)
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(style)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setShowWhen(when > 0)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setColor(levelColor(lv))
                .setContentIntent(pi);
        if (when > 0) {
            b.setWhen(when);
            b.setUsesChronometer(true); // zählt live hoch: Zeit seit dem letzten Mal
        }
        try {
            b.setSmallIcon(IconCompat.createWithBitmap(textIcon(iconText)));
        } catch (Throwable t) {
            b.setSmallIcon(c.getResources().getIdentifier("ic_stat_icon", "drawable", c.getPackageName()));
        }
        try {
            NotificationManagerCompat.from(c).notify(ID, b.build());
        } catch (SecurityException ignored) {
            // keine Benachrichtigungs-Erlaubnis
        }
    }

    /** Weißer Text auf transparentem Grund – Android färbt Statusleisten-Symbole selbst ein. */
    static Bitmap textIcon(String s) {
        if (s == null || s.isEmpty()) s = "•";
        int size = 96;
        Bitmap bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(bmp);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.WHITE);
        paint.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        paint.setTextAlign(Paint.Align.CENTER);
        float ts = s.length() <= 2 ? 80 : s.length() == 3 ? 62 : 48;
        paint.setTextSize(ts);
        Rect r = new Rect();
        paint.getTextBounds(s, 0, s.length(), r);
        // auf Breite einpassen
        if (r.width() > size - 4) {
            paint.setTextSize(ts * (size - 4) / (float) r.width());
            paint.getTextBounds(s, 0, s.length(), r);
        }
        float y = size / 2f - r.exactCenterY();
        cv.drawText(s, size / 2f, y, paint);
        return bmp;
    }
}
