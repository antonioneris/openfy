package com.openfy.player.online

import android.util.Log
import java.io.File
import java.text.Normalizer
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONArray
import org.json.JSONObject

/** CarTrack of the contract. */
data class CarTrack(
    val trackId: String,
    val audioFile: String,
    val videoId: String?,
    val title: String,
    val artist: String,
    val album: String,
    val duration: Double,
    val trackNumber: Int,
    val favorite: Boolean,
    val playCount: Long,
    val lastPlayed: Long,
    val coverKey: String,
    /** Address of the cover, for a download the page has not saved yet. */
    val coverUrl: String = "",
    /** Who the album belongs to, when known. */
    val albumArtist: String = "",
    /** Names the synced lyrics the page sent apart; empty without them. */
    val lyricsKey: String = "",
    /** The synced lyrics of a download the page has not saved yet. */
    val lyrics: String? = null
) {
    val searchText: String by lazy { plain("$title $artist $album $albumArtist") }
}

data class CarPlaylist(val id: String, val name: String, val trackIds: List<String>)

class CarSnapshot(val tracks: List<CarTrack>, val playlists: List<CarPlaylist>, val autoplay: Boolean) {
    val byId: Map<String, CarTrack> by lazy { tracks.associateBy { it.trackId } }
    val byVideo: Map<String, CarTrack> by lazy {
        tracks.filter { it.videoId != null }.associateBy { it.videoId!! }
    }
    val tree by lazy { CarTree(this) }

    companion object {
        val EMPTY = CarSnapshot(emptyList(), emptyList(), true)
    }
}

private val MARKS = Regex("\\p{Mn}+")
private val SPACES = Regex("[^\\p{L}\\p{N}]+")

/** Lower case, without accents or punctuation, for sorting and searching. */
fun plain(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD)
    .replace(MARKS, "").lowercase().replace(SPACES, " ").trim()

/**
 * The library as the page last sent it, readable with the page closed. Songs liked in
 * the car and downloads the page has not saved yet are laid on top of it.
 */
