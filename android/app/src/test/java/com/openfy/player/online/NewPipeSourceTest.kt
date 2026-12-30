package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Runs the real extractor over recorded responses, with no network. */
class NewPipeSourceTest {

    @Test
    fun searchReadsTheRecordedSongs() {
        val downloader = FakeDownloader()
        val songs = NewPipeSource(downloader).searchSongs("monkeys")

        assertEquals(3, songs.size)
        val first = songs.first()
        assertEquals(VIDEO_ID, first.videoId)
        assertEquals("Monkeys Spinning Monkeys", first.name)
        assertEquals("Kevin MacLeod", first.artistName)
        assertEquals("UCBqb0wSlWVFBnSuTI3Tcxig", first.artistId)
        assertEquals(125L, first.duration)
        assertEquals(listOf(60, 120), first.thumbnails.map { it.width })
        assertTrue(downloader.unexpected.isEmpty())
    }

    @Test
    fun resolveReadsTheRecordedAudioStreamsAndPicksItag140() {
        val downloader = FakeDownloader()
        val resolved = NewPipeSource(downloader).resolveAudio(VIDEO_ID)

        assertEquals(125L, resolved.duration)
        assertEquals(listOf(139, 140, 249, 250, 251), resolved.candidates.map { it.itag }.sorted())
        val chosen = StreamSelector.select(resolved.candidates, allowWebm = true)
        assertEquals(140, chosen.itag)
        assertEquals(2025786L, chosen.contentLength)
        assertTrue(Validation.isAudioUrl(chosen.url))
        assertTrue(downloader.unexpected.isEmpty())
    }

    private fun failureFor(status: String, reason: String, code: ErrorCode) {
        val player = """{"playabilityStatus":{"status":"$status","reason":"$reason"},"padding":"${"x".repeat(60)}"}"""
        val source = NewPipeSource(FakeDownloader(player))
        expectError(code) {
            try {
                source.resolveAudio(VIDEO_ID)
            } catch (error: Exception) {
                throw Errors.map(error)
            }
        }
    }

    @Test
    fun aBotCheckIsARateLimit() =
        failureFor("LOGIN_REQUIRED", "Sign in to confirm you’re not a bot", ErrorCode.RATE_LIMITED)

    @Test
    fun anUnplayableVideoIsUnavailable() =
        failureFor("UNPLAYABLE", "Video unavailable", ErrorCode.UNAVAILABLE)
}
