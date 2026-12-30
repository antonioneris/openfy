package com.openfy.player.online

import android.content.SharedPreferences
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.PlayerMessage
import kotlin.math.pow
import org.json.JSONObject

/** A part of one song to repeat, in milliseconds; without its end until it is marked. */
data class Loop(val itemId: String, val a: Long, val b: Long? = null) {
    companion object {
        private const val END = 150L

        /** Where to turn back: at the very end the engine would already be in the next song. */
        fun turn(a: Long, b: Long, length: Long): Long = if (length - END > a) minOf(b, length - END) else b

        /** Shorter than this is a mistake of the finger. */
        const val SHORTEST = 500L

        /** One button: marks the start, marks the end, and turns it off. */
        fun mark(now: Loop?, itemId: String, position: Long): Loop? = when {
            now == null -> Loop(itemId, position)
            now.b != null -> null
            // Before the start, or right after it: the start moves here.
            position < now.a + SHORTEST -> Loop(itemId, position)
            else -> now.copy(b = position)
        }
    }
}

/** The guitar mode: repeats a part of the song and changes its key at the same speed. Main thread only. */
@OptIn(UnstableApi::class)
class Guitar(
    private val engine: ExoPlayer,
    private val settings: SharedPreferences,
    private val queue: PlayerQueue
) {
    private data class Place(val loop: Loop, val index: Int, val revision: Long, val end: Long)

    private var marks: Loop? = null
    private var message: PlayerMessage? = null
    private var placed: Place? = null

    var on = settings.getBoolean(MODE, false)
        private set
    private var semitones = settings.getInt(PITCH, 0).coerceIn(-Validation.MAX_PITCH, Validation.MAX_PITCH)
    val pitch get() = if (on) semitones else 0

    /** Only of the current song. */
    val loop get() = marks?.takeIf { it.itemId == queue.current?.itemId }
    val repeats get() = loop?.b != null

    init {
        tune()
    }

    private fun tune() {
        engine.playbackParameters = PlaybackParameters(1f, 2f.pow(pitch / 12f))
    }

    fun options(mode: Boolean?, pitch: Int?) {
        if (mode == null && pitch == null) return
        mode?.let { on = it }
        pitch?.let { semitones = it }
        settings.edit().putBoolean(MODE, on).putInt(PITCH, semitones).apply()
        if (!on) marks = null
        tune()
        update()
    }

    fun mark() {
        val item = queue.current ?: return
        if (on) show(Loop.mark(loop, item.itemId, engine.currentPosition))
    }

    fun set(a: Long, b: Long?) {
        val item = queue.current ?: return
        if (!on) return
        // While a song loads, the engine may say it has a second.
        val length = maxOf(queue.duration(), (item.duration * 1000).toLong())
        val end = b?.let { if (length > 0) minOf(it, length) else it }
        if (end != null && end < a + Loop.SHORTEST) Validation.invalid("b")
        show(Loop(item.itemId, a, end))
    }

    fun clear() = show(null)

    private fun show(loop: Loop?) {
        marks = loop
        update()
    }

    /** The queue, the song or the marks changed: the engine must know where to turn back. */
    fun update() {
        if (loop == null) marks = null
        val loop = loop?.takeIf { it.b != null }
        val next = loop?.let {
            Place(it, engine.currentMediaItemIndex, queue.revision, Loop.turn(it.a, it.b!!, queue.duration()))
        }
        if (next != placed) {
            message?.cancel()
            placed = next
            message = next?.let {
                engine.createMessage { _, _ -> back(it) }.setLooper(Looper.getMainLooper())
                    .setPosition(it.index, it.end).setDeleteAfterDelivery(false).send()
            }
        }
        // Also after a seek past the end.
        if (next != null && engine.currentPosition >= next.end) back(next)
    }

    private fun back(place: Place) {
        if (place == placed && place.loop == loop) engine.seekTo(place.loop.a)
    }

    fun json(): Any = loop?.let {
        JSONObject().put("a", it.a / 1000.0).put("b", it.b?.div(1000.0) ?: JSONObject.NULL)
    } ?: JSONObject.NULL

    fun release() {
        message?.cancel()
        message = null
    }

    private companion object {
        const val MODE = "guitar"
        const val PITCH = "pitch"
    }
}
