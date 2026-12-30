package com.openfy.player.online

import java.net.MalformedURLException
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

/** Everything that arrives from JavaScript, and every audio host, is checked here. */
object Validation {
    private val VIDEO_ID = Regex("[A-Za-z0-9_-]{11}")
    private val AUDIO_FILE = Regex("[A-Za-z0-9_-]{11}\\.(m4a|webm)")
    private val ARTIST_ID = Regex("UC[A-Za-z0-9_-]{22}")
    private val FILE_ID = Regex("[0-9a-f]{8}-[0-9]{1,6}")
    private const val MAX_QUERY_LENGTH = 200
    private const val MAX_TEXT_LENGTH = 1000
    private const val MAX_LYRICS_LENGTH = 60_000
    private const val MAX_URL_LENGTH = 2048
    /** One whole collection, the most getCollection returns. */
    const val MAX_ITEMS = 5000
    /** Public and unlisted lists only: mixes (RD) never end and LM, WL and LL need an account. */
    private val PLAYLIST_ID = Regex("(PL|OLAK5uy_)[A-Za-z0-9_-]{10,62}|(UU|FL)[A-Za-z0-9_-]{22}")
    private const val MAX_DURATION = 86_400.0
    const val MAX_PITCH = 12
    private val AUDIO_HOSTS = listOf(".googlevideo.com")
    private val IMAGE_HOSTS = listOf(".googleusercontent.com", ".ytimg.com", ".ggpht.com")

