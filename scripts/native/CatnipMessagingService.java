package de.catnip.app;

// Erweitert den FCM-Dienst des Capacitor-Push-Plugins:
// stille Datennachrichten mit type=status aktualisieren die Statusleiste, alles andere läuft normal weiter.

import androidx.annotation.NonNull;

import com.google.firebase.messaging.RemoteMessage;

import java.util.Map;

public class CatnipMessagingService extends com.capacitorjs.plugins.pushnotifications.MessagingService {

    @Override
    public void onCreate() {
        super.onCreate();
        try { StatusNotifier.ensureChannels(this); } catch (Exception ignored) {}
    }

    @Override
    public void onMessageReceived(@NonNull RemoteMessage remoteMessage) {
        try {
            Map<String, String> data = remoteMessage.getData();
            if (data != null && "status".equals(data.get("type"))) {
                StatusNotifier.update(this, data);
                return; // nicht an die App weiterreichen
            }
        } catch (Exception ignored) {}
        super.onMessageReceived(remoteMessage);
    }
}
