package com.openfy.player.online

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Assert.assertThrows
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
class CarLibraryTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val key = "a".repeat(40)
    private var jobs = emptyList<Job>()

    private fun open() = CarLibrary(folder.root) { jobs }

    private fun track(id: String, title: String, artist: String = "Ana", album: String = "Disco") = JSONObject()
        .put("trackId", id).put("audioFile", "$VIDEO_ID.m4a").put("title", title).put("artist", artist)
        .put("album", album).put("duration", 120.5).put("trackNumber", 1).put("favorite", false)
        .put("playCount", 0).put("lastPlayed", 0).put("coverKey", "")

    private fun library(vararg tracks: JSONObject, playlists: JSONArray = JSONArray()) = JSONObject()
        .put("tracks", JSONArray(tracks.toList())).put("playlists", playlists).put("autoplay", true)

    private fun done(videoId: String) = Job(
        DownloadRequest(videoId, "Nova", "Bia", "", "https://i.ytimg.com/vi/x.jpg", 90, true), JobState.DONE,
        result = DownloadResult(AudioFile("$videoId.webm", "audio/webm", 10), 251, 91, null, null)
    )

    @Test
    fun theLibraryIsReadAgainAfterTheAppClosed() {
        val saved = open()
        assertEquals(listOf(key), saved.save(library(track("1", "Um").put("coverKey", key), track("2", "Dois"))))
        saved.saveCover(key, byteArrayOf(1))
        val read = open()
        assertEquals(listOf("Um", "Dois"), read.current().tracks.map { it.title })
        assertEquals(120.5, read.current().tracks[0].duration, 0.0)
        assertNotNull(read.coverFile(key))
        // A cover no song uses any more goes away.
        assertEquals(emptyList<String>(), read.save(library(track("2", "Dois"))))
        assertNull(read.coverFile(key))
        assertNull(read.coverFile("../car-library.json"))
    }

    @Test
    fun lyricsAreAskedOnceAndLeaveWithTheirSong() {
        val saved = open()
        saved.save(library(track("1", "Um").put("lyricsKey", key), track("2", "Dois")))
        assertEquals(listOf(key), saved.missingLyrics())
        val before = saved.lyricsRevision
        saved.saveLyrics(mapOf(key to "[00:01.00] Olá"))
        assertTrue(saved.lyricsRevision > before)
        val read = open()
        assertEquals(emptyList<String>(), read.missingLyrics())
        assertEquals("[00:01.00] Olá", read.lyrics(read.current().byId.getValue("1")))
        assertNull(read.lyrics(read.current().byId.getValue("2")))
        assertThrows(OnlineException::class.java) { read.saveLyrics(mapOf("../x" to "a")) }
        assertThrows(OnlineException::class.java) { read.save(library(track("1", "Um").put("lyricsKey", "../x"))) }
        read.save(library(track("2", "Dois")))
        read.save(library(track("1", "Um").put("lyricsKey", key)))
        assertEquals(listOf(key), read.missingLyrics())
    }

    @Test
    fun aDownloadKeepsItsLyricsBeforeThePageSavesIt() {
        val job = done(VIDEO_ID)
        jobs = listOf(job.copy(result = job.result!!.copy(lyrics = Lyrics("[00:02.00] Oi", "Oi"))))
        val library = open()
        assertEquals("[00:02.00] Oi", library.lyrics(library.current().tracks.single()))
    }

    @Test
    fun aDamagedFileIsAnEmptyLibrary() {
        File(folder.root, "car-library.json").writeText("{\"tracks\":[")
        assertTrue(open().current().tracks.isEmpty())
        assertTrue(File(folder.root, "car-library.json.bad").isFile)
    }

    @Test
    fun aBadLibraryIsRefusedAndTheOldOneStays() {
        val cars = open()
        cars.save(library(track("1", "Um")))
        val bad = listOf(
            JSONObject(),
            library(track("1", "Um"), track("1", "De novo")),
            library(track("1", "Um").put("audioFile", "../../segredo.m4a")),
            library(track("1", "Um").put("coverKey", "../x")),
            library(track("1", "Um").put("videoId", "curto")),
            library(track("1", "Um").put("favorite", "sim")),
            library(playlists = JSONArray().put(JSONObject().put("id", "p").put("name", "P").put("trackIds", JSONArray().put(1))))
        )
        for (value in bad) expectError(ErrorCode.INVALID_INPUT) { cars.save(value) }
        expectError(ErrorCode.INVALID_INPUT) { cars.saveCover("../../x", byteArrayOf(1)) }
        assertEquals(listOf("Um"), open().current().tracks.map { it.title })
    }

    @Test
    fun aFinishedDownloadShowsUntilThePageSavesIt() {
        val cars = open()
        cars.save(library(track("1", "Um")))
        jobs = listOf(done("abcdefghijk"))
        cars.refresh()
        val found = cars.current().byVideo.getValue("abcdefghijk")
        // The id toTrack gives it in src/services/online/saveDownload.ts.
        assertEquals("Baixadas/[abcdefghijk].webm", found.trackId)
        assertEquals("Nova", found.title)
        cars.save(library(track("1", "Um"), track(found.trackId, "Nova").put("videoId", "abcdefghijk")))
        assertEquals(2, cars.current().tracks.size)
    }

    @Test
    fun aLikeOfTheCarSurvivesAClosedAppUntilConfirmed() {
        var told = 0
        val cars = open()
        cars.listeners.add { if (it) told++ }
        cars.save(library(track("1", "Um")))
        cars.like("1", true, 10)
        assertTrue(cars.current().byId.getValue("1").favorite)
        assertEquals(1, told)
        val again = open()
        assertTrue(again.current().byId.getValue("1").favorite)
        val row = again.changes().getJSONObject(0)
        assertEquals("favorite", row.getString("type"))
        assertEquals("1", row.getString("trackId"))
        assertTrue(row.getBoolean("favorite"))
        assertEquals(10L, row.getLong("at"))
        again.acknowledge(listOf(row.getString("entryId")))
        assertEquals(0, again.changes().length())
        assertTrue(again.current().byId.getValue("1").favorite)
        assertEquals(0, open().changes().length())
    }

    private fun song(id: String, title: String, artist: String = "Ana", album: String = "Disco", number: Int = 0,
        plays: Long = 0, played: Long = 0, favorite: Boolean = false, video: String? = null) =
        CarTrack(id, "$VIDEO_ID.m4a", video, title, artist, album, 100.0, number, favorite, plays, played, "")

    private val tree = CarSnapshot(
        listOf(
            song("1", "Ébano", number = 2, plays = 5, played = 100),
            song("2", "Zebra", number = 1, favorite = true),
            song("3", "Evidências", "Chitãozinho & Xororó", "Cowboy", plays = 9, played = 200, video = VIDEO_ID),
            song("a|b/%", "Água", "Bia", "")
        ),
        listOf(CarPlaylist("p1", "Viagem", listOf("3", "sumiu", "1"))), true
    ).tree

    @Test
    fun theCarHasFourTabsAndTheirLists() {
        assertEquals(listOf("Início", "Playlists", "Álbuns", "Artistas"), tree.children(CarTree.ROOT)!!.map { it.title })
        assertEquals(listOf("Músicas curtidas", "Baixadas", "Viagem"), tree.children(CarTree.PLAYLISTS)!!.map { it.title })
        assertEquals(listOf("Cowboy", "Disco"), tree.children(CarTree.ALBUMS)!!.map { it.title })
        assertEquals(listOf("Ana", "Bia", "Chitãozinho & Xororó"), tree.children(CarTree.ARTISTS)!!.map { it.title })
        val home = tree.children(CarTree.HOME)!!
        assertEquals(CarTree.SHUFFLE, home[0].id)
        assertEquals(listOf("Evidências", "Ébano"), home.filter { it.group == "Ouvidas recentemente" }.map { it.title })
        // Every place shown opens, and every song shown plays.
        for (tab in listOf(CarTree.HOME, CarTree.PLAYLISTS, CarTree.ALBUMS, CarTree.ARTISTS)) {
            for (node in tree.children(tab)!!) {
                assertEquals(node.title, tree.find(node.id)?.title ?: node.title)
                if (node.playable) assertNotNull(node.id, tree.queue(node.id))
                if (node.browsable) for (song in tree.children(node.id)!!) {
                    val queue = tree.queue(song.id)!!
                    assertEquals(song.title, queue.items[queue.index].title)
                    assertEquals(song.title, tree.find(song.id)!!.title)
                }
            }
        }
    }

    @Test
    fun albumsOfTheSameNameStayWithTheirBand() {
        val tree = CarSnapshot(listOf(
            song("1", "Papercut", "Linkin Park", "Hybrid Theory", video = "videoAAAAAA").copy(albumArtist = "Linkin Park"),
            song("2", "Outra", "DiiSTORTiiON", "Hybrid Theory", video = "videoBBBBBB").copy(albumArtist = "DiiSTORTiiON"),
            song("3", "It's Goin' Down", "X-ecutioners", "Hybrid Theory", video = "videoCCCCCC").copy(albumArtist = "Linkin Park"),
            song("4", "Uma", "Ana", "Festa"), song("5", "Duas", "Bia", "Festa")
        ), emptyList(), true).tree
        val albums = tree.children(CarTree.ALBUMS)!!
        assertEquals(setOf("Hybrid Theory/Linkin Park", "Hybrid Theory/DiiSTORTiiON", "Festa/Vários artistas"),
            albums.map { "${it.title}/${it.subtitle}" }.toSet())
        val band = albums.first { it.subtitle == "Linkin Park" }
        assertEquals(setOf("Papercut", "It's Goin' Down"), tree.children(band.id)!!.map { it.title }.toSet())
        assertEquals(listOf("Outra"), tree.voice("hybrid theory", artist = "DiiSTORTiiON", album = "Hybrid Theory")!!.items.map { it.title })
    }

    @Test
    fun aSongPlaysTheListItWasChosenIn() {
        val album = tree.children(CarTree.ALBUMS)!!.first { it.title == "Disco" }
        val songs = tree.children(album.id)!!
        assertEquals(listOf("Zebra", "Ébano"), songs.map { it.title })
        val queue = tree.queue(songs[1].id)!!
        assertEquals(listOf("Zebra", "Ébano"), queue.items.map { it.title })
        assertEquals(1, queue.index)
        assertEquals(2, queue.items.map { it.itemId }.toSet().size)
    }

    @Test
    fun strangeIdsFindNothing() {
        val ids = listOf("", "track|", "track||", "track|liked|../../x", "track|a|b|c", "playlist:%zz", "album:nada",
            "/data/data/x", "file:///sdcard/a.mp3", "playlist:", "track|nada|1")
        for (id in ids) {
            assertNull(id, tree.queue(id))
            assertNull(id, tree.children(id))
        }
        assertEquals("Sua biblioteca está vazia", CarSnapshot.EMPTY.tree.children(CarTree.HOME)!!.single().title)
        assertNull(CarSnapshot.EMPTY.tree.queue(CarTree.SHUFFLE))
    }

    @Test
    fun searchAndVoiceIgnoreAccentsAndCase() {
        assertEquals("Evidências", tree.search("EVIDENCIAS").first().title)
        assertTrue(tree.search("chitaozinho").any { it.browsable })
        assertTrue(tree.search("  ").isEmpty())
        assertTrue(tree.search("nada disso").isEmpty())
        // A song found in a search plays alone.
        assertEquals(1, tree.queue(tree.search("zebra").first().id)!!.items.size)
        assertEquals("Evidências", tree.voice("evidencias chitaozinho")!!.items.single().title)
        assertEquals(2, tree.voice("ana")!!.items.size)
        assertEquals(listOf("Evidências", "Ébano"), tree.voice("viagem")!!.items.map { it.title })
        assertEquals("Zebra", tree.voice("curtidas")!!.items.single().title)
        assertEquals(4, tree.voice("")!!.items.size)
        assertEquals(2, tree.voice("disco", album = "Disco")!!.items.size)
        assertNull(tree.voice("ebano", title = "Ebano", artist = "Bia"))
        assertNull(tree.voice("nunca ouvi"))
    }

    @Test
    fun whatFollowsPrefersTheArtistAndSkipsTheRecentOnes() {
        val ebano = tree.queue("shuffle")!!.items.first { it.trackId == "1" }
        assertEquals(listOf("2", "3", "a|b/%"), tree.upNext(ebano, emptyList()).map { it.trackId })
        assertFalse(tree.upNext(ebano, listOf("2")).any { it.trackId == "2" })
    }

    @Test
    fun theQueueIsRememberedWithItsLastPosition() {
        val file = File(folder.root, SavedQueue.FILE)
        val items = listOf(
            QueueItem("i1", "1", "$VIDEO_ID.m4a", "Um", "Ana", "Disco", 100.0),
            QueueItem("i2", "online:$VIDEO_ID", "", "Dois", "Bia", "", 90.0, VIDEO_ID, true)
        )
        val saved = SavedQueue(file)
        saved.save(SavedPlayback(items, 0, 1500, true, "all", listOf("i2", "i1")))
        saved.move(SavedPlayback(emptyList(), 1, 42_000, true, "one", emptyList()))
        val read = SavedQueue(file).load()!!
        assertEquals(items, read.items)
        assertEquals(1, read.index)
        assertEquals(42_000L, read.position)
        assertEquals("one", read.repeat)
        assertTrue(read.shuffle)
        assertEquals(listOf("i2", "i1"), read.original)
        saved.save(SavedPlayback(emptyList(), -1, 0, false, "none", emptyList()))
        assertNull(SavedQueue(file).load())
        file.writeText("lixo\n")
        assertNull(SavedQueue(file).load())
    }
}