    internal fun invalid(detail: String): Nothing =
        throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = detail))

    internal fun text(value: JSONObject, name: String): String {
        val raw = value.opt(name) as? String ?: invalid(name)
        if (raw.length > MAX_TEXT_LENGTH) invalid(name)
        return raw.filterNot { it.isISOControl() }
    }

    fun entryIds(value: JSONObject): List<String> {
        val ids = value.optJSONArray("entryIds") ?: invalid("entryIds")
        if (ids.length() > FolderScanner.MAX_FILES) invalid("entryIds")
        return List(ids.length()) {
            val id = ids.opt(it) as? String ?: invalid("entryIds")
            if (!Regex("[a-f0-9-]{36}").matches(id)) invalid("entryIds")
            id
        }
    }

    fun moveItems(values: JSONArray?): List<MoveItem> {
        if (values == null || values.length() > MAX_ITEMS) invalid("items")
        return (0 until values.length()).map {
            val row = values.optJSONObject(it) ?: invalid("items")
            MoveItem(audioFile(row.opt("audioFile") as? String), text(row, "title"),
                text(row, "artist"), text(row, "album"))
        }
    }

    /** Synced lyrics by their key. */
    fun carLyrics(values: JSONArray?): Map<String, String> {
        if (values == null || values.length() > 100) invalid("lyrics")
        return (0 until values.length()).associate {
            val row = values.optJSONObject(it) ?: invalid("lyrics")
            val text = row.opt("text") as? String ?: invalid("text")
            if (text.length > MAX_LYRICS_LENGTH) invalid("text")
            id(row, "lyricsKey") to text
        }
    }

    fun backup(value: JSONObject): Pair<JSONObject, String> {
        val data = value.optJSONObject("backup") ?: invalid("backup")
        val revision = value.opt("revision") as? String ?: invalid("revision")
        if (revision.isNotEmpty() && !Regex("[a-f0-9]{64}").matches(revision)) invalid("revision")
        if (data.toString().toByteArray().size > LibraryBackup.MAX_BYTES) invalid("backup")
        return LibraryBackup.validate(data, false) to revision
    }

    fun id(value: JSONObject, name: String): String {
        val id = value.opt(name) as? String ?: invalid(name)
        if (id.isBlank() || id.length > 4096 || id.any { it.isISOControl() } ||
            id in setOf("__proto__", "constructor", "prototype")) invalid(name)
        return id
    }

    fun number(value: JSONObject, name: String, max: Double, min: Double = 0.0): Double {
        val number = (value.opt(name) as? Number)?.toDouble() ?: invalid(name)
        if (number !in min..max) invalid(name)
        return number
    }

    fun integer(value: JSONObject, name: String, max: Long): Long {
        val n = number(value, name, max.toDouble())
        if (n != n.toLong().toDouble()) invalid(name)
        return n.toLong()
    }

    fun flag(value: JSONObject, name: String): Boolean =
        value.opt(name) as? Boolean ?: invalid(name)

    fun items(value: JSONObject): List<QueueItem> {
        val items = value.optJSONArray("items") ?: invalid("items")
        if (items.length() > FolderScanner.MAX_FILES) invalid("items")
        val ids = hashSetOf<String>()
        return (0 until items.length()).map {
            val row = items.optJSONObject(it) ?: invalid("items")
            val itemId = id(row, "itemId")
            if (!ids.add(itemId)) invalid("itemId")
            val videoId = if (row.isNull("videoId")) null else videoId(row.opt("videoId") as? String)
            // Only a song still downloading has no file yet.
            val file = if (videoId != null && row.opt("audioFile") == "") "" else audioFile(row.opt("audioFile") as? String)
            QueueItem(itemId, id(row, "trackId"), file,
                text(row, "title"), text(row, "artist"), text(row, "album"),
                number(row, "duration", MAX_DURATION), videoId, file.isEmpty())
        }
    }

    fun index(value: JSONObject, size: Int): Int {
        val index = number(value, "index", size.toDouble(), -1.0)
        if (size == 0 && index == -1.0) return -1
        if (index.toInt() !in 0 until size || index != index.toInt().toDouble()) invalid("index")
        return index.toInt()
    }

    fun position(value: JSONObject): Long = (number(value, "position", MAX_DURATION) * 1000).toLong()

    fun options(value: JSONObject): PlayerOptions {
        val gains = if (value.has("equalizer")) {
            val array = value.optJSONArray("equalizer") ?: invalid("equalizer")
            if (array.length() != 8) invalid("equalizer")
            List(array.length()) {
                val gain = (array.opt(it) as? Number)?.toDouble() ?: invalid("equalizer")
                if (gain !in -12.0..12.0) invalid("equalizer")
                gain
            }
        } else null
        val sleep = when {
            !value.has("sleep") || value.isNull("sleep") -> null
            value.opt("sleep") == "end" -> "end"
            else -> integer(value, "sleep", 9_007_199_254_740_991L)
        }
        return PlayerOptions(
            if (value.has("volume")) number(value, "volume", 1.0).toFloat() else null,
            if (value.has("repeat")) when (val mode = value.opt("repeat")) {
                "none", "one", "all" -> mode as String
                else -> invalid("repeat")
            } else null,
            if (value.has("shuffle")) flag(value, "shuffle") else null,
            gains, value.has("sleep"), sleep,
            if (value.has("guitar")) flag(value, "guitar") else null,
            if (value.has("pitch")) {
                val pitch = number(value, "pitch", MAX_PITCH.toDouble(), -MAX_PITCH.toDouble())
                if (pitch != pitch.toInt().toDouble()) invalid("pitch")
                pitch.toInt()
            } else null
        )
    }

    /** The start and the end of a loop in milliseconds. */
    fun loop(value: JSONObject): Pair<Long, Long?> {
        fun time(name: String) = (number(value, name, MAX_DURATION) * 1000).toLong()
        return time("a") to if (value.isNull("b")) null else time("b")
    }

    fun base64(value: JSONObject, name: String, limit: Int): ByteArray {
        val raw = value.opt(name) as? String ?: invalid(name)
        if (raw.length > (limit + 2) / 3 * 4 || raw.length % 4 != 0 ||
            raw.any { it !in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=" }) invalid(name)
        val bytes = try {
            android.util.Base64.decode(raw, android.util.Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            invalid(name)
        }
        if (bytes.size > limit || android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP) != raw) {
            invalid(name)
        }
        return bytes
    }

    fun videoId(value: String?): String {
        if (value == null || !VIDEO_ID.matches(value)) invalid("videoId")
        return value
    }

    fun query(value: String?): String {
        val query = value?.trim()
        if (query.isNullOrEmpty() || query.length > MAX_QUERY_LENGTH || query.any { it.isISOControl() }) {
            invalid("query")
        }
        return query
    }

    private val IMPORT = Regex("[a-f0-9]{64}\\.[a-z0-9]{2,4}")

    fun imported(name: String): Boolean = IMPORT.matches(name) && FolderScanner.isAudio(name)

    fun audioFile(value: String?): String {
        if (value == null || value.length > 69 || (!AUDIO_FILE.matches(value) && !imported(value))) {
            invalid("audioFile")
        }
        return value
    }

    fun artistId(value: String?): String {
        if (value == null || !ARTIST_ID.matches(value)) invalid("artistId")
        return value
    }

    fun fileId(value: String?): String {
        if (value == null || !FILE_ID.matches(value)) invalid("fileId")
        return value
    }

    fun isPlaylistId(value: String): Boolean = PLAYLIST_ID.matches(value)

    fun playlistId(value: String?): String {
        if (value == null || !isPlaylistId(value)) invalid("playlistId")
        return value
    }

    fun collectionIds(values: JSONArray?): List<String> {
        if (values == null || values.length() > MAX_ITEMS) invalid("collectionIds")
        return (0 until values.length()).map { playlistId(values.opt(it) as? String) }
    }

    fun collection(value: JSONObject?): DownloadCollection {
        if (value == null) invalid("collection")
        fun text(name: String): String {
            val text = value.opt(name) as? String
            if (text == null || text.length > MAX_TEXT_LENGTH) invalid(name)
            return text.filterNot { it.isISOControl() }
        }
        val type = value.opt("type") as? String
        if (type != "ALBUM" && type != "PLAYLIST") invalid("type")
        val cover = value.opt("coverUrl") as? String ?: invalid("coverUrl")
        return DownloadCollection(
            collectionId = playlistId(value.opt("collectionId") as? String),
            type = type,
            name = text("name"),
            artist = text("artist"),
            coverUrl = if (isImageUrl(cover)) cover else "",
            videoIds = videoIds(value.optJSONArray("videoIds"))
        )
    }

    fun isAudioUrl(value: String): Boolean = isHttpsOn(value, AUDIO_HOSTS)

    fun isImageUrl(value: String): Boolean = value.length <= MAX_URL_LENGTH && isHttpsOn(value, IMAGE_HOSTS)

    fun isLyricsUrl(value: String): Boolean = isHttpsOn(value, listOf("//lrclib.net"))

    /** A suffix starting with "//" means that exact host; with ".", any host under it. */
    private fun isHttpsOn(value: String, hosts: List<String>): Boolean {
        val url = try {
            URL(value)
        } catch (error: MalformedURLException) {
            return false
        }
        val host = url.host.lowercase()
        return url.protocol == "https" &&
            url.userInfo == null &&
            (url.port == -1 || url.port == 443) &&
            host.all { it.isLetterOrDigit() || it == '.' || it == '-' } &&
            hosts.any { if (it.startsWith("//")) host == it.drop(2) else host.endsWith(it) }
    }

    fun videoIds(values: JSONArray?): List<String> {
        if (values == null || values.length() > MAX_ITEMS) invalid("videoIds")
        return (0 until values.length()).map { videoId(values.opt(it) as? String) }
    }

    fun downloadRequests(values: JSONArray?): List<DownloadRequest> {
        if (values == null || values.length() > MAX_ITEMS) invalid("requests")
        return (0 until values.length()).map { downloadRequest(values.opt(it) as? JSONObject) }
    }

    fun downloadRequest(value: JSONObject?): DownloadRequest {
        if (value == null) invalid("requests")
        fun text(name: String): String {
            val text = value.opt(name) as? String
            if (text == null || text.length > MAX_TEXT_LENGTH) invalid(name)
            return text.filterNot { it.isISOControl() }
        }
        val title = text("title")
        if (title.isBlank()) invalid("title")
        val duration = if (value.isNull("duration")) {
            null
        } else {
            val seconds = (value.opt("duration") as? Number)?.toDouble()
            if (seconds == null || seconds.isNaN() || seconds < 0 || seconds > MAX_DURATION) invalid("duration")
            seconds.toLong()
        }
        val cover = value.opt("coverUrl") as? String ?: invalid("coverUrl")
        return DownloadRequest(
            videoId = videoId(value.opt("videoId") as? String),
            title = title,
            artist = text("artist"),
            album = text("album"),
            // A cover from anywhere else is never fetched, and does not stop the download.
            coverUrl = if (isImageUrl(cover)) cover else "",
            duration = duration,
            allowWebm = value.opt("allowWebm") as? Boolean ?: invalid("allowWebm"),
            albumArtist = if (value.has("albumArtist")) text("albumArtist") else ""
        )
    }
}
