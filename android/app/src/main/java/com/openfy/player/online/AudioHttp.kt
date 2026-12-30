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
}

class UrlConnectionAudioHttp(
    private val connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
) : AudioHttp {
    override fun get(url: String, headers: Map<String, String>, abort: Abort): AudioResponse {
        val connection = connect(URL(url))
        abort.onAbort { connection.disconnect() }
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
