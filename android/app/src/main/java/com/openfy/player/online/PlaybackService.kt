package com.openfy.player.online

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Binder
import android.os.IBinder
import android.os.Process
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.session.DefaultMediaNotificationProvider
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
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
    private val graph by lazy { OnlineGraph.get(applicationContext) }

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
            if (spec.uri.scheme != "openfy-audio") throw FileNotFoundException()
            val name = Validation.audioFile(spec.uri.schemeSpecificPart)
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
        playback = NativePlayer(engine, equalizer, graph)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        session = MediaLibrarySession.Builder(this, playback.controls, Library())
            .setSessionActivity(open).build()
        addSession(session)
    }

    override fun onBind(intent: Intent?): IBinder? =
        if (intent?.action == LOCAL) LocalBinder() else super.onBind(intent)

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession = session

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!playback.active) {
            playback.stop()
            stopSelf()
        }
    }

    override fun onDestroy() {
        removeSession(session)
        session.release()
        playback.release()
        super.onDestroy()
    }

    private inner class Library : MediaLibrarySession.Callback {
        override fun onConnectAsync(
            session: MediaSession,
            controller: MediaSession.ControllerInfo
        ): ListenableFuture<MediaSession.ConnectionResult> {
            if (controller.uid != Process.myUid() && controller.uid != Process.SYSTEM_UID &&
                !controller.isTrusted) return Futures.immediateFuture(MediaSession.ConnectionResult.reject())
            val commands = Player.Commands.Builder().addAllCommands()
                .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
                .remove(Player.COMMAND_SET_MEDIA_ITEM)
                .remove(Player.COMMAND_SET_SHUFFLE_MODE)
                .remove(Player.COMMAND_SET_SPEED_AND_PITCH)
                .build()
            val result = MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
                .setAvailablePlayerCommands(commands).build()
            return Futures.immediateFuture(result)
        }

        override fun onGetLibraryRoot(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            params: LibraryParams?
        ): ListenableFuture<LibraryResult<MediaItem>> {
            val root = MediaItem.Builder().setMediaId("root").setMediaMetadata(
                MediaMetadata.Builder().setTitle("OpenFy").setIsBrowsable(true).setIsPlayable(false).build()
            ).build()
            return Futures.immediateFuture(LibraryResult.ofItem(root, params))
        }

        override fun onGetChildren(
            session: MediaLibrarySession,
            browser: MediaSession.ControllerInfo,
            parentId: String,
            page: Int,
            pageSize: Int,
            params: LibraryParams?
        ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
            Futures.immediateFuture(LibraryResult.ofItemList(emptyList(), params))
    }
}
