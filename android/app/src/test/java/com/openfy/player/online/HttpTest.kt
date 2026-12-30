package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.CookieHandler
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException

private class FakeConnection(url: URL, private val status: Int) : HttpURLConnection(url) {
    val sent = ByteArrayOutputStream()
    override fun connect() = Unit
    override fun disconnect() = Unit
    override fun usingProxy() = false
    override fun getResponseCode() = status
    override fun getResponseMessage() = "message"
    override fun getInputStream(): InputStream = ByteArrayInputStream("ok".toByteArray())
    override fun getErrorStream(): InputStream = ByteArrayInputStream("error".toByteArray())
    override fun getOutputStream(): OutputStream = sent
    override fun getHeaderFields(): Map<String, List<String>> = mapOf("Content-Type" to listOf("application/json"))
}

class HttpTest {
    private fun execute(status: Int): Pair<String, String> {
        var connection: FakeConnection? = null
        val downloader = OpenFyDownloader { url -> FakeConnection(url, status).also { connection = it } }
        val request = Request.newBuilder().post("https://www.youtube.com/x", "body".toByteArray()).build()
        val response = downloader.execute(request)
        return response.responseBody() to connection!!.sent.toString()
    }

    @Test
    fun sendsTheBodyAndReadsSuccessAndErrorResponses() {
        assertEquals("ok" to "body", execute(200))
        assertEquals("error" to "body", execute(404))
    }

    @Test
    fun aTooManyRequestsAnswerIsABotCheck() {
        assertThrows(ReCaptchaException::class.java) { execute(429) }
    }

    @Test
    fun youTubeNeverSharesTheWebViewCookieJar() {
        val stored = mutableListOf<String>()
        val jar = object : CookieHandler() {
            override fun get(uri: URI, requestHeaders: Map<String, List<String>>) = mapOf("Cookie" to listOf("a=b"))
            override fun put(uri: URI, responseHeaders: Map<String, List<String>>) {
                stored.add(uri.host)
            }
        }
        val handler = NoYouTubeCookies(jar)
        for (host in listOf(
            "www.youtube.com", "music.youtube.com", "youtubei.googleapis.com", "rr1.googlevideo.com",
            "lh3.googleusercontent.com", "i.ytimg.com", "yt3.ggpht.com"
        )) {
            val uri = URI("https://$host/")
            assertEquals(host, 0, handler.get(uri, emptyMap()).size)
            handler.put(uri, emptyMap())
        }
        handler.put(URI("https://example.com/"), emptyMap())
        assertEquals(listOf("example.com"), stored)
        assertEquals(1, handler.get(URI("https://example.com/"), emptyMap()).size)
    }
}
