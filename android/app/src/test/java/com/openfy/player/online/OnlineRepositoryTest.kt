package com.openfy.player.online

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class OnlineRepositoryTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var directory: File
    private lateinit var repository: OnlineRepository
    private val resolutions = AtomicInteger()
    private var onResolve: () -> Unit = {}

    private val source = object : OnlineSource {
        override fun searchSongs(query: String) = emptyList<SongResult>()
        override fun resolveAudio(videoId: String): ResolvedAudio {
            resolutions.incrementAndGet()
            onResolve()
            return ResolvedAudio(125, listOf(candidate()))
        }
        override fun streamUserAgent() = "test-agent"
    }

    @Before
    fun setUp() {
        directory = folder.newFolder("audio")
        val store = AudioStore(directory)
        repository = OnlineRepository(source, store, AudioDownloader(FakeCdn(), store, { Long.MAX_VALUE }, { "test" }))
    }

    @Test
    fun returnsTheExistingFileWithoutDownloadingAgain() {
        val first = repository.downloadSong(VIDEO_ID, false)
        val second = repository.downloadSong(VIDEO_ID, false)
        assertEquals(first, second)
        assertEquals(1, resolutions.get())
    }

    /** Starts a second call while the first is resolving, and only then lets it finish. */
    private fun concurrentCalls(release: () -> Unit = {}): List<Any?> {
        val entered = CountDownLatch(1)
        val gate = CountDownLatch(1)
        onResolve = {
            entered.countDown()
            gate.await(5, TimeUnit.SECONDS)
            release()
        }
        val results = List(2) { AtomicReference<Any?>() }
        val threads = results.map { result ->
            Thread { result.set(runCatching { repository.downloadSong(VIDEO_ID, false) }.let { it.getOrNull() ?: it.exceptionOrNull() }) }
        }
        threads[0].start()
        assertTrue(entered.await(5, TimeUnit.SECONDS))
        threads[1].start()
        val deadline = System.currentTimeMillis() + 5000
        while (threads[1].state != Thread.State.WAITING && System.currentTimeMillis() < deadline) Thread.sleep(5)
        gate.countDown()
        threads.forEach { it.join(5000) }
        return results.map { it.get() }
    }

    @Test
    fun aSecondCallJoinsTheFirstDownload() {
        val (first, second) = concurrentCalls()
        assertTrue(first is Download)
        assertEquals(first, second)
        assertEquals(1, resolutions.get())
    }

    @Test
    fun aJoinedCallGetsTheSameFailure() {
        val results = concurrentCalls { throw java.net.UnknownHostException("youtube") }
        assertEquals(listOf(ErrorCode.OFFLINE, ErrorCode.OFFLINE), results.map { (it as OnlineException).code })
        assertEquals(1, resolutions.get())
    }

    @Test
    fun removesStalePartialFiles() {
        val stale = File(directory, "aaaaaaaaaaa.m4a.part").apply { writeText("old") }
        repository.downloadSong(VIDEO_ID, false)
        assertFalse(stale.exists())
    }

    @Test
    fun getsAndDeletesFiles() {
        val name = repository.downloadSong(VIDEO_ID, false).file.audioFile
        assertEquals(3500L, repository.getAudioFile(name).sizeBytes)
        assertEquals(3500L, repository.deleteAudioFile(name))
        assertEquals(0L, repository.deleteAudioFile(name))
        assertEquals(emptyList<String>(), directory.list()!!.toList())
        expectError(ErrorCode.NOT_FOUND) { repository.getAudioFile(name) }
        expectError(ErrorCode.INVALID_INPUT) { repository.getAudioFile("../x") }
        expectError(ErrorCode.INVALID_INPUT) { repository.downloadSong("../x", false) }
    }
}
