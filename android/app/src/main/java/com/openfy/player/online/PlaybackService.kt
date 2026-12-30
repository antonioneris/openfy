package com.openfy.player.online

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Binder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import com.openfy.player.MainActivity
import com.openfy.player.R
import java.io.FileNotFoundException

@OptIn(UnstableApi::class)
class PlaybackService : MediaLibraryService() {
    companion object {
        const val LOCAL = "com.openfy.player.LOCAL_PLAYBACK"
    }

    inner class LocalBinder : Binder() {
        val player get() = playback
    }

    private lateinit var session: MediaLibrarySession
    private lateinit var playback: NativePlayer
    private lateinit var car: CarSession
    private lateinit var wakeLock: PowerManager.WakeLock
    private val graph by lazy { OnlineGraph.get(applicationContext) }
    private val main = Handler(Looper.getMainLooper())

    private val onJob: (Job) -> Unit = { job ->
        // The player's own lock only covers what plays.
        if (job.state == JobState.RUNNING && !DownloadService.running) wakeLock.acquire(60_000)
        when (job.state) {
            JobState.DONE -> job.result?.let { result ->
                main.post { playback.downloaded(job.videoId, result.file.audioFile) }
            }
            JobState.FAILED -> main.post { car.refresh() }
            else -> Unit
        }
    }

    private val retry = Runnable { graph.engine.start() }

    /** Goes on with the queue when the system refused the download service. */
    private val onIdle: () -> Unit = {
        main.post {
            main.removeCallbacks(retry)
            if (!DownloadService.running && !graph.engine.paused) {
                graph.engine.queue.readyIn()?.let { main.postDelayed(retry, it) }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        val notification = DefaultMediaNotificationProvider.Builder(this)
            .setNotificationId(3102)
            .setChannelId("openfy-playback")
            .setChannelName(R.string.playback_channel)
            .build()
        notification.setSmallIcon(R.drawable.ic_notification)
        setMediaNotificationProvider(notification)

        val equalizer = EqualizerProcessor()
        val renderers = object : DefaultRenderersFactory(this) {
            override fun buildAudioSink(
                context: Context,
                enableFloatOutput: Boolean,
                enableAudioOutputPlaybackParams: Boolean
            ): AudioSink = DefaultAudioSink.Builder(context)
                .setAudioProcessors(arrayOf(equalizer))
                .build()
        }
        val source = ResolvingDataSource.Factory(DefaultDataSource.Factory(this)) { spec ->
            val name = when (spec.uri.scheme) {
                "openfy-audio" -> Validation.audioFile(spec.uri.schemeSpecificPart)
                // Waits here, on the loading thread, for the download.
                "openfy-online" -> graph.online.audio(Validation.videoId(spec.uri.schemeSpecificPart))
                else -> throw FileNotFoundException()
            }
            graph.folder.pin(name)
            if (graph.store.find(name) == null) throw FileNotFoundException()
            spec.withUri(Uri.parse(graph.audioUri(name)))
        }
        val audio = AudioAttributes.Builder().setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC).build()
        val engine = ExoPlayer.Builder(this, renderers)
            .setMediaSourceFactory(DefaultMediaSourceFactory(source))
            .setAudioAttributes(audio, true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .setMaxSeekToPreviousPositionMs(3000)
            .build()
        playback = NativePlayer(engine, equalizer, graph, { car.showButtons() }, { car.problem(it) })
        car = CarSession(this, graph.library, graph.online, graph.thumbnails, graph.saved, playback, graph.carWorker)
        playback.queue.artwork = car::artwork
        playback.restore()
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        session = MediaLibrarySession.Builder(this, playback.controls, car)
            .setSessionActivity(open).setCommandButtonsForMediaItems(car.itemButtons).build()
        addSession(session)
        car.attach(session)

        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OpenFy:car-downloads")
        wakeLock.setReferenceCounted(false)
        graph.playerAlive = true
        graph.jobListeners.add(onJob)
        graph.engine.idleListeners.add(onIdle)
    }

    override fun onBind(intent: Intent?): IBinder? =
        if (intent?.action == LOCAL) LocalBinder() else super.onBind(intent)

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!playback.active) {
            playback.rest()
            stopSelf()
        }
    }

    override fun onDestroy() {
        graph.playerAlive = false
        graph.jobListeners.remove(onJob)
        graph.engine.idleListeners.remove(onIdle)
        main.removeCallbacksAndMessages(null)
        if (!DownloadService.running) graph.engine.pause()
        if (wakeLock.isHeld) wakeLock.release()
        graph.carWorker.execute { graph.thumbnails.clear() }
        car.release()
        removeSession(session)
        session.release()
        playback.release()
        super.onDestroy()
    }
}
