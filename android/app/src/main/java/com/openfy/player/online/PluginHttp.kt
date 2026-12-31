package com.openfy.player.online

import java.io.ByteArrayOutputStream
import java.net.MalformedURLException
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PluginResponse(val status: Int, val url: String, val headers: Map<String, String>, val body: ByteArray)

/** The network rules of plugins: docs/plugins/hospedeiro.md. */
object PluginHttp {
    private val HOST = Regex("([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z][a-z0-9-]*[a-z0-9]")
    private val PRIVATE = listOf(".local", ".internal", ".localhost")
    private val HEADER = Regex("[A-Za-z0-9-]{1,40}")
    private val DROPPED = setOf(
        "cookie", "host", "content-length", "connection", "transfer-encoding", "origin-trial",
        // Set by hand, the connection would hand over the compressed bytes.
        "accept-encoding"
    )
    private val REDIRECTS = setOf(301, 302, 303, 307, 308)
    private const val MAX_REDIRECTS = 5
    private const val TOTAL_MS = 30_000L
    private val watchdog = Executors.newSingleThreadScheduledExecutor { Thread(it).apply { isDaemon = true } }

    /** An https address on port 443 of a public server name, or null. */
    fun publicUrl(value: String): URL? {
        // The connection may read a backslash or a space differently from this check.
        if (value.any { it == '\\' || it.isWhitespace() || it.isISOControl() }) return null
        val url = try {
            URL(value)
        } catch (_: MalformedURLException) {
            return null
        }
        val host = url.host.lowercase()
        val public = url.protocol == "https" && url.userInfo == null && (url.port == -1 || url.port == 443) &&
            HOST.matches(host) && PRIVATE.none { host.endsWith(it) }
        return if (public) url else null
    }

    /** "*.example.com" covers every name below example.com, not itself. */
    fun covers(host: String, hosts: List<String>): Boolean = hosts.any {
        if (it.startsWith("*.")) host.endsWith(it.substring(1)) else host == it
    }

    fun allowed(url: URL, hosts: List<String>): Boolean = covers(url.host.lowercase(), hosts)

    /** Only well formed text headers, without the ones the connection owns. */
    fun headers(given: Map<String, Any?>): Map<String, String> {
        val kept = LinkedHashMap<String, String>()
        for ((name, value) in given) {
            val lower = name.lowercase()
            if (!HEADER.matches(name) || value !is String || value.any { it == '\r' || it == '\n' || it == '\u0000' }) continue
            if (lower in DROPPED || lower.startsWith("proxy-") || lower.startsWith("sec-")) continue
            kept[name] = value
        }
        return kept
    }

    /**
     * Follows redirects by hand, checking every hop. [allowed] is asked about public https
     * addresses only. A refused address is INVALID_INPUT.
     */
    fun fetch(
        http: AudioHttp,
        method: String,
        firstUrl: String,
        headers: Map<String, String>,
        body: ByteArray?,
        abort: Abort,
        maxBytes: Int,
        totalMs: Long = TOTAL_MS,
        allowed: (URL) -> Boolean
    ): PluginResponse {
        val deadline = System.nanoTime() + totalMs * 1_000_000
        // Closes the connection a hop is blocked on: the time is for all of them together.
        val timer = watchdog.schedule(Runnable { abort.cancel()?.invoke() }, totalMs, TimeUnit.MILLISECONDS)
        try {
            return follow(http, method, firstUrl, headers, body, abort, maxBytes, deadline, allowed)
        } finally {
            timer.cancel(false)
        }
    }

    private fun follow(
        http: AudioHttp,
        method: String,
        firstUrl: String,
        headers: Map<String, String>,
        body: ByteArray?,
        abort: Abort,
        maxBytes: Int,
        deadline: Long,
        allowed: (URL) -> Boolean
    ): PluginResponse {
        var url = firstUrl
        var verb = method
        var data = body
        var sent = headers
        repeat(MAX_REDIRECTS + 1) {
            if (abort.isAborted || System.nanoTime() > deadline) interrupted("cancelled or too slow")
            val checked = publicUrl(url)
            if (checked == null || !allowed(checked)) {
                val host = runCatching { URL(url).host }.getOrDefault("")
                throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = "host not allowed: $host"))
            }
            http.send(verb, url, sent, data, abort).use { response ->
                if (System.nanoTime() > deadline) interrupted("response too slow")
                if (response.status !in REDIRECTS) {
                    val received = response.all()
                        .filterKeys { name -> name != "set-cookie" && name != "set-cookie2" }
                    return PluginResponse(response.status, url, received, read(response, maxBytes, deadline))
                }
                val location = response.header("Location") ?: interrupted("redirect without location")
                val next = URL(checked, location)
                if (response.status != 307 && response.status != 308 && verb == "POST") {
                    verb = "GET"
                    data = null
                    sent = sent.filterKeys { !it.equals("Content-Type", ignoreCase = true) }
                }
                if (!next.host.equals(checked.host, ignoreCase = true)) {
                    sent = sent.filterKeys { !it.equals("Authorization", ignoreCase = true) }
                }
                url = next.toString()
            }
        }
        interrupted("too many redirects")
    }

    private fun read(response: AudioResponse, maxBytes: Int, deadline: Long): ByteArray {
        val output = ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val read = response.body.read(buffer)
            if (read < 0) return output.toByteArray()
            if (output.size() + read > maxBytes) interrupted("response too large")
            if (System.nanoTime() > deadline) interrupted("response too slow")
            output.write(buffer, 0, read)
        }
    }

    private fun interrupted(detail: String): Nothing =
        throw OnlineException(ErrorCode.INTERRUPTED, ErrorData(detail = detail))
}
