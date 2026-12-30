package com.openfy.player.online

import java.net.CookieHandler
import java.net.URI

/**
 * Capacitor installs a process-wide CookieHandler backed by the WebView's cookie
 * jar, which HttpURLConnection would use. This keeps YouTube requests out of it:
 * nothing is stored and nothing is sent back. Other hosts are untouched.
 */
class NoYouTubeCookies(private val delegate: CookieHandler?) : CookieHandler() {

    override fun get(uri: URI, requestHeaders: Map<String, List<String>>): Map<String, List<String>> =
        if (isBlocked(uri)) emptyMap() else delegate?.get(uri, requestHeaders) ?: emptyMap()

    override fun put(uri: URI, responseHeaders: Map<String, List<String>>) {
        if (!isBlocked(uri)) delegate?.put(uri, responseHeaders)
    }

    private fun isBlocked(uri: URI): Boolean {
        val host = uri.host?.lowercase() ?: return false
        return DOMAINS.any { host == it || host.endsWith(".$it") }
    }

    companion object {
        private val DOMAINS = listOf(
            "youtube.com", "googlevideo.com", "youtubei.googleapis.com", "google.com",
            "googleusercontent.com", "ytimg.com", "ggpht.com"
        )

        @Synchronized
        fun install() {
            val current = CookieHandler.getDefault()
            if (current !is NoYouTubeCookies) CookieHandler.setDefault(NoYouTubeCookies(current))
        }
    }
}
