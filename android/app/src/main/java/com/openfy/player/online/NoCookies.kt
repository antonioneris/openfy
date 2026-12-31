package com.openfy.player.online

import java.net.CookieHandler
import java.net.URI

/**
 * Capacitor makes the WebView's cookie jar the default of the whole process, which
 * HttpURLConnection would use. Inside [without], nothing is sent from it or stored.
 */
class NoCookies(private val delegate: CookieHandler?) : CookieHandler() {

    override fun get(uri: URI, requestHeaders: Map<String, List<String>>): Map<String, List<String>> =
        if (blocked.get() == true) emptyMap() else delegate?.get(uri, requestHeaders) ?: emptyMap()

    override fun put(uri: URI, responseHeaders: Map<String, List<String>>) {
        if (blocked.get() != true) delegate?.put(uri, responseHeaders)
    }

    companion object {
        private val blocked = ThreadLocal<Boolean>()

        @Synchronized
        private fun install() {
            val current = CookieHandler.getDefault()
            if (current !is NoCookies) CookieHandler.setDefault(NoCookies(current))
        }

        /** The connection asks for cookies on the thread that makes the request. */
        fun <T> without(block: () -> T): T {
            install()
            val before = blocked.get()
            blocked.set(true)
            try {
                return block()
            } finally {
                blocked.set(before)
            }
        }
    }
}
