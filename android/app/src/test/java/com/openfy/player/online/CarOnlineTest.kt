package com.openfy.player.online

import java.io.File
import java.io.InterruptedIOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CarOnlineTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val album = "OLAK5uy_abcdefghijklmnop"
    private val songs = MutableList(3) { SongResult("video00000$it", "Canção $it", null, "Bia", 100, emptyList()) }
    private var failure: Exception? = null
    private var searches = 0
    private var hold: CountDownLatch? = null
    private val executor = Executors.newCachedThreadPool()

    private var audioPlugin = true

    private val source = object : FakeSource() {
        override fun hasAudio() = audioPlugin
        override fun search(query: String): SearchResults {
            searches++
            hold?.await()
            failure?.let { throw it }
            val record = CollectionResult(album, "Disco", null, "Bia", emptyList())
            return SearchResults(songs, emptyList(), listOf(record), emptyList(), emptyList())
        }
        override fun collection(playlistId: String, isCancelled: () -> Boolean): CollectionPage {
            failure?.let { throw it }
            return CollectionPage("ALBUM", playlistId, "Disco", null, "Bia", emptyList(), songs, 0, false)
        }
    }

    private lateinit var queue: DownloadQueue
    private lateinit var library: CarLibrary
    private lateinit var online: CarOnline
    private var started = CopyOnWriteArrayList<Unit>()

    @Before
    fun open() {
        queue = DownloadQueue(File(folder.root, "queue.json")) { online.onJob() }
        library = CarLibrary(folder.root) { queue.list() }
        online = CarOnline(Catalog(source), queue, AudioStore(File(folder.root, "audio")), library,
            executor, { started.add(Unit) }, searchTimeoutMs = 300, playTimeoutMs = 5000)
    }

    @After
    fun close() {
        hold?.countDown()
        executor.shutdownNow()
    }

    private fun result(videoId: String) =
        DownloadResult(AudioFile("$videoId.m4a", "audio/mp4", 10), 140, 100, null, null)

    @Test
    fun searchShowsSongsAndAlbumsAndIsAskedOnce() {
        val nodes = online.nodes("bia")
        assertEquals(listOf("Canção 0", "Canção 1", "Canção 2", "Disco"), nodes.map { it.title })
        assertTrue(nodes.all { it.group == "Na internet" && it.action == CarAction.DOWNLOAD })
        assertTrue(nodes.last().browsable)
        online.nodes("bia")
        assertEquals(1, searches)
        assertEquals("Canção 1", online.find(nodes[1].id)!!.title)
        assertEquals("Disco", online.find(nodes[3].id)!!.title)
    }

    @Test
    fun aFailedOrSlowSearchGivesNothingAndIsTriedAgain() {
        failure = java.net.UnknownHostException()
        assertTrue(online.nodes("bia").isEmpty())
        failure = null
        assertEquals(4, online.nodes("bia").size)
        hold = CountDownLatch(1)
        assertTrue(online.nodes("outra").isEmpty())
        hold!!.countDown()
        assertEquals(4, online.nodes("outra").size)
        assertEquals(3, searches)
    }

    @Test
    fun aSongPlaysAloneAndAnAlbumPlaysWhole() {
        val nodes = online.nodes("bia")
        val single = online.queue(nodes[1].id)!!
        assertEquals("video000001", single.items.single().videoId)
        assertEquals("", single.items.single().audioFile)
        assertTrue(single.items.single().online)
        val inside = online.children(nodes[3].id)!!
        assertEquals("Tocar tudo", inside[0].title)
        assertEquals(3, online.queue(inside[0].id)!!.items.size)
        assertEquals(2, online.queue(inside[3].id)!!.index)
    }

    @Test
    fun strangeIdsAreRefused() {
        assertNull(online.queue("liked"))
        assertNull(online.children("album:x"))
        expectError(ErrorCode.INVALID_INPUT) { online.queue("net||../../x") }
        expectError(ErrorCode.INVALID_INPUT) { online.children("netlist|https://x") }
        assertEquals(false, online.download("net||videoqualqu"))
    }

    @Test
    fun downloadingAnAlbumKeepsItTogether() {
        val nodes = online.nodes("bia")
        assertTrue(online.download(nodes[3].id))
        assertEquals(3, queue.list().size)
        assertTrue(queue.list().all { it.request.allowWebm && it.request.album == "Disco" })
        assertEquals("Disco", queue.collections().single().name)
        assertEquals(1, started.size)
        assertEquals(CarAction.DOWNLOADING, online.find(nodes[0].id)!!.action)
        assertEquals(CarAction.DOWNLOADING, online.find(nodes[3].id)!!.action)
        repeat(3) { queue.next()!!.let { run -> queue.complete(run, result(run.request.videoId)); queue.release(run) } }
        library.refresh()
        assertEquals(CarAction.DOWNLOADED, online.find(nodes[0].id)!!.action)
        assertEquals(CarAction.DOWNLOADED, online.find(nodes[3].id)!!.action)
    }

    @Test
    fun theSongBeingWaitedForGoesFirst() {
        val nodes = online.nodes("bia")
        online.download(nodes[3].id)
        val waiting = executor.submit<String> { online.audio("video000002") }
        while (started.size < 2) Thread.sleep(5)
        val run = queue.next()!!
        assertEquals("video000002", run.request.videoId)
        queue.complete(run, result("video000002"))
        assertEquals("video000002.m4a", waiting.get(5, TimeUnit.SECONDS))
    }

    @Test
    fun aFailedDownloadEndsTheWaitWithItsReason() {
        online.nodes("bia")
        val waiting = executor.submit<ErrorCode?> {
            try {
                online.audio("video000000")
                null
            } catch (error: OnlinePlayException) {
                error.code
            }
        }
        while (started.isEmpty()) Thread.sleep(5)
        queue.fail(queue.next()!!, JobError(ErrorCode.UNAVAILABLE, ErrorData()))
        assertEquals(ErrorCode.UNAVAILABLE, waiting.get(5, TimeUnit.SECONDS))
    }

    @Test
    fun choosingAnotherSongInterruptsTheWait() {
        online.nodes("bia")
        val ended = CountDownLatch(1)
        val thread = Thread {
            try {
                online.audio("video000000")
                fail()
            } catch (_: InterruptedIOException) {
                ended.countDown()
            }
        }
        thread.start()
        while (started.isEmpty()) Thread.sleep(5)
        thread.interrupt()
        assertTrue(ended.await(5, TimeUnit.SECONDS))
        // The download itself goes on.
        assertTrue(queue.hasQueued())
    }

    @Test
    fun aSongOfASavedQueueCanStillBeDownloaded() {
        try {
            online.audio(VIDEO_ID)
            fail()
        } catch (error: OnlinePlayException) {
            assertEquals(ErrorCode.NOT_FOUND, error.code)
        }
        online.remember(QueueItem("i", "online:$VIDEO_ID", "", "Um", "Ana", "", 90.0, VIDEO_ID, true))
        val waiting = executor.submit<String> { online.audio(VIDEO_ID) }
        while (started.isEmpty()) Thread.sleep(5)
        val run = queue.next()!!
        assertEquals("Um", run.request.title)
        queue.complete(run, result(VIDEO_ID))
        assertEquals("$VIDEO_ID.m4a", waiting.get(5, TimeUnit.SECONDS))
    }

    @Test
    fun withoutAPluginTheCarKnowsOnlyTheLibrary() {
        val nodes = online.nodes("bia")
        audioPlugin = false
        online.forget()

        assertTrue(online.nodes("bia").isEmpty())
        assertNull(online.voice("bia"))
        assertEquals(emptyList<CarNode>(), online.children(nodes[3].id))
        assertEquals(false, online.download(nodes[1].id))
        // A song left in the queue says why, and nothing is queued for it.
        try {
            online.audio("video000000")
            fail()
        } catch (error: OnlinePlayException) {
            assertEquals(ErrorCode.NO_PLUGIN, error.code)
        }
        assertTrue(queue.list().isEmpty())
    }

    @Test
    fun theCoverAddressGoesAsThePluginSentIt() {
        val url = "https://images.example.com/a=w60-h60"
        songs[0] = songs[0].copy(thumbnails = listOf(Thumbnail(url, 60, 60)))
        online.nodes("bia")
        assertEquals(url, online.coverUrl("video000000"))
    }
}
