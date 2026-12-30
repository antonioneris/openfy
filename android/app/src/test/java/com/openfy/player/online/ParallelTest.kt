package com.openfy.player.online

import java.io.File
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val A = "videoAAAAAA"
private const val B = "videoBBBBBB"
private const val C = "videoCCCCCC"

/** Two real worker threads, each held inside its job until the test lets it go. */
class ParallelTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val workers = Executors.newFixedThreadPool(DownloadQueue.MAX_PARALLEL)
    private val closer = Executors.newSingleThreadExecutor()
    private val started = LinkedBlockingQueue<String>()
    private val gates = ConcurrentHashMap<String, CountDownLatch>()
    private val inside: MutableSet<String> = Collections.synchronizedSet(mutableSetOf<String>())
    @Volatile
    private var most = 0
    private val idle = LinkedBlockingQueue<Unit>()
    private lateinit var queue: DownloadQueue
    private lateinit var engine: DownloadEngine
    private lateinit var audio: File

    private val source = object : OnlineSource {
        override fun searchSongs(query: String) = emptyList<SongResult>()
        override fun searchArtists(query: String) = emptyList<ArtistResult>()
        override fun searchAlbums(query: String) = emptyList<CollectionResult>()
        override fun searchPlaylists(query: String) = emptyList<CollectionResult>()
        override fun artistHeader(artistId: String) = ArtistHeader("", emptyList())
        override fun collection(playlistId: String, limit: Int, isCancelled: () -> Boolean): CollectionPage =
            throw UnsupportedOperationException()
        override fun resolveAudio(videoId: String): ResolvedAudio {
            inside.add(videoId)
            most = maxOf(most, inside.size)
            started.add(videoId)
            gate(videoId).await(10, TimeUnit.SECONDS)
            inside.remove(videoId)
            return ResolvedAudio(125, listOf(candidate()))
        }
        override fun streamUserAgent() = "test-agent"
    }

    private fun gate(videoId: String) = gates.getOrPut(videoId) { CountDownLatch(1) }

    private fun letGo(videoId: String) = gate(videoId).countDown()

    private fun nextStarted(): String? = started.poll(5, TimeUnit.SECONDS)

    private fun awaitIdle() = assertTrue(idle.poll(10, TimeUnit.SECONDS) != null)

    private fun state(videoId: String) = queue.list().first { it.videoId == videoId }.state

    @Before
    fun setUp() {
        audio = File(folder.root, "audio")
        val store = AudioStore(audio)
        val cdn = FakeCdn()
        val none = AudioHttp { _, _, _ -> status(404) }
        queue = DownloadQueue(File(folder.root, "queue.json"), parallel = 2)
        engine = DownloadEngine(
            queue, source, store,
            AudioDownloader(
                AudioHttp { url, headers, abort -> synchronized(cdn) { cdn.get(url, headers, abort) } },
                store, { Long.MAX_VALUE }, { "test" }, chunkSize = 1000
            ),
            CoverStore(File(folder.root, "covers"), none), LyricsClient(none), workers, closer
        )
        engine.idleListeners.add { idle.add(Unit) }
    }

    @After
    fun tearDown() {
        gates.values.forEach { it.countDown() }
        workers.shutdownNow()
        closer.shutdownNow()
    }

    private fun startThree() {
        queue.enqueue(listOf(request(A), request(B), request(C)))
        engine.start()
        assertEquals(setOf(A, B), setOf(nextStarted(), nextStarted()))
    }

    @Test
    fun twoDownloadAtOnceAndNeverThree() {
        startThree()
        assertNull(started.poll(200, TimeUnit.MILLISECONDS))
        // A second start, as when more songs are added, opens no third place.
        engine.start()
        assertNull(started.poll(200, TimeUnit.MILLISECONDS))

        letGo(A)
        assertEquals(C, nextStarted())
        letGo(B)
        letGo(C)
        awaitIdle()

        assertEquals(2, most)
        assertEquals(List(3) { JobState.DONE }, queue.list().map { it.state })
    }

    @Test
    fun aHigherLimitOpensAPlaceAtOnceAndStaysWithinTheMost() {
        startThree()
        engine.limit(3)
        assertEquals(C, nextStarted())
        listOf(A, B, C).forEach(::letGo)
        awaitIdle()
        assertEquals(3, most)
        engine.limit(99)
        assertEquals(DownloadQueue.MAX_PARALLEL, queue.parallel)
        engine.limit(0)
        assertEquals(1, queue.parallel)
    }

    @Test
    fun cancellingOneLetsTheOtherFinish() {
        startThree()
        engine.cancel(listOf(A))
        letGo(A)
        letGo(B)
        letGo(C)
        awaitIdle()

        assertEquals(listOf(B, C), queue.list().map { it.videoId })
        assertEquals(List(2) { JobState.DONE }, queue.list().map { it.state })
        assertEquals(emptyList<String>(), audio.list()!!.filter { it.startsWith(A) })
    }

    @Test
    fun pausingPutsBothBackInLine() {
        startThree()
        engine.pause()
        letGo(A)
        letGo(B)
        awaitIdle()

        assertEquals(List(3) { JobState.QUEUED }, listOf(state(A), state(B), state(C)))
        letGo(C)
        engine.start()
        awaitIdle()
        assertEquals(List(3) { JobState.DONE }, queue.list().map { it.state })
    }
}
