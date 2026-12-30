package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.runner.RunWith
import org.json.JSONArray
import org.json.JSONObject
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class VersesTest {
    @Test
    fun timesAreReadLikeOnThePage() {
        val verses = Lrc.parse("[ar:Ana]\r\n[00:12.50][01:02.5] Refrão \n[00:10] Início\n\n[00:11.250]\nsem tempo\n[00:13:07] Fim")
        assertEquals(listOf(Verse(10_000, "Início"), Verse(11_250, ""), Verse(12_500, "Refrão"),
            Verse(13_070, "Fim"), Verse(62_500, "Refrão")), verses)
    }

    @Test
    fun theVerseIsTheLastOneThatStarted() {
        val verses = listOf(Verse(1000, "a"), Verse(2000, "b"), Verse(2000, "c"))
        assertEquals(listOf(-1, 0, 0, 2, 2), listOf(999L, 1000L, 1999L, 2000L, 9000L).map { Lrc.at(verses, it) })
        assertEquals(-1, Lrc.at(emptyList(), 5))
    }

    @Test
    fun lyricsFromThePageAreLimited() {
        fun rows(text: Any) = JSONArray().put(JSONObject().put("lyricsKey", "k").put("text", text))
        assertEquals(mapOf("k" to "a\nb"), Validation.carLyrics(rows("a\nb")))
        assertThrows(OnlineException::class.java) { Validation.carLyrics(rows("a".repeat(60_001))) }
        assertThrows(OnlineException::class.java) { Validation.carLyrics(rows(1)) }
        assertThrows(OnlineException::class.java) { Validation.carLyrics(null) }
    }
}
