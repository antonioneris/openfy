package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Test

class StreamSelectorTest {
    private val opus = candidate(itag = 251, container = Container.WEBM, bitrate = 160)

    @Test
    fun prefersItag140OverAHigherBitrate() {
        val chosen = StreamSelector.select(listOf(opus, candidate(itag = 141, bitrate = 256), candidate(itag = 140)), true)
        assertEquals(140, chosen.itag)
    }

    @Test
    fun usesOtherAacBeforeWebm() {
        assertEquals(139, StreamSelector.select(listOf(opus, candidate(itag = 139, bitrate = 48)), true).itag)
    }

    @Test
    fun usesWebmOnlyWhenAllowed() {
        assertEquals(251, StreamSelector.select(listOf(opus), true).itag)
        expectError(ErrorCode.UNSUPPORTED_FORMAT) { StreamSelector.select(listOf(opus), false) }
    }

    @Test
    fun prefersTheOriginalTrackToADub() {
        val dubbed = candidate(itag = 140, original = false)
        assertEquals(139, StreamSelector.select(listOf(dubbed, candidate(itag = 139)), true).itag)
    }

    @Test
    fun noAudioAtAllMeansTheExtractorIsOutdated() {
        expectError(ErrorCode.EXTRACTOR_OUTDATED) { StreamSelector.select(emptyList(), true) }
    }
}
