package app.streamitnow;

import android.app.Service;
import android.content.Intent;
import android.os.IBinder;
import android.webkit.WebStorage;

import app.streamitnow.engine.Engine;

/**
 * Runs while the app is open, so it hears when the user swipes the app away: then every torrent is
 * closed and what unpinned tabs downloaded is deleted. If the system ends the app another way, the
 * engine deletes those folders the next time it starts.
 */
public class EngineService extends Service {
    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_NOT_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        Engine.stop();
        WebStorage.getInstance().deleteAllData();
        stopSelf();
        System.exit(0);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