class CarLibrary(
    directory: File,
    /** Finished and waiting downloads. */
    private val jobs: () -> List<Job>
) {
    private val file = File(directory, "car-library.json")
    private val disk = QueueFile(file)
    private val changesDisk = QueueFile(File(directory, "car-changes.json"))
    private val covers = File(directory, "car-covers")
    private val words = File(directory, "car-lyrics")

    /** Grows when lyrics arrive. */
    @Volatile
    var lyricsRevision = 0
        private set
    private val changes = LinkedHashMap<String, JSONObject>()
    private var saved = CarSnapshot.EMPTY
    private var loaded = false

    /** Called after every change, with true for a song liked in the car. */
    val listeners = CopyOnWriteArrayList<(Boolean) -> Unit>()

    /** The last view built, usable from the main thread; empty until the first [current]. */
    @Volatile
    var latest: CarSnapshot = CarSnapshot.EMPTY
        private set

    /** Reads the disk the first time: never on the main thread. */
    fun current(): CarSnapshot {
        if (!ready) refresh()
        return latest
    }

    @Volatile
    private var ready = false

    /** Builds the view again, after a download ended. */
    fun refresh() {
        build()
        changed(false)
    }

    private fun changed(liked: Boolean) = listeners.forEach { it(liked) }

    private fun load() {
        if (loaded) return
        loaded = true
        saved = try {
            disk.read().transactions.lastOrNull()?.let(::parse) ?: CarSnapshot.EMPTY
        } catch (error: Exception) {
            Log.w("OpenFy", "Unreadable car library", error)
            disk.setAside()
            CarSnapshot.EMPTY
        }
        try {
            for (line in changesDisk.read().transactions) {
                line.optJSONArray("changes")?.let { rows ->
                    changes.clear()
                    for (i in 0 until rows.length()) rows.getJSONObject(i).let { changes[it.getString("entryId")] = it }
                }
            }
        } catch (error: Exception) {
            changesDisk.setAside()
        }
    }

    @Synchronized
    private fun build() {
        load()
        val likes = changes.values.sortedBy { it.getLong("at") }
            .associate { it.getString("trackId") to it.getBoolean("favorite") }
        val known = HashSet<String>(saved.byVideo.keys)
        val downloads = jobs().mapNotNull { job ->
            val result = job.result ?: return@mapNotNull null
            if (job.state != JobState.DONE || !known.add(job.videoId)) return@mapNotNull null
            val request = job.request
            CarTrack(
                downloadId(result.file.audioFile), result.file.audioFile, job.videoId, request.title,
                request.artist, request.album, (result.duration ?: request.duration ?: 0L).toDouble(),
                0, false, 0, 0, "", request.coverUrl, request.albumArtist,
                "", result.lyrics?.synced
            )
        }
        val tracks = (saved.tracks + downloads).map { track ->
            val like = likes[track.trackId]
            if (like == null || like == track.favorite) track else track.copy(favorite = like)
        }
        latest = CarSnapshot(tracks, saved.playlists, saved.autoplay)
        ready = true
    }

    /** Stores what the page sent and answers with the covers it still has to send. */
    fun save(value: JSONObject): List<String> {
        val next = parse(value)
        return store(next).also { changed(false) }
    }

    @Synchronized
    private fun store(next: CarSnapshot): List<String> {
        load()
        disk.rewrite(write(next))
        saved = next
        build()
        val wanted = next.tracks.mapNotNullTo(LinkedHashSet()) { it.coverKey.ifEmpty { null } }
        covers.listFiles()?.forEach { if (it.name.removeSuffix(".jpg") !in wanted) it.delete() }
        val lyrics = next.tracks.mapNotNullTo(HashSet()) { it.lyricsKey.ifEmpty { null } }
        words.listFiles()?.forEach { if (it.name.removeSuffix(".lrc") !in lyrics) it.delete() }
        return wanted.filter { !cover(it).isFile }
    }

    private fun lyricsFile(key: String) = File(words, "$key.lrc")

    /** The lyrics the page still has to send. */
    @Synchronized
    fun missingLyrics(): List<String> {
        load()
        return saved.tracks.map { it.lyricsKey }.distinct().filter { it.isNotEmpty() && !lyricsFile(it).isFile }
    }

    fun saveLyrics(texts: Map<String, String>) {
        storeLyrics(texts)
        changed(false)
    }

    @Synchronized
    private fun storeLyrics(texts: Map<String, String>) {
        if (texts.keys.any { !COVER_KEY.matches(it) }) Validation.invalid("lyricsKey")
        for ((key, text) in texts) write(words, lyricsFile(key), text.toByteArray())
        lyricsRevision++
    }

    /** Reads the disk: never on the main thread. */
    fun lyrics(track: CarTrack): String? = track.lyrics
        ?: if (COVER_KEY.matches(track.lyricsKey)) lyricsFile(track.lyricsKey).takeIf { it.isFile }?.readText() else null

    private fun write(directory: File, file: File, bytes: ByteArray) {
        if (!directory.isDirectory && !directory.mkdirs()) throw java.io.IOException(directory.name)
        val part = File(directory, "${file.name}.part")
        part.writeBytes(bytes)
        if (!part.renameTo(file)) {
            part.delete()
            throw java.io.IOException(file.name)
        }
    }

    private fun cover(key: String) = File(covers, "$key.jpg")

    fun coverFile(key: String): File? =
        if (COVER_KEY.matches(key)) cover(key).takeIf { it.isFile } else null

    @Synchronized
    fun saveCover(key: String, bytes: ByteArray) {
        if (!COVER_KEY.matches(key)) Validation.invalid("coverKey")
        write(covers, cover(key), bytes)
    }

    fun like(trackId: String, favorite: Boolean, at: Long) {
        record(trackId, favorite, at)
        changed(true)
    }

    @Synchronized
    private fun record(trackId: String, favorite: Boolean, at: Long) {
        load()
        val row = JSONObject().put("entryId", UUID.randomUUID().toString()).put("type", "favorite")
            .put("trackId", trackId).put("favorite", favorite).put("at", at)
        val next = changes.values.toList() + row
        changesDisk.rewrite(JSONObject().put("changes", JSONArray(next)))
        changes[row.getString("entryId")] = row
        build()
    }

    @Synchronized
    fun changes(): JSONArray {
        load()
        return JSONArray(changes.values.toList())
    }

    @Synchronized
    fun acknowledge(ids: List<String>) {
        load()
        val rows = changes.values.filter { it.getString("entryId") in ids }
        if (rows.isEmpty()) return
        changesDisk.rewrite(JSONObject().put("changes", JSONArray(changes.values - rows.toSet())))
        // The page saved these likes, but sends its library a little later.
        val likes = rows.associate { it.getString("trackId") to it.getBoolean("favorite") }
        saved = CarSnapshot(
            saved.tracks.map { track -> likes[track.trackId]?.let { track.copy(favorite = it) } ?: track },
            saved.playlists, saved.autoplay
        )
        rows.forEach { changes.remove(it.getString("entryId")) }
        build()
    }

    companion object {
        val COVER_KEY = Regex("[a-f0-9]{40}")

        /** The id the page gives to a downloaded song: see toTrack in saveDownload.ts. */
        fun downloadId(audioFile: String): String {
            val dot = audioFile.lastIndexOf('.')
            return "Baixadas/[${audioFile.substring(0, dot)}]${audioFile.substring(dot)}"
        }

        fun parse(value: JSONObject): CarSnapshot {
            val rows = value.optJSONArray("tracks") ?: Validation.invalid("tracks")
            val lists = value.optJSONArray("playlists") ?: Validation.invalid("playlists")
            if (rows.length() > FolderScanner.MAX_FILES || lists.length() > Validation.MAX_ITEMS) {
                Validation.invalid("library")
            }
            val ids = HashSet<String>()
            val max = 9_007_199_254_740_991L
            val tracks = List(rows.length()) { i ->
                val row = rows.optJSONObject(i) ?: Validation.invalid("tracks")
                val id = Validation.id(row, "trackId")
                if (!ids.add(id)) Validation.invalid("trackId")
                val key = row.opt("coverKey") as? String ?: ""
                if (key.isNotEmpty() && !COVER_KEY.matches(key)) Validation.invalid("coverKey")
                val lyrics = if (row.isNull("lyricsKey")) "" else Validation.id(row, "lyricsKey")
                if (lyrics.isNotEmpty() && !COVER_KEY.matches(lyrics)) Validation.invalid("lyricsKey")
                CarTrack(
                    id, Validation.audioFile(row.opt("audioFile") as? String),
                    if (row.isNull("videoId")) null else Validation.videoId(row.opt("videoId") as? String),
                    Validation.text(row, "title"), Validation.text(row, "artist"), Validation.text(row, "album"),
                    Validation.number(row, "duration", Double.MAX_VALUE).coerceAtMost(86_400.0),
                    if (row.isNull("trackNumber")) 0 else Validation.number(row, "trackNumber", 1e6).toInt(),
                    Validation.flag(row, "favorite"),
                    Validation.number(row, "playCount", max.toDouble()).toLong(),
                    Validation.number(row, "lastPlayed", max.toDouble()).toLong(),
                    key, "", if (row.isNull("albumArtist")) "" else Validation.text(row, "albumArtist"), lyrics
                )
            }
            val playlists = List(lists.length()) { i ->
                val row = lists.optJSONObject(i) ?: Validation.invalid("playlists")
                val members = row.optJSONArray("trackIds") ?: Validation.invalid("trackIds")
                if (members.length() > FolderScanner.MAX_FILES) Validation.invalid("trackIds")
                CarPlaylist(
                    Validation.id(row, "id"), Validation.text(row, "name"),
                    List(members.length()) { members.opt(it) as? String ?: Validation.invalid("trackIds") }
                )
            }
            return CarSnapshot(tracks, playlists, Validation.flag(value, "autoplay"))
        }

        private fun write(value: CarSnapshot): JSONObject = JSONObject().put("autoplay", value.autoplay)
            .put("tracks", JSONArray(value.tracks.map {
                JSONObject().put("trackId", it.trackId).put("audioFile", it.audioFile)
                    .put("videoId", it.videoId ?: JSONObject.NULL).put("title", it.title)
                    .put("artist", it.artist).put("album", it.album).put("duration", it.duration)
                    .put("trackNumber", it.trackNumber).put("favorite", it.favorite)
                    .put("playCount", it.playCount).put("lastPlayed", it.lastPlayed).put("coverKey", it.coverKey)
                    .put("albumArtist", it.albumArtist)
                    .apply { if (it.lyricsKey.isNotEmpty()) put("lyricsKey", it.lyricsKey) }
            }))
            .put("playlists", JSONArray(value.playlists.map {
                JSONObject().put("id", it.id).put("name", it.name).put("trackIds", JSONArray(it.trackIds))
            }))
    }
}
