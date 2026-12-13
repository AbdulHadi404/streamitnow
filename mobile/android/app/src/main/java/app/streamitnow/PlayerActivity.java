package app.streamitnow;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.ProgressBar;
import android.widget.SeekBar;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.interfaces.IMedia;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;

/** Plays one file from the engine with libVLC, which handles MKV, HEVC, AC3/DTS and embedded subtitles. */
public class PlayerActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private LibVLC vlc;
    private MediaPlayer player;
    private View controls;
    private ProgressBar spinner;
    private SeekBar seek;
    private TextView time, duration, error;
    private ImageButton playPause;
    private boolean seeking;
    private boolean fill;
    private long length;
    private final ArrayList<String> subUrls = new ArrayList<>();
    private final ArrayList<String> subNames = new ArrayList<>();
    private final HashMap<Integer, Integer> subIds = new HashMap<>(); // subtitle file index -> track id
    private int pendingSub = -1;
    private final Runnable hide = () -> showControls(false);

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        setContentView(R.layout.activity_player);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();

        Intent in = getIntent();
        ((TextView) findViewById(R.id.title)).setText(in.getStringExtra("title"));
        controls = findViewById(R.id.controls);
        spinner = findViewById(R.id.spinner);
        seek = findViewById(R.id.seek);
        time = findViewById(R.id.time);
        duration = findViewById(R.id.duration);
        error = findViewById(R.id.error);
        playPause = findViewById(R.id.play);

        ArrayList<String> options = new ArrayList<>();
        options.add("--network-caching=3000");
        options.add("--audio-time-stretch");
        vlc = new LibVLC(this, options);
        player = new MediaPlayer(vlc);
        player.attachViews(findViewById(R.id.video), null, true, false);

        Media media = new Media(vlc, Uri.parse(in.getStringExtra("url")));
        media.setHWDecoderEnabled(true, false);
        double start = in.getDoubleExtra("start", 0);
        if (start > 1) media.addOption(":start-time=" + start);
        // Subtitle files from the torrent. Each is loaded when picked, so the menu names stay in order.
        try {
            JSONArray subs = new JSONArray(in.getStringExtra("subtitles"));
            for (int i = 0; i < subs.length(); i++) {
                JSONObject s = subs.getJSONObject(i);
                subUrls.add(s.getString("url"));
                subNames.add(subtitleLabel(s.optString("name"), in.getStringExtra("title")));
            }
        } catch (Exception ignored) {
        }
        player.setMedia(media);
        media.release();
        player.setEventListener(this::onEvent);
        player.play();

        findViewById(R.id.video_area).setOnClickListener(v -> showControls(controls.getVisibility() != View.VISIBLE));
        findViewById(R.id.back).setOnClickListener(v -> finish());
        playPause.setOnClickListener(v -> {
            if (player.isPlaying()) player.pause();
            else player.play();
            bump();
        });
        findViewById(R.id.rewind).setOnClickListener(v -> skip(-10_000));
        findViewById(R.id.forward).setOnClickListener(v -> skip(10_000));
        findViewById(R.id.audio).setOnClickListener(v -> pickTrack(false));
        findViewById(R.id.subs).setOnClickListener(v -> pickTrack(true));
        findViewById(R.id.aspect).setOnClickListener(v -> {
            fill = !fill;
            player.setVideoScale(fill ? MediaPlayer.ScaleType.SURFACE_FILL : MediaPlayer.ScaleType.SURFACE_BEST_FIT);
            bump();
        });
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onProgressChanged(SeekBar s, int p, boolean user) {
                if (user && length > 0) time.setText(format(length * p / 1000));
            }

            public void onStartTrackingTouch(SeekBar s) {
                seeking = true;
                main.removeCallbacks(hide);
            }

            public void onStopTrackingTouch(SeekBar s) {
                seeking = false;
                if (length > 0) player.setTime(length * s.getProgress() / 1000);
                bump();
            }
        });
        showControls(true);
    }

    private void onEvent(MediaPlayer.Event e) {
        switch (e.type) {
            case MediaPlayer.Event.Buffering:
                boolean waiting = e.getBuffering() < 100f;
                spinner.setVisibility(waiting ? View.VISIBLE : View.GONE);
                playPause.setVisibility(waiting ? View.INVISIBLE : View.VISIBLE);
                break;
            case MediaPlayer.Event.Playing:
                spinner.setVisibility(View.GONE);
                playPause.setVisibility(View.VISIBLE);
                playPause.setImageResource(R.drawable.ic_pause);
                bump();
                break;
            case MediaPlayer.Event.Paused:
                playPause.setImageResource(R.drawable.ic_play);
                showControls(true);
                break;
            case MediaPlayer.Event.LengthChanged:
                length = e.getLengthChanged();
                duration.setText(format(length));
                break;
            case MediaPlayer.Event.TimeChanged:
                if (!seeking) {
                    long t = e.getTimeChanged();
                    time.setText(format(t));
                    if (length > 0) seek.setProgress((int) (t * 1000 / length));
                }
                break;
            case MediaPlayer.Event.ESAdded:
                if (pendingSub >= 0 && e.getEsChangedType() == IMedia.Track.Type.Text) {
                    subIds.put(pendingSub, e.getEsChangedID());
                    pendingSub = -1;
                }
                break;
            case MediaPlayer.Event.EndReached:
                finish();
                break;
            case MediaPlayer.Event.EncounteredError:
                spinner.setVisibility(View.GONE);
                playPause.setVisibility(View.VISIBLE);
                error.setText("This file could not be played.");
                error.setVisibility(View.VISIBLE);
                showControls(true);
                break;
        }
    }

    private void skip(long ms) {
        long t = Math.max(0, player.getTime() + ms);
        if (length > 0) t = Math.min(t, length - 1000);
        player.setTime(t);
        bump();
    }

    /** "Movie.en.srt" next to "Movie.mp4" becomes "English"; anything else keeps its file name. */
    static String subtitleLabel(String file, String video) {
        String name = file.replaceAll("\\.[^.]+$", "");
        String base = video == null ? "" : video.replaceAll("\\.[^.]+$", "");
        if (!base.isEmpty() && name.toLowerCase(Locale.ROOT).startsWith(base.toLowerCase(Locale.ROOT)) && name.length() > base.length()) {
            String rest = name.substring(base.length()).replaceAll("^[ ._-]+", "");
            if (rest.matches("[A-Za-z]{2,3}")) {
                String lang = new Locale(rest.toLowerCase(Locale.ROOT)).getDisplayLanguage();
                return lang.isEmpty() || lang.equalsIgnoreCase(rest) ? rest : lang;
            }
            if (!rest.isEmpty()) return rest;
        }
        return file;
    }

    private void pickTrack(boolean subtitles) {
        if (subtitles) {
            pickSubtitles();
            return;
        }
        MediaPlayer.TrackDescription[] tracks = player.getAudioTracks();
        if (tracks == null || tracks.length == 0) {
            new AlertDialog.Builder(this).setMessage("No audio tracks").setPositiveButton("OK", null).show();
            return;
        }
        int current = player.getAudioTrack();
        String[] names = new String[tracks.length];
        int checked = -1;
        for (int i = 0; i < tracks.length; i++) {
            names[i] = tracks[i].id == -1 ? "Off" : tracks[i].name;
            if (tracks[i].id == current) checked = i;
        }
        main.removeCallbacks(hide);
        new AlertDialog.Builder(this)
                .setTitle("Audio")
                .setSingleChoiceItems(names, checked, (d, which) -> {
                    player.setAudioTrack(tracks[which].id);
                    d.dismiss();
                    bump();
                })
                .setOnDismissListener(d -> bump())
                .show();
    }

    /** Off, the file's own subtitle tracks, then the subtitle files in the torrent. */
    private void pickSubtitles() {
        ArrayList<String> names = new ArrayList<>();
        ArrayList<Runnable> actions = new ArrayList<>();
        int current = player.getSpuTrack();
        int checked = 0;
        names.add("Off");
        actions.add(() -> player.setSpuTrack(-1));
        MediaPlayer.TrackDescription[] tracks = player.getSpuTracks();
        if (tracks != null) {
            for (MediaPlayer.TrackDescription t : tracks) {
                if (t.id == -1 || subIds.containsValue(t.id)) continue;
                if (t.id == current) checked = names.size();
                names.add(t.name);
                actions.add(() -> player.setSpuTrack(t.id));
            }
        }
        for (int i = 0; i < subUrls.size(); i++) {
            final int index = i;
            Integer id = subIds.get(i);
            if (id != null && id == current) checked = names.size();
            names.add(subNames.get(i));
            actions.add(() -> {
                Integer known = subIds.get(index);
                if (known != null) {
                    player.setSpuTrack(known);
                } else {
                    pendingSub = index;
                    player.addSlave(IMedia.Slave.Type.Subtitle, Uri.parse(subUrls.get(index)), true);
                }
            });
        }
        if (names.size() == 1) {
            new AlertDialog.Builder(this).setMessage("No subtitles").setPositiveButton("OK", null).show();
            return;
        }
        main.removeCallbacks(hide);
        new AlertDialog.Builder(this)
                .setTitle("Subtitles")
                .setSingleChoiceItems(names.toArray(new String[0]), checked, (d, which) -> {
                    actions.get(which).run();
                    d.dismiss();
                    bump();
                })
                .setOnDismissListener(d -> bump())
                .show();
    }

    private void showControls(boolean show) {
        controls.setVisibility(show ? View.VISIBLE : View.GONE);
        main.removeCallbacks(hide);
        if (show) bump();
    }

    /** Hide the controls a few seconds after the last touch, while playing. */
    private void bump() {
        main.removeCallbacks(hide);
        if (player != null && player.isPlaying() && !seeking) main.postDelayed(hide, 3500);
    }

    private static String format(long ms) {
        long s = Math.max(0, ms / 1000);
        long h = s / 3600, m = (s % 3600) / 60, sec = s % 60;
        return h > 0 ? String.format(Locale.US, "%d:%02d:%02d", h, m, sec) : String.format(Locale.US, "%d:%02d", m, sec);
    }

    private void immersive() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (player != null) player.pause();
    }

    @Override
    public void finish() {
        // Tell the page where playback stopped, so it can resume there next time.
        if (player != null) {
            Intent out = new Intent()
                    .putExtra("key", getIntent().getStringExtra("key"))
                    .putExtra("tab", getIntent().getStringExtra("tab"))
                    .putExtra("position", player.getTime() / 1000.0)
                    .putExtra("duration", length / 1000.0);
            setResult(RESULT_OK, out);
        }
        super.finish();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (player != null) {
            player.setEventListener(null);
            player.stop();
            player.detachViews();
            player.release();
            player = null;
        }
        if (vlc != null) vlc.release();
        super.onDestroy();
    }
}
