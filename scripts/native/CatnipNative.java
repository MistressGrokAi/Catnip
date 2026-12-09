package de.catnip.app;

// Capacitor-Plugin "CatnipNative": Versionsinfo, Update-Installation und Statusleiste.

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

@CapacitorPlugin(name = "CatnipNative")
public class CatnipNative extends Plugin {

    @PluginMethod
    public void info(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        try {
            android.content.pm.PackageInfo pi = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            o.put("versionCode", Build.VERSION.SDK_INT >= 28 ? (int) pi.getLongVersionCode() : pi.versionCode);
            o.put("versionName", pi.versionName);
        } catch (Exception ignored) {}
        boolean firebase;
        try {
            // Per Reflection, damit der Build auch ohne Firebase-Abhaengigkeit im App-Modul klappt
            Class<?> fa = Class.forName("com.google.firebase.FirebaseApp");
            java.util.List<?> apps = (java.util.List<?>) fa.getMethod("getApps", Context.class).invoke(null, c);
            firebase = apps != null && !apps.isEmpty();
        } catch (Throwable t) {
            firebase = false;
        }
        o.put("firebase", firebase);
        o.put("canInstall", Build.VERSION.SDK_INT < 26 || c.getPackageManager().canRequestPackageInstalls());
        o.put("status", true); // kann Statusleiste + Miau-Kanal
        o.put("widget", true); // hat das Start-/Sperrbildschirm-Widget
        call.resolve(o);
    }

    // Statusleiste: { enabled?: bool, title, text, icon_text, when, level, worst }
    @PluginMethod
    public void setStatus(PluginCall call) {
        Context c = getContext();
        try {
            StatusNotifier.ensureChannels(c);
            if (call.getData().has("enabled")) {
                StatusNotifier.prefs(c).edit().putBoolean("enabled", Boolean.TRUE.equals(call.getBoolean("enabled", true))).apply();
            }
            java.util.Map<String, String> m = new java.util.HashMap<>();
            for (String k : StatusNotifier.KEYS) {
                if (call.getData().has(k)) m.put(k, String.valueOf(call.getData().opt(k)));
            }
            if (!m.isEmpty()) StatusNotifier.update(c, m);
            else if (StatusNotifier.enabled(c)) StatusNotifier.show(c);
            else StatusNotifier.cancel(c);
            JSObject o = new JSObject();
            o.put("enabled", StatusNotifier.enabled(c));
            call.resolve(o);
        } catch (Exception ex) {
            call.reject("Statusleiste: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void statusInfo(PluginCall call) {
        JSObject o = new JSObject();
        o.put("enabled", StatusNotifier.enabled(getContext()));
        call.resolve(o);
    }

    // Widget: Auswahl auf diesem Handy lesen/setzen, aufs Startbildschirm legen
    @PluginMethod
    public void getWidget(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        java.util.List<String> sel = CatnipWidget.selection(c);
        JSArray a = new JSArray();
        if (sel != null) for (String s : sel) a.put(s);
        o.put("custom", sel != null);
        o.put("items", a);
        o.put("placed", CatnipWidget.count(c));
        boolean canPin = false;
        try { canPin = Build.VERSION.SDK_INT >= 26 && android.appwidget.AppWidgetManager.getInstance(c).isRequestPinAppWidgetSupported(); } catch (Exception ignored) {}
        o.put("canPin", canPin);
        call.resolve(o);
    }

    @PluginMethod
    public void setWidget(PluginCall call) {
        Context c = getContext();
        try {
            JSArray a = call.getArray("items");
            java.util.List<String> l = new java.util.ArrayList<>();
            if (a != null) for (int i = 0; i < a.length(); i++) {
                String s = a.getString(i);
                if (s != null && s.matches("^[a-z](:[a-z0-9]{1,40})?$")) l.add(s);
            }
            CatnipWidget.setSelection(c, l);
            JSObject o = new JSObject();
            o.put("placed", CatnipWidget.count(c));
            call.resolve(o);
        } catch (Exception ex) {
            call.reject("Widget: " + ex.getMessage());
        }
    }

    @PluginMethod
    public void pinWidget(PluginCall call) {
        Context c = getContext();
        try {
            if (Build.VERSION.SDK_INT < 26) { call.reject("Bitte lange auf den Startbildschirm drücken → Widgets → Catnip.", "unsupported"); return; }
            android.appwidget.AppWidgetManager m = android.appwidget.AppWidgetManager.getInstance(c);
            if (!m.isRequestPinAppWidgetSupported()) { call.reject("Bitte lange auf den Startbildschirm drücken → Widgets → Catnip.", "unsupported"); return; }
            boolean ok = m.requestPinAppWidget(new android.content.ComponentName(c, CatnipWidget.class), null, null);
            JSObject o = new JSObject();
            o.put("ok", ok);
            call.resolve(o);
        } catch (Exception ex) {
            call.reject("Widget: " + ex.getMessage());
        }
    }

    // Laedt die neue APK (mit Zugangscode) in den Cache und oeffnet die Android-Installation.
    @PluginMethod
    public void installUpdate(PluginCall call) {
        final Context c = getContext();
        if (Build.VERSION.SDK_INT >= 26 && !c.getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + c.getPackageName()));
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
            } catch (Exception ignored) {}
            call.reject("Bitte erst erlauben, dass Catnip Apps installieren darf, dann nochmal tippen.", "permission");
            return;
        }
        final String url = call.getString("url", "");
        final String token = call.getString("token", "");
        if (url == null || !url.startsWith("https://")) { call.reject("Adresse fehlt"); return; }
        new Thread(() -> {
            File dir = new File(c.getCacheDir(), "update");
            File f = new File(dir, "catnip-update.apk");
            HttpURLConnection con = null;
            try {
                dir.mkdirs();
                con = (HttpURLConnection) new URL(url).openConnection();
                con.setRequestProperty("Authorization", "Bearer " + token);
                con.setConnectTimeout(20000);
                con.setReadTimeout(120000);
                int code = con.getResponseCode();
                if (code >= 400) throw new Exception("HTTP " + code);
                try (InputStream in = con.getInputStream(); FileOutputStream out = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                Uri uri = androidx.core.content.FileProvider.getUriForFile(c, c.getPackageName() + ".fileprovider", f);
                Intent i = new Intent(Intent.ACTION_VIEW);
                i.setDataAndType(uri, "application/vnd.android.package-archive");
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                c.startActivity(i);
                JSObject o = new JSObject();
                o.put("bytes", f.length());
                call.resolve(o);
            } catch (Exception ex) {
                call.reject("Update fehlgeschlagen: " + ex.getMessage());
            } finally {
                if (con != null) con.disconnect();
            }
        }).start();
    }
}
