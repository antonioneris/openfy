package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.InputStream
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.fail

const val VIDEO_ID = "NPdgPZ0u3zQ"
const val HOST_URL = "https://rr1---sn-fixture.googlevideo.com/videoplayback"

/** A source that finds nothing and has audio; each test overrides what it needs. */
open class FakeSource : OnlineSource {
    override fun search(query: String) = SearchResults(emptyList(), emptyList(), emptyList(), emptyList(), emptyList())
    override fun suggest(query: String) = Suggestions(emptyList(), emptyList())
    override fun artist(artistId: String) = ArtistPage(artistId, "", emptyList(), emptyList(), emptyList())
    override fun collection(playlistId: String, isCancelled: () -> Boolean): CollectionPage =
        throw UnsupportedOperationException()
    override fun link(url: String): JSONObject = JSONObject().put("link", JSONObject.NULL)
    override fun resolveAudio(request: DownloadRequest, isCancelled: () -> Boolean): ResolvedAudio =
        ResolvedAudio(125, candidate())
    override fun hasAudio() = true
}

fun audioBytes(size: Int) = ByteArray(size) { (it % 251).toByte() }

fun candidate(
    itag: Int = 140,
    size: Long = 3500,
    container: Container = Container.M4A,
    url: String = "$HOST_URL?itag=$itag",
    headers: Map<String, String> = mapOf("User-Agent" to "test-agent"),
    hosts: List<String> = listOf("*.googlevideo.com"),
    isCurrent: () -> Boolean = { true }
) = AudioCandidate(url, itag, container, size, headers, hosts, isCurrent)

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
