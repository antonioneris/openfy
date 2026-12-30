package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Test

class FolderScannerTest {
    private fun file(name: String) = DocumentEntry("id:$name", name, "", 10, 20, false)
    private fun directory(name: String) = DocumentEntry("dir:$name", name, "", 0, 0, true)

    @Test
    fun keepsAudioAndLyricsFromSubfolders() {
        val tree = mapOf(
            "root" to listOf(directory("Disc"), directory(".trash"), file("b.MP3"), file("cover.jpg"), file("._b.mp3")),
            "dir:Disc" to listOf(directory("Live"), file("a.lrc"), file("a.flac"), file("notes.txt")),
            "dir:Live" to listOf(file("c.opus"))
        )

        val files = FolderScanner.scan("root") { tree.getValue(it) }

        assertEquals(
            listOf("/b.MP3", "Disc/a.flac", "Disc/a.lrc", "Disc/Live/c.opus"),
            files.map { "${it.folder}/${it.name}" }
        )
        assertEquals("text/plain", FolderScanner.mimeTypeOf("a.lrc"))
    }

    @Test
    fun doesNotFollowAFolderTwice() {
        val files = FolderScanner.scan("root") { listOf(DocumentEntry("root", "loop", "", 0, 0, true), file("a.mp3")) }
        assertEquals(1, files.size)
    }
}
