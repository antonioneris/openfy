package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.CookieHandler
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test

private class FakeConnection(url: URL, private val status: Int) : HttpURLConnection(url) {
    val sent = ByteArrayOutputStream()
    var cookies = -1
    override fun connect() = Unit
    override fun disconnect() = Unit
    override fun usingProxy() = false

    /** As the real connection, it asks the default jar while the request is made. */
    override fun getResponseCode(): Int {
        cookies = CookieHandler.getDefault()!!.get(url.toURI(), emptyMap()).size
        return status
    }

    override fun getInputStream(): InputStream = ByteArrayInputStream("ok".toByteArray())
    override fun getErrorStream(): InputStream = ByteArrayInputStream("error".toByteArray())
    override fun getOutputStream(): OutputStream = sent
    override fun getHeaderFields(): Map<String, List<String>> = mapOf("Content-Type" to listOf("application/json"))
}

class HttpTest {
    private val before = CookieHandler.getDefault()
    private var connection: FakeConnection? = null

    @After
    fun restore() = CookieHandler.setDefault(before)

    private fun http(status: Int) = UrlConnectionAudioHttp { url -> FakeConnection(url, status).also { connection = it } }

    private fun text(response: AudioResponse) = response.use { String(it.body.readBytes()) }

    @Test
    fun postsTheBodyAndKeepsTheOneOfAnErrorOnlyForPlugins() {
        CookieHandler.setDefault(jar())
        val answer = http(404).send("POST", "https://example.com/x", emptyMap(), "body".toByteArray(), Abort())

        assertEquals("POST", connection!!.requestMethod)
        assertEquals("body", connection!!.sent.toString())
        assertEquals(mapOf("content-type" to "application/json"), answer.all())
        assertEquals("error", text(answer))
        assertEquals("", text(http(404).get("https://example.com/x", emptyMap(), Abort())))
    }

    @Test
    fun noRequestSharesTheWebViewCookieJar() {
        CookieHandler.setDefault(jar())

        http(200).get("https://example.com/", emptyMap(), Abort()).close()

        assertEquals(0, connection!!.cookies)
        // Everyone else still has it.
        assertEquals(1, CookieHandler.getDefault()!!.get(URI("https://example.com/"), emptyMap()).size)
    }

    private fun jar() = object : CookieHandler() {
        override fun get(uri: URI, requestHeaders: Map<String, List<String>>) = mapOf("Cookie" to listOf("a=b"))
        override fun put(uri: URI, responseHeaders: Map<String, List<String>>) = Unit
    }
}
