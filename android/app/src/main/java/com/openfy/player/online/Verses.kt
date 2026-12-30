package com.openfy.player.online

import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import androidx.media3.common.Player
import java.util.concurrent.Executor

data class Verse(val time: Long, val text: String)

/** Synced lyrics in LRC, read like lrcParser.ts does on the page. Times are in milliseconds. */
object Lrc {
    private val TIME = Regex("""\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?]""")

    fun parse(text: String): List<Verse> = text.lineSequence().flatMap { line ->
        val words = line.replace(TIME, "").trim()
        TIME.findAll(line).map { match ->
            val (minutes, seconds, fraction) = match.destructured
            Verse((minutes.toLong() * 60 + seconds.toLong()) * 1000 + fraction.padEnd(3, '0').toLong(), words)
        }
    }.sortedBy { it.time }.toList()

    /** The verse being sung, or -1 before the first. */
    fun at(verses: List<Verse>, position: Long): Int {
        val found = verses.binarySearch { if (it.time <= position) -1 else 1 }
        return -found - 2
    }
}

/**
 * Follows the song with its saved lyrics. The car has no place for lyrics, so the session
 * shows [line] where the artist goes, only while [on]. Used on the main thread.
 */
class Verses(
    private val library: CarLibrary,
    private val settings: SharedPreferences,
    private val worker: Executor,
    private val player: Player,
    private val current: () -> QueueItem?,
    /** The line to show is another one. */
    private val onLine: () -> Unit,
    /** The song turned out to have lyrics, or not. */
    private val onAvailable: () -> Unit
) {
    private data class Source(val itemId: String?, val key: String, val text: String?, val revision: Int)

    private val main = Handler(Looper.getMainLooper())
    private val next = Runnable { follow() }
    private var source: Source? = null
    private var verses = emptyList<Verse>()
    private var released = false
    private var text: String? = null

    var on = settings.getBoolean(SETTING, false)
        private set

    val available get() = verses.isNotEmpty() && source?.itemId == current()?.itemId

    /** Null leaves the artist: lyrics off, none for this song, or nobody singing. */
    val line get() = text.takeIf { source?.itemId == current()?.itemId }

    fun show(show: Boolean) {
        on = show
        settings.edit().putBoolean(SETTING, show).apply()
        follow()
        onAvailable()
    }

    /** The song, its place or the library changed. */
    fun update() {
        if (released) return
        val item = current()
        val track = item?.let { library.latest.byId[it.trackId] }
        val wanted = Source(item?.itemId, track?.lyricsKey.orEmpty(), track?.lyrics, library.lyricsRevision)
        if (wanted != source) {
            if (wanted.itemId != source?.itemId) verses = emptyList()
            source = wanted
            if (track == null || wanted.key.isEmpty() && wanted.text == null) set(wanted, emptyList())
            else worker.execute {
                val read = try {
                    library.lyrics(track)?.let(Lrc::parse).orEmpty()
                } catch (error: java.io.IOException) {
                    emptyList()
                }
                main.post { set(wanted, read) }
            }
        }
        follow()
    }

    private fun set(wanted: Source, read: List<Verse>) {
        if (released || wanted != source) return
        val had = verses.isNotEmpty()
        verses = read
        follow()
        if (had != read.isNotEmpty()) onAvailable()
    }

    private fun follow() {
        main.removeCallbacks(next)
        val position = player.currentPosition
        val index = Lrc.at(verses, position)
        val now = if (on) verses.getOrNull(index)?.text?.ifEmpty { null } else null
        if (now != text) {
            text = now
            onLine()
        }
        if (on && player.isPlaying) {
            verses.getOrNull(index + 1)?.let { main.postDelayed(next, (it.time - position).coerceAtLeast(20)) }
        }
    }

    fun release() {
        released = true
        main.removeCallbacks(next)
    }

    private companion object {
        const val SETTING = "carLyrics"
    }
}
