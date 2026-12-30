package com.openfy.player.online

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.net.SocketException
import java.net.UnknownHostException
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AudioDownloaderTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var directory: File
    private lateinit var store: AudioStore
    private val cdn = FakeCdn()
    private var resolutions = 0
    private val abort = Abort()
    private var space = Long.MAX_VALUE

    @Before
    fun setUp() {
        directory = File(folder.root, "audio")
        store = AudioStore(directory)
    }

    private fun download(
        allowWebm: Boolean = false,
        sink: (File) -> AudioSink = { FileAudioSink(it) },
        candidates: (Int) -> List<AudioCandidate> = { listOf(candidate()) }
    ): Download = AudioDownloader(cdn, store, { space }, { "test-agent" }, sink, chunkSize = 1000).download(
        VIDEO_ID,
        allowWebm,
        resolve = { ResolvedAudio(125, candidates(++resolutions)) },
        abort = abort
    )

    private fun assertNothingLeft() = assertEquals(emptyList<String>(), directory.list()!!.toList())

    @Test
    fun downloadsInRangesAndRenamesWhenComplete() {
        val download = download()

        assertEquals("$VIDEO_ID.m4a", download.file.audioFile)
        assertEquals("audio/mp4", download.file.mimeType)
        assertEquals(3500L, download.file.sizeBytes)
        assertEquals(140, download.itag)
        assertArrayEquals(cdn.data, File(directory, "$VIDEO_ID.m4a").readBytes())
        assertEquals(listOf("bytes=0-999", "bytes=1000-1999", "bytes=2000-2999", "bytes=3000-3499"), cdn.ranges)
        assertTrue(!File(directory, "$VIDEO_ID.m4a.part").exists())
    }

    @Test
    fun resolvesAgainAfterA403AndResumes() {
        cdn.intercept = { if (it == 2) status(403) else null }

        download()

        assertEquals(2, resolutions)
        assertEquals(listOf("bytes=0-999", "bytes=1000-1999", "bytes=1000-1999"), cdn.ranges.take(3))
        assertArrayEquals(cdn.data, File(directory, "$VIDEO_ID.m4a").readBytes())
    }

    @Test
    fun startsOverWhenTheNewStreamHasAnotherItag() {
        cdn.intercept = { if (it == 2) status(403) else null }

        val download = download { listOf(candidate(itag = if (it == 1) 140 else 139)) }

        assertEquals(139, download.itag)
        assertEquals("bytes=0-999", cdn.ranges[2])
        assertArrayEquals(cdn.data, File(directory, "$VIDEO_ID.m4a").readBytes())
    }

    @Test
    fun aPersistent403MeansTheExtractorIsOutdated() {
        cdn.intercept = { if (it > 1) status(403) else null }

        val error = expectError(ErrorCode.EXTRACTOR_OUTDATED) { download() }

        assertEquals(3, resolutions)
        assertEquals(403, error.data.httpStatus)
        assertEquals(140, error.data.itag)
        assertEquals(1000L, error.data.bytes)
        assertEquals(3500L, error.data.totalBytes)
        assertEquals(3, error.data.attempts)
        assertNothingLeft()
    }

    @Test
    fun aShortResponseIsAnInterruption() {
        cdn.intercept = {
            if (it == 2) status(206, mapOf("Content-Range" to "bytes 1000-1999/3500"), ByteArray(10)) else null
        }
        val error = expectError(ErrorCode.INTERRUPTED) { download() }
        assertEquals(1010L, error.data.bytes)
        assertNothingLeft()
    }

    @Test
    fun aDroppedConnectionIsAnInterruption() {
        cdn.intercept = { request ->
            if (request != 2) null else cdn.partial("bytes=1000-1999") {
                object : InputStream() {
                    override fun read(): Int = throw SocketException("Connection reset")
                    override fun read(b: ByteArray, off: Int, len: Int): Int = throw SocketException("Connection reset")
                }
            }
        }
        expectError(ErrorCode.INTERRUPTED) { download() }
        assertNothingLeft()
    }

    @Test
    fun noNetworkBeforeTheFirstByteIsOffline() {
        cdn.intercept = { throw UnknownHostException("rr1.googlevideo.com") }
        expectError(ErrorCode.OFFLINE) { download() }
        assertNothingLeft()
    }

    @Test
    fun cancellingRemovesThePartialFile() {
        cdn.intercept = {
            if (it == 2) abort.cancel()
            null
        }
        expectError(ErrorCode.CANCELLED) { download() }
        assertNothingLeft()
    }

    @Test
    fun cancellingClosesABlockedConnection() {
        // What the connection does once disconnected from another thread.
        var closed = false
        cdn.intercept = { request ->
            if (request != 2) null else {
                abort.onAbort { closed = true }
                cdn.partial("bytes=1000-1999") {
                    object : InputStream() {
                        override fun read(): Int = -1
                        override fun read(b: ByteArray, off: Int, len: Int): Int {
                            abort.cancel()?.invoke()
                            throw SocketException("Socket closed")
                        }
                    }
                }
            }
        }
        expectError(ErrorCode.CANCELLED) { download() }
        assertTrue(closed)
        assertNothingLeft()
    }

    @Test
    fun checksFreeSpaceBeforeWriting() {
        space = 100
        expectError(ErrorCode.NO_SPACE) { download() }
        assertNothingLeft()
    }

    @Test
    fun aFullDiskWhileWritingIsReportedAsNoSpace() {
        expectError(ErrorCode.NO_SPACE) {
            download(sink = { file ->
                object : AudioSink {
                    private val real = FileAudioSink(file)
                    override fun write(buffer: ByteArray, length: Int) {
                        throw IOException("write failed: ENOSPC (No space left on device)")
                    }
                    override fun sync() = real.sync()
                    override fun close() = real.close()
                }
            })
        }
        assertNothingLeft()
    }

    @Test
    fun tooManyRequestsIsNotRetried() {
        cdn.intercept = { status(429) }
        expectError(ErrorCode.RATE_LIMITED) { download() }
        assertEquals(1, cdn.ranges.size)
    }

    @Test
    fun acceptsTheWholeFileWhenTheRangeIsIgnored() {
        cdn.intercept = { status(200, mapOf("Content-Length" to "3500"), cdn.data) }
        assertEquals(3500L, download().file.sizeBytes)
    }

    @Test
    fun refusesASizeDifferentFromTheExtractor() {
        expectError(ErrorCode.INTERRUPTED) { download { listOf(candidate(size = 9999)) } }
        assertNothingLeft()
    }

    @Test
    fun followsARedirectToAnotherAudioHost() {
        cdn.intercept = {
            if (it == 1) status(302, mapOf("Location" to "https://rr2.googlevideo.com/videoplayback")) else null
        }
        download()
        assertEquals("https://rr2.googlevideo.com/videoplayback", cdn.urls[1])
    }

    @Test
    fun refusesARedirectOutOfTheAudioHosts() {
        cdn.intercept = { status(302, mapOf("Location" to "https://evil.test/a")) }
        expectError(ErrorCode.EXTRACTOR_OUTDATED) { download() }
        assertEquals(1, cdn.urls.size)
        assertNothingLeft()
    }

    @Test
    fun neverRequestsAUrlOutsideTheAudioHosts() {
        expectError(ErrorCode.EXTRACTOR_OUTDATED) { download { listOf(candidate(url = "http://evil.test/a")) } }
        assertEquals(0, cdn.urls.size)
    }

    @Test
    fun webmNeedsPermission() {
        val opus = { _: Int -> listOf(candidate(itag = 251, container = Container.WEBM)) }
        expectError(ErrorCode.UNSUPPORTED_FORMAT) { download(candidates = opus) }
        assertEquals("$VIDEO_ID.webm", download(allowWebm = true, candidates = opus).file.audioFile)
    }
}
