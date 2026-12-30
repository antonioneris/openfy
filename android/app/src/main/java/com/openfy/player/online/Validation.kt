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
    private const val MAX_URL_LENGTH = 2048
    /** One whole collection, the most getCollection returns. */
    const val MAX_ITEMS = 5000
    /** Public and unlisted lists only: mixes (RD) never end and LM, WL and LL need an account. */
    private val PLAYLIST_ID = Regex("(PL|OLAK5uy_)[A-Za-z0-9_-]{10,62}|(UU|FL)[A-Za-z0-9_-]{22}")
    private const val MAX_DURATION = 86_400.0
    private val AUDIO_HOSTS = listOf(".googlevideo.com")
    private val IMAGE_HOSTS = listOf(".googleusercontent.com", ".ytimg.com", ".ggpht.com")

    private fun invalid(detail: String): Nothing =
        throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = detail))

    private fun text(value: JSONObject, name: String): String {
        val raw = value.opt(name) as? String ?: invalid(name)
        if (raw.length > MAX_TEXT_LENGTH) invalid(name)
        return raw.filterNot { it.isISOControl() }
    }

    fun playingFile(value: JSONObject): Boolean =
        if (value.has("playing")) value.opt("playing") as? Boolean ?: invalid("playing") else false

    fun moveItems(values: JSONArray?): List<MoveItem> {
        if (values == null || values.length() > MAX_ITEMS) invalid("items")
        return (0 until values.length()).map {
            val row = values.optJSONObject(it) ?: invalid("items")
            MoveItem(audioFile(row.opt("audioFile") as? String), text(row, "title"),
                text(row, "artist"), text(row, "album"))
        }
    }

    fun backup(value: JSONObject): Pair<JSONObject, String> {
        val data = value.optJSONObject("backup") ?: invalid("backup")
        val revision = value.opt("revision") as? String ?: invalid("revision")
        if (revision.isNotEmpty() && !Regex("[a-f0-9]{64}").matches(revision)) invalid("revision")
        if (data.toString().toByteArray().size > LibraryBackup.MAX_BYTES) invalid("backup")
        return LibraryBackup.validate(data, false) to revision
    }

    fun playback(value: JSONObject): Playback {
        fun seconds(name: String): Long {
            val number = (value.opt(name) as? Number)?.toDouble() ?: invalid(name)
            if (number !in 0.0..MAX_DURATION) invalid(name)
            return (number * 1000).toLong()
        }
        fun flag(name: String) = value.opt(name) as? Boolean ?: invalid(name)
        val cover = if (value.has("cover")) {
            val data = value.opt("cover") as? String ?: invalid("cover")
            if (data.length > 200000 || data.any { it !in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=" }) {
                invalid("cover")
            }
            data
        } else null
        return Playback(text(value, "title"), text(value, "artist"), text(value, "album"),
            flag("playing"), seconds("position"), seconds("duration"), flag("hasPrevious"), flag("hasNext"), cover)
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

    fun audioFile(value: String?): String {
        if (value == null || !AUDIO_FILE.matches(value)) invalid("audioFile")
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
            allowWebm = value.opt("allowWebm") as? Boolean ?: invalid("allowWebm")
        )
    }
}
