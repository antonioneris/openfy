package com.openfy.player.online

import java.io.ByteArrayInputStream
import java.io.Closeable
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

class AudioResponse(
    val status: Int,
    private val headers: (String) -> String?,
    val body: InputStream,
    private val onClose: () -> Unit = {}
) : Closeable {
    fun header(name: String): String? = headers(name)
    override fun close() = onClose()
}

/** One GET without following redirects, so that every hop can be checked first. */
fun interface AudioHttp {
    fun get(url: String, headers: Map<String, String>): AudioResponse
}

class UrlConnectionAudioHttp(
    private val connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
) : AudioHttp {
    override fun get(url: String, headers: Map<String, String>): AudioResponse {
        val connection = connect(URL(url))
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            val status = connection.responseCode
            val body = if (status in 200..299) connection.inputStream else ByteArrayInputStream(ByteArray(0))
            return AudioResponse(status, { connection.getHeaderField(it) }, body) { connection.disconnect() }
        } catch (error: Throwable) {
            connection.disconnect()
            throw error
        }
    }
}
