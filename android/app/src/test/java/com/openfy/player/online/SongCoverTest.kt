package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Test

private const val SMALL = "https://yt3.googleusercontent.com/c=w120-h120-l90-rj"
private const val LARGE = "https://yt3.googleusercontent.com/c=w544-h544-l90-rj"
private const val FRAME = "https://i.ytimg.com/vi/x/hqdefault.jpg"

class SongCoverTest {
    private fun result(name: String, artist: String, url: String = SMALL) =
        SongResult(VIDEO_ID, name, null, artist, null, listOf(Thumbnail(url, 120, 120)))

    /** Each result gets its own address, to tell which one was taken. */
    private fun found(title: String, artist: String, vararg results: Pair<String, String>) =
        SongCover.find(title, artist, results.mapIndexed { index, (name, by) -> result(name, by, "$SMALL$index") })

    @Test
    fun takesOnlyTheCoverOfTheSameSong() {
        assertEquals("${LARGE}1", found("Blinding Lights (Official Video)", "The Weeknd",
            "I Feel It Coming (feat. Daft Punk)" to "The Weeknd", "Blinding Lights" to "The Weeknd"))
        assertEquals("${LARGE}0", found("The Weeknd - Save Your Tears (Official Music Video)", "TheWeekndVEVO",
            "Save Your Tears" to "The Weeknd"))
        assertEquals(null, found("The Hills (Official Video)", "The Weeknd",
            "The Hills (Originally Performed by The Weeknd)" to "Remix Radio DJ", "Valerie" to "The Weeknd"))
        assertEquals(null, found("Song (Live)", "Band", "Song" to "Band"))
        assertEquals("${LARGE}0", found("Você Vai Entender", "1Kilo", "Voce vai entender" to "1KILO"))
        assertEquals(null, SongCover.find("Song (Official Video)", "Band", listOf(result("Song", "Band", FRAME))))
        assertEquals(null, found("Song", "", "Song" to "Band"))
        assertEquals(null, found("Hello (Official Live Video)", "Adele", "Hello" to "Adele"))
        assertEquals(null, found("Despacito ft. Justin Bieber (Remix)", "Luis Fonsi", "Despacito" to "Luis Fonsi"))
        assertEquals(null, found("Song (feat. X Remix)", "Band", "Song" to "Band"))
        assertEquals("${LARGE}0", found("Umbrella ft JAY-Z", "Rihanna", "Umbrella (feat. JAY-Z)" to "Rihanna"))
        assertEquals("${LARGE}0", found("Umbrella ft.JAY-Z", "Rihanna", "Umbrella" to "Rihanna"))
        assertEquals(null, found("Yellow", "Coldplay", "Yellow" to "Coldplay Tribute Band"))
        assertEquals(null, found("Angel", "Sia", "Angel" to "Anastasia"))
        assertEquals("${LARGE}0", found("Blinding Lights (Remix)", "The Weeknd",
            "Blinding Lights (Remix)" to "The Weeknd & ROSALÍA"))
    }

    @Test
    fun cleansOnlyWhatDoesNotChangeTheRecording() {
        assertEquals("Música", SongCover.clean("Música [Vídeo Oficial] (Áudio) ft. Alguém"))
        assertEquals("Song (Remix) (Acoustic) (Ao Vivo)", SongCover.clean("Song (Remix) (Acoustic) (Ao Vivo)"))
        assertEquals("The Weeknd Save Your Tears",
            SongCover.query("The Weeknd - Save Your Tears (Official Music Video)", "TheWeekndVEVO"))
        assertEquals("Blinding Lights The Weeknd",
            SongCover.query("Blinding Lights (Official Video)", "The Weeknd - Topic"))
    }
}
