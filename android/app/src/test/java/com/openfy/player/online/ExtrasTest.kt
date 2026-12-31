package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ExtrasTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val urls = mutableListOf<String>()
    private val agents = mutableListOf<String>()

    private fun http(answer: (String) -> AudioResponse) = AudioHttp { url, headers, _ ->
        urls.add(url)
        agents.add(headers.getValue("User-Agent"))
        answer(url)
    }

    private val image = "https://lh3.googleusercontent.com/a"

    @Test
    fun refusesCoversThatAreNotSmallImagesFromAPublicServer() {
        fun cover(url: String, answer: AudioResponse) =
            CoverStore(folder.root, http { answer }).fetch(VIDEO_ID, url, Abort())
        val jpeg = mapOf("Content-Type" to "image/jpeg")

        assertNull(cover("https://127.0.0.1/a", status(200, jpeg, ByteArray(1))))
        assertNull(cover("http://lh3.googleusercontent.com/a", status(200, jpeg, ByteArray(1))))
        assertEquals(0, urls.size)
        assertNull(cover(image, status(200, mapOf("Content-Type" to "text/html"), ByteArray(1))))
        assertNull(cover(image, status(200, jpeg, ByteArray(5 * 1024 * 1024 + 1))))
        assertNull(cover(image, status(302, mapOf("Location" to "https://router.local/a"))))
        assertEquals("$VIDEO_ID.jpg", cover(image, status(200, jpeg, ByteArray(1)))!!.name)
    }

    @Test
    fun asksForLyricsWithoutTheAlbumWhenNeeded() {
        val client = LyricsClient(
            http { url ->
                if ("album_name" in url) status(404)
                else status(200, body = """{"syncedLyrics":null,"plainLyrics":"la"}""".toByteArray())
            }
        )

        val lyrics = client.fetch("Song (Official Video)", "Some One", "Disc", 125, Abort())

        assertEquals(Lyrics(null, "la"), lyrics)
        assertEquals(
            "https://lrclib.net/api/get?track_name=Song&artist_name=Some+One&duration=125",
            urls.last()
        )
        assertEquals(listOf("OpenFy", "OpenFy"), agents)
    }

    @Test
    fun refusesTheLyricsOfAnotherSongOrRecording() {
        fun answer(track: String, artist: String, seconds: Int) = LyricsClient(http {
            status(200, body = """{"trackName":"$track","artistName":"$artist","duration":$seconds,"plainLyrics":"la"}""".toByteArray())
        }).fetch("In the End", "Linkin Park", "", 216, Abort())
        assertEquals(Lyrics(null, "la"), answer("In The End", "LINKIN PARK", 217))
        assertNull(answer("Crawling", "Linkin Park", 216))
        assertNull(answer("In the End", "Outra Banda", 216))
        assertNull(answer("In the End", "Linkin Park", 250))
    }

    @Test
    fun badLyricsAnswersMeanNoLyrics() {
        for (answer in listOf("not json", "{}", """{"instrumental":true,"plainLyrics":null}""")) {
            val client = LyricsClient(http { status(200, body = answer.toByteArray()) })
            assertNull(answer, client.fetch("Song", "Some One", "", null, Abort()))
        }
    }
}
