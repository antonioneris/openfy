package com.openfy.player.online

import java.util.concurrent.Executors
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ARTIST_ID = "UCBqb0wSlWVFBnSuTI3Tcxig"

/** The real extractor over recorded responses. */
class CatalogTest {
    private val downloader = FakeDownloader()
    private val executor = Executors.newFixedThreadPool(4)
    private val catalog = Catalog(NewPipeSource(downloader), executor)

    @After
    fun tearDown() {
        executor.shutdownNow()
    }

    @Test
    fun readsEverySection() {
        val results = catalog.search("Kevin MacLeod")

        assertEquals(emptyList<String>(), results.failed)
        assertEquals(3, results.songs.size)

        val artist = results.artists.first()
        assertEquals(ARTIST_ID, artist.artistId)
        assertEquals("Kevin MacLeod", artist.name)
        assertEquals(listOf(60, 120), artist.thumbnails.map { it.width })

        val album = results.albums.first()
        assertEquals("Sneaky Snitch", album.name)
        assertEquals("OLAK5uy_kz5YFsuS95AAqK_v1X6nUPKIXTcF3GUOw", album.playlistId)
        assertEquals("Kevin MacLeod", album.artistName)
        assertEquals(ARTIST_ID, album.artistId)
        assertEquals(listOf(60, 120, 226, 544), album.thumbnails.map { it.width })

        val playlist = results.playlists.first()
        assertEquals("Lista 1", playlist.name)
        assertEquals("PLfixture00000000000000000", playlist.playlistId)
        assertEquals("Dono 1", playlist.artistName)
        assertTrue(downloader.unexpected.isEmpty())
    }

    @Test
    fun aFailedSectionDoesNotHideTheOthers() {
        downloader.failing = setOf("artists")

        val results = catalog.search("Kevin MacLeod")

        assertEquals(listOf("artists"), results.failed)
        assertTrue(results.artists.isEmpty())
        assertEquals(4, results.albums.size)
    }

    @Test
    fun failsWhenEverySectionFails() {
        downloader.failing = setOf("songs", "artists", "albums", "playlists")
        expectError(ErrorCode.EXTRACTOR_OUTDATED) { catalog.search("Kevin MacLeod") }
    }

    @Test
    fun anArtistPageKeepsOnlyThatArtist() {
        val page = catalog.artist(ARTIST_ID)

        assertEquals("Kevin MacLeod", page.name)
        assertEquals(listOf(72, 120, 160), page.thumbnails.map { it.width })
        assertTrue(page.songs.isNotEmpty())
        assertTrue(page.songs.all { it.artistId == ARTIST_ID })
        assertEquals(4, page.albums.size)
        assertNull(page.songs.firstOrNull { it.artistName != "Kevin MacLeod" })
        assertEquals(setOf("songs", "albums"), downloader.searched.toSet())
    }

    @Test
    fun refusesABadArtistId() {
        expectError(ErrorCode.INVALID_INPUT) { catalog.artist("UC../x") }
        expectError(ErrorCode.INVALID_INPUT) { catalog.search(" ") }
    }
}
