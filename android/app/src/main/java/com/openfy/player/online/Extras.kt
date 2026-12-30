package com.openfy.player.online

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URL
import java.net.URLEncoder
import org.json.JSONObject

data class Lyrics(val synced: String?, val plain: String?)

/** GET of a small body, following redirects only to hosts that [allowed] accepts. */
private fun getSmall(
    http: AudioHttp,
    firstUrl: String,
    headers: Map<String, String>,
    abort: Abort,
    maxBytes: Int,
    allowed: (String) -> Boolean
): Pair<String, ByteArray>? {
    var url = firstUrl
    repeat(4) {
        if (abort.isAborted || !allowed(url)) return null
        http.get(url, headers, abort).use { response ->
            if (response.status in listOf(301, 302, 303, 307, 308)) {
                url = URL(URL(url), response.header("Location") ?: return null).toString()
            } else {
                if (response.status != 200) return null
                val body = readLimited(response.body, maxBytes) ?: return null
                return response.header("Content-Type").orEmpty() to body
            }
            Unit
        }
    }
    return null
}

private fun readLimited(input: InputStream, maxBytes: Int): ByteArray? {
    val output = ByteArrayOutputStream()
    val buffer = ByteArray(16 * 1024)
    while (true) {
        val read = input.read(buffer)
        if (read < 0) return output.toByteArray()
        if (output.size() + read > maxBytes) return null
        output.write(buffer, 0, read)
    }
}

/** A picture of a search result; null on any failure. */
internal fun fetchImage(http: AudioHttp, url: String): ByteArray? = try {
    getSmall(http, url, mapOf("User-Agent" to "OpenFy"), Abort(), 2 * 1024 * 1024, Validation::isImageUrl)
        ?.takeIf { (type, bytes) -> type.startsWith("image/") && bytes.isNotEmpty() }?.second
} catch (error: Exception) {
    null
}

/** Saves the cover of a download. Any failure just means no cover. */
class CoverStore(private val directory: File, private val http: AudioHttp) {

    fun fetch(videoId: String, url: String, abort: Abort): File? {
        if (url.isEmpty()) return null
        return try {
            val (type, bytes) = getSmall(http, url, mapOf("User-Agent" to USER_AGENT), abort, MAX_BYTES, Validation::isImageUrl)
                ?: return null
            val extension = EXTENSIONS[type.substringBefore(';').trim().lowercase()] ?: return null
            if (bytes.isEmpty() || (!directory.isDirectory && !directory.mkdirs())) return null
            delete(videoId)
            File(directory, "${Validation.videoId(videoId)}.$extension").apply { writeBytes(bytes) }
        } catch (error: Exception) {
            delete(videoId)
            null
        }
    }

    fun file(name: String): File = File(directory, name)

    fun delete(videoId: String) {
        for (extension in EXTENSIONS.values) File(directory, "${Validation.videoId(videoId)}.$extension").delete()
    }

    private companion object {
        const val USER_AGENT = "OpenFy"
        const val MAX_BYTES = 5 * 1024 * 1024
        val EXTENSIONS = mapOf("image/jpeg" to "jpg", "image/png" to "png", "image/webp" to "webp")
    }
}

/** Lyrics from lrclib.net. Only the song's names and duration are sent. */
class LyricsClient(private val http: AudioHttp) {

    fun fetch(title: String, artist: String, album: String, duration: Long?, abort: Abort): Lyrics? {
        val track = clean(title)
        val singer = clean(artist)
        if (track.isEmpty() || singer.isEmpty()) return null
        val record = clean(album)
        // The album often differs from the one lrclib knows, so try without it too.
        val albums = if (record.isEmpty()) listOf("") else listOf(record, "")
        return albums.firstNotNullOfOrNull { get(track, singer, it, duration, abort) }
    }

    private fun get(track: String, artist: String, album: String, duration: Long?, abort: Abort): Lyrics? = try {
        val url = buildString {
            append("https://lrclib.net/api/get?track_name=").append(encode(track))
            append("&artist_name=").append(encode(artist))
            if (album.isNotEmpty()) append("&album_name=").append(encode(album))
            if (duration != null && duration in 1..3600) append("&duration=").append(duration)
        }
        val headers = mapOf("User-Agent" to "OpenFy")
        getSmall(http, url, headers, abort, MAX_BYTES, Validation::isLyricsUrl)?.let { (_, bytes) ->
            val json = JSONObject(String(bytes, Charsets.UTF_8))
            fun text(name: String) = (json.opt(name) as? String)?.takeIf { it.isNotBlank() }
            // The words of another recording would be wrong or out of time.
            val seconds = json.optDouble("duration")
            if (!same(json, "trackName", track) || !same(json, "artistName", artist) ||
                (duration != null && !seconds.isNaN() && Math.abs(seconds - duration) > 3)) return@let null
            val lyrics = Lyrics(text("syncedLyrics"), text("plainLyrics"))
            lyrics.takeIf { it.synced != null || it.plain != null }
        }
    } catch (error: Exception) {
        null
    }

    private fun same(json: JSONObject, name: String, wanted: String): Boolean {
        val found = plain(json.opt(name) as? String ?: return true)
        val expected = plain(wanted)
        return found.isEmpty() || expected.isEmpty() || found in expected || expected in found
    }

    private fun encode(value: String) = URLEncoder.encode(value, "UTF-8")

    /** Drops "(Official Video)" and the like, as the desktop app does. */
    private fun clean(value: String) = value.replace(NOISE, "").trim()

    private companion object {
        const val MAX_BYTES = 256 * 1024
        val NOISE = Regex(
            """\s*[(\[].*?(official|video|audio|lyrics|lyric|clip|hd|hq|music video|music|remastered|feat|ft|version|edit).*?[\])]""",
            RegexOption.IGNORE_CASE
        )
    }
}
