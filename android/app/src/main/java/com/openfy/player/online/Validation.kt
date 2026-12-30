package com.openfy.player.online

import java.net.MalformedURLException
import java.net.URL

/** Everything that arrives from JavaScript, and every audio host, is checked here. */
object Validation {
    private val VIDEO_ID = Regex("[A-Za-z0-9_-]{11}")
    private val AUDIO_FILE = Regex("[A-Za-z0-9_-]{11}\\.(m4a|webm)")
    private const val MAX_QUERY_LENGTH = 200
    private const val AUDIO_HOST_SUFFIX = ".googlevideo.com"

    private fun invalid(detail: String): Nothing =
        throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = detail))

    fun videoId(value: String?): String {
        if (value == null || !VIDEO_ID.matches(value)) invalid("videoId")
        return value
    }

    fun query(value: String?): String {
        val query = value?.trim()
        if (query.isNullOrEmpty() || query.length > MAX_QUERY_LENGTH || query.any { it.isISOControl() }) {
            invalid("query")
        }
        return query
    }

    fun audioFile(value: String?): String {
        if (value == null || !AUDIO_FILE.matches(value)) invalid("audioFile")
        return value
    }

    fun isAudioUrl(value: String): Boolean {
        val url = try {
            URL(value)
        } catch (error: MalformedURLException) {
            return false
        }
        return url.protocol == "https" &&
            url.userInfo == null &&
            (url.port == -1 || url.port == 443) &&
            url.host.lowercase().endsWith(AUDIO_HOST_SUFFIX) &&
            url.host.all { it.isLetterOrDigit() || it == '.' || it == '-' }
    }
}
