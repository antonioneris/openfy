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
    private val onClose: () -> Unit = {},
    /** Every header, names in lower case; for plugins. */
    val all: () -> Map<String, String> = { emptyMap() }
) : Closeable {
    fun header(name: String): String? = headers(name)
    override fun close() = onClose()
}

/** Cancels one piece of work, closing the connection it is blocked on. */
class Abort {
    @Volatile
    var isAborted = false
        private set

    private var hook: (() -> Unit)? = null

    /** The latest connection; runs at once if already aborted. */
    fun onAbort(action: () -> Unit) {
        val runNow = synchronized(this) {
            hook = action
            isAborted
        }
        if (runNow) action()
    }

    /** Marks as cancelled right away and returns what closes the connection, if anything. */
    fun cancel(): (() -> Unit)? = synchronized(this) {
        isAborted = true
        hook
    }
}

/** One GET without following redirects, so that every hop can be checked first. */
fun interface AudioHttp {
    fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse

    /** For plugins: GET or POST, keeping the body of an error status. */
    fun send(method: String, url: String, headers: Map<String, String>, body: ByteArray?, abort: Abort): AudioResponse =
        get(url, headers, abort)
}

class UrlConnectionAudioHttp(
    private val connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
) : AudioHttp {
    override fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse =
        open("GET", url, headers, null, abort, errorBody = false)

    override fun send(
        method: String,
        url: String,
        headers: Map<String, String>,
        body: ByteArray?,
        abort: Abort
    ): AudioResponse = open(method, url, headers, body, abort, errorBody = true)

    private fun open(
        method: String,
        url: String,
        headers: Map<String, String>,
        data: ByteArray?,
        abort: Abort,
        errorBody: Boolean
    ): AudioResponse = NoCookies.without {
        val connection = connect(URL(url))
        abort.onAbort { connection.disconnect() }
        try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000
            connection.readTimeout = 30_000
            for ((name, value) in headers) connection.setRequestProperty(name, value)
            if (method == "POST") {
                connection.requestMethod = method
                connection.doOutput = true
                connection.outputStream.use { if (data != null) it.write(data) }
            }
            val status = connection.responseCode
            val stream = when {
                status in 200..299 -> connection.inputStream
                errorBody && status >= 400 -> connection.errorStream
                else -> null
            }
            AudioResponse(
                status,
                { connection.getHeaderField(it) },
                stream ?: ByteArrayInputStream(ByteArray(0)),
                onClose = { connection.disconnect() },
                all = { headersOf(connection) }
            )
        } catch (error: Throwable) {
            connection.disconnect()
            throw error
        }
    }

    private fun headersOf(connection: HttpURLConnection): Map<String, String> {
        val result = LinkedHashMap<String, String>()
        for (entry in connection.headerFields.entries) {
            // The status line comes under a null name.
            val name: String? = entry.key
            if (name != null) result[name.lowercase()] = entry.value.joinToString(", ")
        }
        return result
    }
}
