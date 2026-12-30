package com.openfy.player.online

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioManager
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.media.MediaMetadata
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.openfy.player.MainActivity
import com.openfy.player.R

class PlaybackService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private lateinit var session: MediaSession
    private val timeout = Runnable { stopSelf() }
    private val noisy = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            if (intent.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && latest?.playing == true) {
                send?.invoke("pause", null)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        active = this
        if (Build.VERSION.SDK_INT >= 26) {
            val notifications = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            notifications.createNotificationChannel(
                NotificationChannel(CHANNEL, "Reprodução", NotificationManager.IMPORTANCE_LOW)
            )
        }
        session = MediaSession(this, "OpenFy")
        session.setCallback(object : MediaSession.Callback() {
            override fun onPlay() { send?.invoke("play", null) }
            override fun onPause() { send?.invoke("pause", null) }
            override fun onSkipToNext() { send?.invoke("next", null) }
            override fun onSkipToPrevious() { send?.invoke("previous", null) }
            override fun onSeekTo(pos: Long) {
                val duration = latest?.duration ?: return
                if (duration > 0) send?.invoke("seek", pos.coerceIn(0, duration) / 1000.0)
            }
        }, handler)
        session.isActive = true
        ContextCompat.registerReceiver(this, noisy, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
            ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        starting = false
        when (val action = intent?.action) {
            "play", "pause", "next", "previous" -> send?.invoke(action, null)
        }
        refresh()
        return START_NOT_STICKY
    }

    private fun button(icon: Int, label: String, action: String): Notification.Action {
        val intent = Intent(this, PlaybackService::class.java).setAction(action)
        val pending = PendingIntent.getService(this, 0, intent, PendingIntent.FLAG_IMMUTABLE)
        return Notification.Action.Builder(icon, label, pending).build()
    }

    /** Stopped before it could start: the system still demands a notification first. */
    private fun dismiss() {
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
            else Notification.Builder(this)
        try {
            ServiceCompat.startForeground(this, ID, builder.setSmallIcon(R.drawable.ic_notification).build(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } catch (_: IllegalStateException) {
            // Nothing to show anyway.
        } catch (_: SecurityException) {
            // Same.
        }
        stopSelf()
    }

    private fun refresh() {
        val state = latest ?: return dismiss()
        handler.removeCallbacks(timeout)
        if (!state.playing) handler.postDelayed(timeout, 600000L)
        val metadata = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, state.title)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, state.artist)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, state.album)
            .putLong(MediaMetadata.METADATA_KEY_DURATION, state.duration)
        cover?.let { metadata.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it) }
        session.setMetadata(metadata.build())
        var actions = PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE
        if (state.duration > 0) actions = actions or PlaybackState.ACTION_SEEK_TO
        if (state.hasNext) actions = actions or PlaybackState.ACTION_SKIP_TO_NEXT
        if (state.hasPrevious) actions = actions or PlaybackState.ACTION_SKIP_TO_PREVIOUS
        session.setPlaybackState(PlaybackState.Builder().setActions(actions)
            .setState(if (state.playing) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED,
                state.position, if (state.playing) 1f else 0f, SystemClock.elapsedRealtime()).build())

        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
            else Notification.Builder(this)
        builder.setSmallIcon(R.drawable.ic_notification).setContentTitle(state.title)
            .setContentText(state.artist).setContentIntent(open).setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC).setOngoing(state.playing)
        cover?.let { builder.setLargeIcon(it) }
        val compact = mutableListOf<Int>()
        if (state.hasPrevious) {
            compact.add(compact.size)
            builder.addAction(button(android.R.drawable.ic_media_previous, "Anterior", "previous"))
        }
        compact.add(compact.size)
        builder.addAction(if (state.playing) button(android.R.drawable.ic_media_pause, "Pausar", "pause")
            else button(android.R.drawable.ic_media_play, "Tocar", "play"))
        if (state.hasNext) {
            compact.add(compact.size)
            builder.addAction(button(android.R.drawable.ic_media_next, "Próxima", "next"))
        }
        builder.setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken)
            .setShowActionsInCompactView(*compact.toIntArray()))
        try {
            ServiceCompat.startForeground(this, ID, builder.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } catch (_: IllegalStateException) {
            stopSelf()
        } catch (_: SecurityException) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        handler.removeCallbacks(timeout)
        unregisterReceiver(noisy)
        session.release()
        stopForeground(STOP_FOREGROUND_REMOVE)
        active = null
        super.onDestroy()
    }

    companion object {
        private const val CHANNEL = "openfy-playback"
        private const val ID = 3102
        private var active: PlaybackService? = null
        private var starting = false
        private var latest: Playback? = null
        private var cover: Bitmap? = null
        private var send: ((String, Double?) -> Unit)? = null

        private fun decode(data: String): Bitmap? {
            if (data.isEmpty()) return null
            val bytes = Base64.decode(data, Base64.NO_WRAP)
            val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
            if (options.outMimeType != "image/jpeg" || options.outWidth !in 1..320 || options.outHeight !in 1..320) {
                throw OnlineException(ErrorCode.INVALID_INPUT)
            }
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: throw OnlineException(ErrorCode.INVALID_INPUT)
        }

        // All state and service callbacks run on the main looper.
        fun update(context: Context, state: Playback, listener: (String, Double?) -> Unit) {
            state.cover?.let { cover = decode(it) }
            latest = state.copy(cover = null)
            send = listener
            if (active != null) {
                active?.refresh()
            } else if (state.playing && !starting) {
                try {
                    ContextCompat.startForegroundService(context, Intent(context, PlaybackService::class.java))
                    starting = true
                } catch (_: IllegalStateException) {
                    // Includes ForegroundServiceStartNotAllowedException on Android 12+.
                } catch (_: SecurityException) {
                    // The WebView can still play.
                }
            }
        }

        fun stop(context: Context) {
            latest = null
            cover = null
            send = null
            // Stopping a service that is still starting crashes the app; it stops itself instead.
            if (!starting) context.stopService(Intent(context, PlaybackService::class.java))
        }
    }
}
