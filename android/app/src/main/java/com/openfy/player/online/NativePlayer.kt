package com.openfy.player.online

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.ForwardingPlayer
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import java.io.FileNotFoundException
import java.util.concurrent.CopyOnWriteArraySet
import org.json.JSONArray
import org.json.JSONObject

@OptIn(UnstableApi::class)
class NativePlayer(
    private val engine: ExoPlayer,
    private val equalizer: EqualizerProcessor,
    private val graph: OnlineGraph,
    private val onState: () -> Unit = {},
    /** Why the song stopped, or null once that is over. */
    private val onProblem: (ErrorCode?) -> Unit = {}
) : Player.Listener {
    val queue = PlayerQueue(engine)
    val listeners = mutableSetOf<(String, JSONObject) -> Unit>()
    private val handler = Handler(Looper.getMainLooper())
    private val timer = SleepTimer()
    private val listening = Listening { track, millis, play, at ->
        graph.listeningWorker.execute {
            try {
                graph.listening.record(track, millis, play, at)
            } catch (error: java.io.IOException) {
                android.util.Log.w("OpenFy", "Listening write failed", error)
            }
        }
    }
    val guitar = Guitar(engine, graph.settings, queue)
    private var pinned: String? = null
    private var lastItem: String? = null
    private val recent = ArrayDeque<String>()
    private var failed = false
    private var savedRevision = -1L
    private var savedPlace: Any? = null
    private var savedAt = 0L

    val active get() = engine.playWhenReady && engine.playbackState != Player.STATE_ENDED &&
        engine.playbackState != Player.STATE_IDLE

    /** Who hears of the verse, which the engine knows nothing about. */
    private val watching = CopyOnWriteArraySet<Player.Listener>()

    val controls: Player = object : ForwardingPlayer(engine) {
        override fun seekToPrevious() = queue.previous()
        override fun seekToPreviousMediaItem() = queue.previous()
        override fun seekToNext() = queue.next()
        override fun seekToNextMediaItem() = queue.next()
        override fun play() = resume()
        override fun setMediaItems(items: List<MediaItem>, index: Int, position: Long) =
            queue.load(items, index, position)
        override fun setMediaItem(item: MediaItem, position: Long) = queue.load(listOf(item), 0, position)
        override fun setShuffleModeEnabled(on: Boolean) = shuffle(on)
        override fun getShuffleModeEnabled() = queue.shuffle
        override fun addListener(listener: Player.Listener) {
            super.addListener(listener)
            watching.add(listener)
        }
        override fun removeListener(listener: Player.Listener) {
            super.removeListener(listener)
            watching.remove(listener)
        }
        override fun getMediaMetadata(): MediaMetadata {
            val metadata = super.getMediaMetadata()
            return verses.line?.let { metadata.buildUpon().setArtist(it).build() } ?: metadata
        }
        override fun setVolume(volume: Float) {
            timer.volume = volume
            tick()
        }
    }

    /** Shown by the session, so in the car and in the notification. */
    val verses = Verses(graph.library, graph.settings, graph.carWorker, engine, { queue.current }, ::showVerse, onState)

    private fun showVerse() {
        val metadata = controls.mediaMetadata
        watching.forEach { it.onMediaMetadataChanged(metadata) }
    }

    private val pulse = Runnable { tick() }

    init {
        engine.addListener(this)
        queue.suggest = {
            val library = graph.library.latest
            if (library.autoplay) library.tree.upNext(queue.current, recent) else emptyList()
        }
    }

    /** What was playing the last time, stopped. */
    fun restore() {
        val settings = JSONObject().put("volume", graph.settings.getFloat("volume", 1f).toDouble())
        try {
            graph.settings.getString("equalizer", null)?.let { settings.put("equalizer", JSONArray(it)) }
            Validation.options(settings).let { options ->
                options.volume?.let { timer.volume = it }
                options.equalizer?.let { equalizer.gains = it }
            }
        } catch (error: Exception) {
            android.util.Log.w("OpenFy", "Unreadable player settings", error)
        }
        engine.volume = timer.volume
        graph.saved.load()?.let {
            it.items.forEach(graph.online::remember)
            queue.restore(it)
            engine.repeatMode = repeatMode(it.repeat)
        }
    }

    private fun repeatMode(name: String) = when (name) {
        "one" -> Player.REPEAT_MODE_ONE
        "all" -> Player.REPEAT_MODE_ALL
        else -> Player.REPEAT_MODE_OFF
    }

    private val repeat get() = when (engine.repeatMode) {
        Player.REPEAT_MODE_ONE -> "one"
        Player.REPEAT_MODE_ALL -> "all"
        else -> "none"
    }

    fun shuffle(on: Boolean) {
        queue.reorder(on)
        holdAtEnd()
        changed()
    }

    /** Keeps the queue at once and the position every ten seconds, for a later start. */
    private fun save() {
        val place = listOf(engine.currentMediaItemIndex, engine.isPlaying, engine.repeatMode, queue.shuffle)
        val whole = savedRevision != queue.revision
        val now = SystemClock.elapsedRealtime()
        if (!whole && place == savedPlace && now - savedAt < 10_000) return
        savedPlace = place
        savedAt = now
        savedRevision = queue.revision
        // The list is only copied when it changed.
        val value = SavedPlayback(if (whole) queue.items else emptyList(), engine.currentMediaItemIndex,
            engine.currentPosition.coerceIn(0, 86_400_000), queue.shuffle, repeat, queue.original)
        graph.listeningWorker.execute {
            try {
                if (whole) graph.saved.save(value) else graph.saved.move(value)
            } catch (error: java.io.IOException) {
                android.util.Log.w("OpenFy", "Queue write failed", error)
            }
        }
    }

    fun state(includeItems: Boolean = false): JSONObject {
        val item = queue.current
        val state = JSONObject().put("revision", queue.revision)
            .put("index", if (item == null) -1 else engine.currentMediaItemIndex)
            .put("itemId", item?.itemId ?: JSONObject.NULL)
            .put("trackId", item?.trackId ?: JSONObject.NULL)
            .put("playing", engine.isPlaying)
            .put("position", if (item == null) 0.0 else engine.currentPosition / 1000.0)
            .put("at", System.currentTimeMillis())
            .put("duration", queue.duration() / 1000.0)
            .put("repeat", repeat).put("shuffle", queue.shuffle)
            .put("sleep", timer.target ?: JSONObject.NULL)
            .put("guitar", guitar.on).put("pitch", guitar.pitch).put("loop", guitar.json())
        if (includeItems) state.put("items", JSONArray(queue.items.map { it.json() }))
        return state
    }

    private fun changed() {
        save()
        guitar.update()
        verses.update()
        onState()
        if (listeners.isEmpty()) return
        val state = state()
        listeners.forEach { it("playerChanged", state) }
    }

    /** The page sets these when it opens; the car also plays without it. */
    private fun keep(options: PlayerOptions) {
        if (options.volume == null && options.equalizer == null) return
        graph.settings.edit().apply {
            options.volume?.let { putFloat("volume", it) }
            options.equalizer?.let { putString("equalizer", JSONArray(it).toString()) }
        }.apply()
    }

    fun options(options: PlayerOptions) {
        keep(options)
        options.volume?.let { timer.volume = it }
        options.equalizer?.let { equalizer.gains = it }
        guitar.options(options.guitar, options.pitch)
        options.shuffle?.let { queue.shuffle = it }
        options.repeat?.let { engine.repeatMode = repeatMode(it) }
        if (options.changeSleep) {
            timer.target = options.sleep
        }
        holdAtEnd()
        tick()
        changed()
    }

    private fun resume() {
        if (queue.current == null) return
        if (engine.playbackState == Player.STATE_ENDED) engine.seekTo(0)
        if (engine.playbackState == Player.STATE_IDLE) engine.prepare()
        engine.play()
    }

    fun command(value: JSONObject) {
        when (value.opt("action")) {
            "play" -> resume()
            "pause" -> engine.pause()
            "next" -> queue.next()
            "previous" -> queue.previous()
            "seek" -> {
                val position = Validation.position(value)
                if (queue.current != null) engine.seekTo(position)
            }
            "select" -> {
                val id = Validation.id(value, "itemId")
                val index = queue.items.indexOfFirst { it.itemId == id }
                if (index < 0) Validation.invalid("itemId")
                engine.seekTo(index, 0)
                resume()
            }
            "markLoop" -> mark()
            "setLoop" -> {
                val (a, b) = Validation.loop(value)
                guitar.set(a, b)
                changed()
            }
            "clearLoop" -> {
                guitar.clear()
                changed()
            }
            else -> Validation.invalid("action")
        }
    }

    fun mark() {
        guitar.mark()
        changed()
    }

    fun tune(semitones: Int) {
        if (!guitar.on) return
        guitar.options(null, (guitar.pitch + semitones).coerceIn(-Validation.MAX_PITCH, Validation.MAX_PITCH))
        changed()
    }

    private fun measure(restart: Boolean = false) {
        val current = queue.current
        // Until its download ends, a song has no place in the library to count for.
        val track = current?.takeIf { it.audioFile.isNotEmpty() }?.trackId
        listening.update(SystemClock.elapsedRealtime(), System.currentTimeMillis(),
            engine.isPlaying, track, restart || lastItem != current?.itemId)
        if (current != null && lastItem != current.itemId) {
            recent.addLast(current.trackId)
            if (recent.size > 10) recent.removeFirst()
        }
        lastItem = current?.itemId
    }

    private fun tick() {
        handler.removeCallbacks(pulse)
        measure()
        val remaining = timer.remaining(System.currentTimeMillis(),
            // A song in a loop has no end.
            if (guitar.repeats) 0 else queue.duration(), engine.currentPosition)
        if (remaining <= 0 && (timer.target != "end" || engine.isPlaying)) {
            expire()
            return
        }
        engine.volume = if (engine.isPlaying) timer.gain(remaining) else timer.volume
        if (engine.isPlaying) save()
        if (engine.isPlaying || timer.target is Long) {
            handler.postDelayed(pulse, if (remaining <= 5100) 50 else 500)
        }
    }

    /** The last song of a shuffled round stops the player, so a new order starts without the old first song. */
    private val endsRound get() = queue.shuffle && engine.repeatMode == Player.REPEAT_MODE_ALL &&
        engine.mediaItemCount > 0 && engine.currentMediaItemIndex == engine.mediaItemCount - 1

    private fun holdAtEnd() {
        val hold = timer.target == "end" || endsRound
        if (engine.pauseAtEndOfMediaItems != hold) engine.setPauseAtEndOfMediaItems(hold)
    }

    private fun expire() {
        timer.target = null
        holdAtEnd()
        engine.pause()
        engine.volume = timer.volume
        changed()
    }

    override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
        if (reason != Player.PLAY_WHEN_READY_CHANGE_REASON_END_OF_MEDIA_ITEM) return
        if (timer.target == "end") {
            expire()
        } else if (endsRound) {
            queue.restartShuffled()
            engine.play()
        }
    }

    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
        measure(reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT)
    }

    override fun onPlaybackStateChanged(playbackState: Int) {
        if (playbackState != Player.STATE_ENDED || queue.current == null) return
        if (timer.target == "end") expire()
        else if (!queue.advance()) engine.pause()
    }

    override fun onPlayerError(error: PlaybackException) {
        val item = queue.current ?: return
        engine.pause()
        val causes = Errors.chain(error)
        val code = causes.filterIsInstance<OnlinePlayException>().firstOrNull()?.code ?: if (error.errorCode == PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND ||
            causes.any { it is FileNotFoundException }) ErrorCode.NOT_FOUND else ErrorCode.UNKNOWN
        val event = JSONObject().put("itemId", item.itemId).put("trackId", item.trackId).put("code", code.name)
        listeners.forEach { it("playerError", event) }
        failed = true
        onProblem(code)
    }

    override fun onEvents(player: Player, events: Player.Events) {
        holdAtEnd()
        if (failed && engine.playerError == null) {
            failed = false
            onProblem(null)
        }
        val name = queue.current?.audioFile?.ifEmpty { null }
        if (pinned != name) {
            pinned = name
            graph.folder.pinCurrent(name)
        }
        val timingChanged = events.contains(Player.EVENT_IS_PLAYING_CHANGED) ||
            events.contains(Player.EVENT_POSITION_DISCONTINUITY) ||
            events.contains(Player.EVENT_MEDIA_ITEM_TRANSITION) ||
            events.contains(Player.EVENT_PLAYBACK_STATE_CHANGED)
        // The engine just told everyone the song's own artist.
        if (events.contains(Player.EVENT_MEDIA_METADATA_CHANGED) && verses.line != null) showVerse()
        if (timingChanged) tick()
        if (timingChanged || events.contains(Player.EVENT_TIMELINE_CHANGED) ||
            events.contains(Player.EVENT_REPEAT_MODE_CHANGED) ||
            events.contains(Player.EVENT_PLAY_WHEN_READY_CHANGED) ||
            events.contains(Player.EVENT_PLAYER_ERROR)) changed()
    }

    /** Closed from the recent apps while paused: the car may still show the queue. */
    fun rest() = engine.stop()

    fun downloaded(videoId: String, audioFile: String) {
        val track = graph.library.latest.byVideo[videoId]?.trackId ?: CarLibrary.downloadId(audioFile)
        queue.downloaded(videoId, audioFile, track)
        changed()
    }

    fun stop() {
        timer.target = null
        holdAtEnd()
        engine.volume = timer.volume
        queue.replace(emptyList(), -1, 0, false)
        handler.removeCallbacks(pulse)
        changed()
    }

    fun release() {
        handler.removeCallbacks(pulse)
        verses.release()
        guitar.release()
        engine.removeListener(this)
        listening.update(SystemClock.elapsedRealtime(), System.currentTimeMillis(), false, null)
        engine.release()
        graph.folder.pinCurrent(null)
        listeners.clear()
    }
}
