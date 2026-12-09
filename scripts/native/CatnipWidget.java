package de.catnip.app;

// Catnip-Widget für Start- und Sperrbildschirm: minimalistische Übersicht, die jede Person auf ihrem Handy
// selbst zusammenstellt („＋ diese Aufgabe“, „＋ dieser Status“). Die Daten kommen mit der stillen
// Status-Nachricht (Schlüssel "widget", JSON) bzw. aus der App und liegen in den Statusleisten-Einstellungen.

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.text.TextUtils;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public class CatnipWidget extends AppWidgetProvider {
    static final int[] ROWS = {R.id.w_row0, R.id.w_row1, R.id.w_row2, R.id.w_row3, R.id.w_row4, R.id.w_row5, R.id.w_row6, R.id.w_row7};
    static final int[] DOTS = {R.id.w_dot0, R.id.w_dot1, R.id.w_dot2, R.id.w_dot3, R.id.w_dot4, R.id.w_dot5, R.id.w_dot6, R.id.w_dot7};
    static final int[] LABS = {R.id.w_lab0, R.id.w_lab1, R.id.w_lab2, R.id.w_lab3, R.id.w_lab4, R.id.w_lab5, R.id.w_lab6, R.id.w_lab7};
    static final int[] VALS = {R.id.w_val0, R.id.w_val1, R.id.w_val2, R.id.w_val3, R.id.w_val4, R.id.w_val5, R.id.w_val6, R.id.w_val7};
    static final long STALE_MS = 3L * 3600 * 1000;

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("catnip_widget", Context.MODE_PRIVATE);
    }

    /** Auswahl auf diesem Handy (Schlüssel "t:<id>", "c:<id>", "s:<id>", "e"); null = noch nichts gewählt (Standard). */
    static List<String> selection(Context c) {
        String s = prefs(c).getString("items", null);
        if (s == null) return null;
        List<String> out = new ArrayList<>();
        for (String x : s.split(",")) if (!x.trim().isEmpty()) out.add(x.trim());
        return out;
    }

    static void setSelection(Context c, List<String> keys) {
        prefs(c).edit().putString("items", TextUtils.join(",", keys)).apply();
        refreshAll(c);
    }

    static int count(Context c) {
        try {
            int[] ids = AppWidgetManager.getInstance(c).getAppWidgetIds(new ComponentName(c, CatnipWidget.class));
            return ids == null ? 0 : ids.length;
        } catch (Exception e) {
            return 0;
        }
    }

    static void refreshAll(Context c) {
        try {
            AppWidgetManager m = AppWidgetManager.getInstance(c);
            int[] ids = m.getAppWidgetIds(new ComponentName(c, CatnipWidget.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews v = build(c);
            for (int id : ids) m.updateAppWidget(id, v);
        } catch (Exception ignored) {}
    }

    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        RemoteViews v = build(c);
        for (int id : ids) m.updateAppWidget(id, v);
    }

    static String key(JSONObject o) {
        String k = o.optString("k", "");
        String id = o.optString("id", "");
        return id.isEmpty() ? k : k + ":" + id;
    }

    static int dotRes(JSONObject o) {
        if (!o.has("l")) return R.drawable.catnip_dot_none;
        switch (o.optInt("l", -1)) {
            case 0: return R.drawable.catnip_dot_0;
            case 1: return R.drawable.catnip_dot_1;
            case 2: return R.drawable.catnip_dot_2;
            case 3: return R.drawable.catnip_dot_3;
            case 5: return R.drawable.catnip_dot_done;
            case -2: return R.drawable.catnip_dot_off;
            default: return R.drawable.catnip_dot_open;
        }
    }

    static RemoteViews build(Context c) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.catnip_widget);

        // Antippen öffnet die App
        Intent open = c.getPackageManager().getLaunchIntentForPackage(c.getPackageName());
        if (open == null) open = new Intent(c, MainActivity.class);
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        v.setOnClickPendingIntent(R.id.w_root, PendingIntent.getActivity(c, 7, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));

        SharedPreferences sp = StatusNotifier.prefs(c);
        String json = sp.getString("widget", null);
        long at = sp.getLong("widget_at", 0);
        List<JSONObject> rows = new ArrayList<>();
        try {
            if (json != null) {
                JSONArray items = new JSONObject(json).getJSONArray("items");
                List<String> sel = selection(c);
                Set<String> want = sel == null ? null : new HashSet<>(sel);
                for (int i = 0; i < items.length() && rows.size() < ROWS.length; i++) {
                    JSONObject o = items.getJSONObject(i);
                    String k = o.optString("k", "");
                    boolean show;
                    if (want != null) show = want.contains(key(o));
                    // Standard, solange nichts gewählt ist: Aufgaben mit Ampel + nächster Termin
                    else show = ("t".equals(k) && o.optInt("l", -1) >= 0 && o.optInt("l", -1) <= 3) || "e".equals(k);
                    if (show) rows.add(o);
                }
            }
        } catch (Exception ignored) {}

        for (int i = 0; i < ROWS.length; i++) {
            if (i >= rows.size()) { v.setViewVisibility(ROWS[i], View.GONE); continue; }
            JSONObject o = rows.get(i);
            v.setViewVisibility(ROWS[i], View.VISIBLE);
            v.setImageViewResource(DOTS[i], dotRes(o));
            v.setTextViewText(LABS[i], o.optString("i", "") + "  " + o.optString("n", ""));
            v.setTextViewText(VALS[i], o.optString("v", ""));
            boolean off = o.optInt("l", 0) == -2;
            v.setTextColor(LABS[i], off ? Color.parseColor("#7E7391") : Color.parseColor("#EEE8F7"));
        }

        if (rows.isEmpty()) {
            v.setViewVisibility(R.id.w_empty, View.VISIBLE);
            v.setTextViewText(R.id.w_empty, json == null ? "🐾 Catnip einmal öffnen" : "🐾 In Catnip unter Mehr → Widget auswählen");
        } else {
            v.setViewVisibility(R.id.w_empty, View.GONE);
        }

        // Alt? (kein Netz, Handy schläft tief) – dann klein den Stand anzeigen
        if (at > 0 && System.currentTimeMillis() - at > STALE_MS && !rows.isEmpty()) {
            v.setViewVisibility(R.id.w_stale, View.VISIBLE);
            v.setTextViewText(R.id.w_stale, "Stand " + new SimpleDateFormat("d.M. HH:mm", Locale.GERMANY).format(new Date(at)));
        } else {
            v.setViewVisibility(R.id.w_stale, View.GONE);
        }
        return v;
    }
}
