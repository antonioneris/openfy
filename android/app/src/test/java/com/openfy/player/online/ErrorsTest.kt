package com.openfy.player.online

import java.io.IOException
import java.io.InterruptedIOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.schabi.newpipe.extractor.exceptions.AgeRestrictedContentException
import org.schabi.newpipe.extractor.exceptions.ParsingException
import org.schabi.newpipe.extractor.exceptions.ReCaptchaException

class ErrorsTest {
    private fun code(error: Throwable, bytes: Long = 0) = Errors.map(error, ErrorData(bytes = bytes)).code

    @Test
    fun tellsNoNetworkFromADroppedConnection() {
        assertEquals(ErrorCode.OFFLINE, code(UnknownHostException("host")))
        assertEquals(ErrorCode.OFFLINE, code(SocketException("Network is unreachable")))
        assertEquals(ErrorCode.INTERRUPTED, code(UnknownHostException("host"), bytes = 10))
        assertEquals(ErrorCode.INTERRUPTED, code(SocketException("Connection reset"), bytes = 10))
        assertEquals(ErrorCode.INTERRUPTED, code(SocketTimeoutException("timeout")))
        assertEquals(ErrorCode.CANCELLED, code(InterruptedIOException("interrupted")))
    }

    @Test
    fun mapsExtractorExceptions() {
        assertEquals(ErrorCode.RATE_LIMITED, code(ReCaptchaException("429", "https://example.com")))
        assertEquals(ErrorCode.UNAVAILABLE, code(AgeRestrictedContentException("age")))
        assertEquals(ErrorCode.UNAVAILABLE, code(ParsingException("wrapped", AgeRestrictedContentException("age"))))
        assertEquals(ErrorCode.EXTRACTOR_OUTDATED, code(ParsingException("missing field")))
        assertEquals(ErrorCode.OFFLINE, code(ParsingException("wrapped", UnknownHostException("host"))))
        assertEquals(ErrorCode.NO_SPACE, code(IOException("write failed: ENOSPC (No space left on device)")))
        assertEquals(ErrorCode.UNKNOWN, code(IllegalStateException("bug")))
    }

    @Test
    fun detailNeverCarriesUrlsAddressesOrTokens() {
        val detail = Errors.describe(
            IOException(
                "failed https://rr1.googlevideo.com/videoplayback?ip=203.0.113.7&sig=SECRET " +
                    "to rr4---sn-abc.googlevideo.com/203.0.113.7 from 2001:db8:1:2:3:4:5:6 sig=SECRET"
            )
        )
        for (leak in listOf("googlevideo", "203.0.113.7", "SECRET", "2001:db8")) {
            assertFalse("$leak in $detail", detail.contains(leak))
        }
    }
}
