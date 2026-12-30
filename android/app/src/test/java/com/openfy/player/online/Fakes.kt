package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.InputStream
import java.util.Collections
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.json.JSONObject
import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response

const val VIDEO_ID = "NPdgPZ0u3zQ"
const val HOST_URL = "https://rr1---sn-fixture.googlevideo.com/videoplayback"

fun fixture(name: String): String =
    object {}.javaClass.classLoader!!.getResourceAsStream("fixtures/$name")!!.use { String(it.readBytes(), Charsets.UTF_8) }

/** Answers the extractor from recorded and hand written responses; anything else fails the test. */
class FakeDownloader(
    private val player: String = fixture("player_visionos.json"),
    /** The answer that describes a playlist. */
    private val playlist: String = fixture("album_meta.json"),
    /** Its pages by continuation token; "" answers the first one. */
    private val pages: Map<String, String> = mapOf("" to fixture("album_page.json"))
) : Downloader() {
    val unexpected: MutableList<String> = Collections.synchronizedList(mutableListOf())
    val searched: MutableList<String> = Collections.synchronizedList(mutableListOf())
    var failing = emptySet<String>()

    override fun execute(request: Request): Response {
        val url = request.url()
        val padding = "x".repeat(600)
        val body = when {
            url.startsWith("https://music.youtube.com/youtubei/v1/music/get_search_suggestions") ->
                """{"padding":"$padding"}"""
            url.startsWith("https://music.youtube.com/youtubei/v1/search") -> searchResponse(request)
            url.startsWith("https://www.youtube.com/youtubei/v1/browse") -> browseResponse(request)
            url.startsWith("https://youtubei.googleapis.com/youtubei/v1/player") -> player
            url.startsWith("https://www.youtube.com/youtubei/v1/visitor_id") ->
                """{"responseContext":{"visitorData":"fixture-visitor-data-for-tests"}}"""
            url.startsWith("https://www.youtube.com/sw.js_data") ->
                ")]}'[[null,null,[[[" + "null,".repeat(16) + "\"2.20260101.00.00\"]]]]]"
            url.startsWith("https://www.youtube.com/youtubei/v1/next") ->
                """{"contents":{},"responseContext":{},"padding":"$padding"}"""
            // Extra web metadata: the extractor carries on without it.
            url.startsWith("https://www.youtube.com/youtubei/v1/player") -> return response(url, 404, "")
            else -> {
                unexpected.add(url)
                throw AssertionError("request without a recorded response: $url")
            }
        }
        return response(url, 200, body)
    }

    /** A channel, a playlist's description or one page of its videos. */
    private fun browseResponse(request: Request): String {
        val body = JSONObject(String(request.dataToSend()!!, Charsets.UTF_8))
        return when {
            body.has("continuation") -> pages[body.getString("continuation")] ?: pages.getValue("")
            body.optString("browseId").startsWith("VL") -> playlist
            else -> fixture("channel_artist.json")
        }
    }

    /** One recorded page per YouTube Music filter, told apart by the request's params. */
    private fun searchResponse(request: Request): String {
        val body = String(request.dataToSend()!!, Charsets.UTF_8)
        val section = FILTERS.entries.first { body.contains(it.key) }.value
        searched.add(section)
        if (section in failing) return "not json " + "x".repeat(60)
        return fixture("search_$section.json")
    }

    private fun response(url: String, status: Int, body: String) = Response(status, "", emptyMap(), body, url)
}

private val FILTERS = mapOf(
    "Eg-KAQwIARAAGAAgACgAMABqChAEEAUQAxAKEAk%3D" to "songs",
    "Eg-KAQwIABAAGAEgACgAMABqChAEEAUQAxAKEAk%3D" to "albums",
    "Eg-KAQwIABAAGAAgACgBMABqChAEEAUQAxAKEAk%3D" to "playlists",
    "Eg-KAQwIABAAGAAgASgAMABqChAEEAUQAxAKEAk%3D" to "artists"
)

fun audioBytes(size: Int) = ByteArray(size) { (it % 251).toByte() }

fun candidate(
    itag: Int = 140,
    size: Long = 3500,
    container: Container = Container.M4A,
    url: String = "$HOST_URL?itag=$itag",
    bitrate: Int = 128,
    original: Boolean = true
) = AudioCandidate(url, itag, container, bitrate, size, original)

/** A CDN that honours Range, with a per request override to inject failures. */
class FakeCdn(val data: ByteArray = audioBytes(3500)) : AudioHttp {
    val ranges = mutableListOf<String>()
    val urls = mutableListOf<String>()
    var intercept: (request: Int) -> AudioResponse? = { null }

    override fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse {
        val range = headers.getValue("Range")
        urls.add(url)
        ranges.add(range)
        return intercept(ranges.size) ?: partial(range)
    }

    fun partial(range: String, total: Int = data.size, body: (ByteArray) -> InputStream = { ByteArrayInputStream(it) }): AudioResponse {
        val (first, last) = range.removePrefix("bytes=").split("-").map { it.toInt() }
        val end = minOf(last, total - 1)
        val headers = mapOf("Content-Range" to "bytes $first-$end/$total")
        return AudioResponse(206, { headers[it] }, body(data.copyOfRange(first, end + 1)))
    }
}

fun status(code: Int, headers: Map<String, String> = emptyMap(), body: ByteArray = ByteArray(0)) =
    AudioResponse(code, { headers[it] }, ByteArrayInputStream(body))

fun expectError(code: ErrorCode, block: () -> Unit): OnlineException {
    try {
        block()
    } catch (error: OnlineException) {
        assertEquals(error.data.detail, code, error.code)
        return error
    }
    fail("expected $code")
    throw AssertionError()
}
