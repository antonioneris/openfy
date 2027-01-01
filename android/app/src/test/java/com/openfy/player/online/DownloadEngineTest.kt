package com.openfy.player.online

import java.io.File
import java.net.UnknownHostException
import java.util.concurrent.Executor
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val SECOND = "MdzF0rFOC9Y"

fun request(videoId: String = VIDEO_ID, cover: String = "") =
    DownloadRequest(videoId, "Title", "Artist", "Album", cover, 125, false)

class DownloadEngineTest {
    @get:Rule
    val folder = TemporaryFolder()

    private lateinit var queueFile: File
    private lateinit var audio: File
    private lateinit var covers: File
    private lateinit var queue: DownloadQueue
    private lateinit var engine: DownloadEngine
    private val cdn = FakeCdn()
    private var now = 1_000_000L
    private val changes = mutableListOf<Job>()
    private val resolved = mutableListOf<String>()
    private var onResolve: (String) -> Unit = {}
    /** Cover and lyrics answers; by default both are missing. */
    private var extras: (String) -> AudioResponse = { status(404) }

    private var songs: (String) -> List<SongResult> = { emptyList() }

    private val source = object : OnlineSource {
        override fun searchSongs(query: String) = songs(query)
        override fun searchArtists(query: String) = emptyList<ArtistResult>()
        override fun searchAlbums(query: String) = emptyList<CollectionResult>()
        override fun searchPlaylists(query: String) = emptyList<CollectionResult>()
        override fun artistHeader(artistId: String) = ArtistHeader("", emptyList())
        override fun collection(playlistId: String, limit: Int, isCancelled: () -> Boolean): CollectionPage =
            throw UnsupportedOperationException()
        override fun resolveAudio(videoId: String): ResolvedAudio {
            resolved.add(videoId)
            onResolve(videoId)
            return ResolvedAudio(125, listOf(candidate()))
        }
        override fun streamUserAgent() = "test-agent"
    }

    @Before
    fun setUp() {
        queueFile = File(folder.root, "queue.json")
        audio = File(folder.root, "audio")
        covers = File(folder.root, "covers")
        start()
    }

    /** A new process reading what is on disk. The worker runs on the caller's thread. */
    private fun start() {
        val direct = Executor { it.run() }
        val store = AudioStore(audio)
        val http = AudioHttp { url, _, _ -> extras(url) }
        queue = DownloadQueue(queueFile, { now }, { 0.0 }, parallel = 2) { changes.add(it) }
        engine = DownloadEngine(
            queue, source, store,
            AudioDownloader(cdn, store, { Long.MAX_VALUE }, { "test" }, chunkSize = 1000),
            CoverStore(covers, http), LyricsClient(http), direct, direct
        )
    }

    private fun job(videoId: String = VIDEO_ID) = queue.list().first { it.videoId == videoId }

    private fun files(directory: File) = directory.list()?.sorted() ?: emptyList()

    @Test
    fun downloadsInOrderAndKeepsFinishedJobsUntilAcknowledged() {
        queue.enqueue(listOf(request(), request(SECOND)))
        engine.start()

        assertEquals(listOf(VIDEO_ID, SECOND), resolved)
        assertEquals(listOf(JobState.DONE, JobState.DONE), queue.list().map { it.state })
        assertEquals(3500L, job().result!!.file.sizeBytes)
        assertEquals(3500L, job().bytes)
        assertNull(job().result!!.lyrics)
        assertNull(job().result!!.coverName)

        engine.acknowledge(listOf(VIDEO_ID, "unknownVid1"))
        assertEquals(listOf(SECOND), queue.list().map { it.videoId })
        assertTrue(File(audio, "$VIDEO_ID.m4a").exists())
    }

    @Test
    fun savesTheCoverAndLyrics() {
        extras = { url ->
            if (url.startsWith("https://lrclib.net/")) {
                status(200, body = """{"syncedLyrics":"[00:01.00] a","plainLyrics":null}""".toByteArray())
            } else {
                status(200, mapOf("Content-Type" to "image/jpeg"), ByteArray(10))
            }
        }
        queue.enqueue(listOf(request(cover = "https://lh3.googleusercontent.com/a")))
        engine.start()

        assertEquals("$VIDEO_ID.jpg", job().result!!.coverName)
        assertEquals(Lyrics("[00:01.00] a", null), job().result!!.lyrics)
        engine.acknowledge(listOf(VIDEO_ID))
        assertEquals(emptyList<String>(), files(covers))
    }

    @Test
    fun coverAndLyricsFailuresDoNotFailTheDownload() {
        extras = { throw UnknownHostException("lrclib.net") }
        queue.enqueue(listOf(request(cover = "https://lh3.googleusercontent.com/a")))
        engine.start()

        assertEquals(JobState.DONE, job().state)
        assertNull(job().result!!.coverName)
        assertNull(job().result!!.lyrics)
    }

    /** Downloads one song and returns the pictures that were asked for. */
    private fun coversAsked(cover: String): List<String> {
        val asked = mutableListOf<String>()
        extras = { url ->
            if (url.startsWith("https://lrclib.net/")) status(404)
            else {
                asked.add(url)
                status(200, mapOf("Content-Type" to "image/jpeg"), ByteArray(10))
            }
        }
        queue.enqueue(listOf(request(cover = cover)))
        engine.start()
        assertEquals(JobState.DONE, job().state)
        return asked
    }

    private val small = "https://yt3.googleusercontent.com/c=w120-h120-l90-rj"
    private val large = "https://yt3.googleusercontent.com/c=w544-h544-l90-rj"
    private val frame = "https://i.ytimg.com/vi/x/hqdefault.jpg"

    private fun albumSong() =
        SongResult(SECOND, "Title", null, "Artist", null, listOf(Thumbnail(small, 120, 120)))

    @Test
    fun aVideoPictureGivesWayToTheAlbumCover() {
        var searches = 0
        songs = {
            searches++
            listOf(albumSong())
        }

        assertEquals(listOf(large), coversAsked(frame))
        assertEquals(1, searches)
    }

    @Test
    fun theSearchIsRepeatedWhenNothingMatches() {
        var searches = 0
        songs = { if (++searches < 2) emptyList() else listOf(albumSong()) }

        assertEquals(listOf(large), coversAsked(frame))
        assertEquals(2, searches)
    }

    @Test
    fun threeSearchesWithoutAMatchKeepThePicture() {
        var searches = 0
        songs = {
            searches++
            emptyList()
        }

        assertEquals(listOf(frame), coversAsked(frame))
        assertEquals(3, searches)
    }

    @Test
    fun anAlbumPictureIsNotSearchedFor() {
        songs = { throw AssertionError("searched") }

        val cover = "https://lh3.googleusercontent.com/a"
        assertEquals(listOf(cover), coversAsked(cover))
    }

    @Test
    fun aFailedCoverSearchKeepsThePicture() {
        var searches = 0
        songs = {
            searches++
            throw UnknownHostException("music.youtube.com")
        }

        assertEquals(listOf(frame), coversAsked(frame))
        assertEquals(1, searches)
    }

    @Test
    fun aFailedJobRestartsWhenEnqueuedAgain() {
        onResolve = { throw OnlineException(ErrorCode.UNAVAILABLE) }
        queue.enqueue(listOf(request(), request(SECOND)))
        engine.start()
        assertEquals(listOf(JobState.FAILED, JobState.FAILED), queue.list().map { it.state })
        assertEquals(ErrorCode.UNAVAILABLE, job().error!!.code)

        onResolve = {}
        queue.enqueue(listOf(request()))
        engine.start()

        assertEquals(JobState.DONE, job().state)
        assertNull(job().error)
        assertEquals(JobState.FAILED, job(SECOND).state)
    }

    @Test
    fun aDuplicateIsNotQueuedOrDownloadedTwice() {
        queue.enqueue(listOf(request(), request()))
        queue.enqueue(listOf(request()))
        assertEquals(1, queue.list().size)
        engine.start()

        // Still listed: enqueueing again only reports it.
        changes.clear()
        queue.enqueue(listOf(request()))
        assertEquals(listOf(JobState.DONE), changes.map { it.state })

        // Acknowledged: the audio on disk is reused.
        engine.acknowledge(listOf(VIDEO_ID))
        queue.enqueue(listOf(request()))
        engine.start()
        assertEquals(1, resolved.size)
        assertEquals(JobState.DONE, job().state)
    }

    @Test
    fun survivesBeingClosedInTheMiddle() {
        queue.enqueue(listOf(request(), request(SECOND)))
        queue.next()
        assertEquals(JobState.RUNNING, job().state)
        File(audio.apply { mkdirs() }, "$VIDEO_ID.m4a.part").writeText("half")

        start()

        assertEquals(listOf(JobState.QUEUED, JobState.QUEUED), queue.list().map { it.state })
        assertEquals(request(), job().request)
        engine.start()
        assertEquals(listOf(JobState.DONE, JobState.DONE), queue.list().map { it.state })
        assertFalse(files(audio).any { it.endsWith(".part") })
    }

    @Test
    fun finishedAndFailedJobsSurviveARestart() {
        extras = { url ->
            if (url.startsWith("https://lrclib.net/")) status(200, body = """{"plainLyrics":"a"}""".toByteArray())
            else status(404)
        }
        onResolve = { if (it == SECOND) throw OnlineException(ErrorCode.UNAVAILABLE) }
        queue.enqueue(listOf(request(), request(SECOND)))
        engine.start()
        val before = queue.list()

        start()

        assertEquals(before, queue.list())
        assertFalse(File(queueFile.path + ".tmp").exists())
    }

    @Test
    fun anUnreadableQueueStartsEmpty() {
        queueFile.writeText("{broken")
        start()
        assertTrue(queue.list().isEmpty())
        assertTrue(File(queueFile.path + ".bad").exists())
    }

    @Test
    fun cancellingAQueuedJobRemovesItAndItsPartialFile() {
        queue.enqueue(listOf(request(), request(SECOND)))
        File(audio.apply { mkdirs() }, "$SECOND.m4a.part").writeText("half")

        engine.cancel(listOf(SECOND))

        assertEquals(listOf(VIDEO_ID), queue.list().map { it.videoId })
        assertEquals(emptyList<String>(), files(audio))
    }

    @Test
    fun cancellingTheRunningJobStopsItAndTheNextOneRuns() {
        queue.enqueue(listOf(request(), request(SECOND)))
        cdn.intercept = {
            if (it == 2) engine.cancel(listOf(VIDEO_ID))
            null
        }
        engine.start()

        assertEquals(listOf(SECOND), queue.list().map { it.videoId })
        assertEquals(JobState.DONE, job(SECOND).state)
        assertEquals(listOf("$SECOND.m4a", "$SECOND.m4a.meta"), files(audio))
    }

    @Test
    fun cancellingAfterTheAudioArrivedDiscardsIt() {
        // The last moment before the job is done: while the lyrics are asked for.
        extras = {
            engine.cancel(listOf(VIDEO_ID))
            status(404)
        }
        queue.enqueue(listOf(request()))
        engine.start()

        assertTrue(queue.list().isEmpty())
        assertEquals(emptyList<String>(), files(audio))
    }

    @Test
    fun aJobThatFinishedFirstSurvivesCancel() {
        queue.enqueue(listOf(request()))
        engine.start()

        engine.cancel(listOf(VIDEO_ID))

        assertEquals(JobState.DONE, job().state)
        assertTrue(File(audio, "$VIDEO_ID.m4a").exists())
    }

    @Test
    fun cancellingAFailedJobForgetsIt() {
        onResolve = { throw OnlineException(ErrorCode.UNAVAILABLE) }
        queue.enqueue(listOf(request()))
        engine.start()

        engine.cancel(listOf(VIDEO_ID))

        assertTrue(queue.list().isEmpty())
    }

    @Test
    fun cancellingFromTheNotificationIsReportedToTheScreen() {
        queue.enqueue(listOf(request(), request(SECOND)))
        cdn.intercept = {
            if (it == 2) engine.cancelFromNotification()
            null
        }
        engine.start()

        assertEquals(listOf(JobState.FAILED, JobState.FAILED), queue.list().map { it.state })
        assertEquals(ErrorCode.CANCELLED, job().error!!.code)
        assertEquals(ErrorCode.CANCELLED, changes.last { it.videoId == VIDEO_ID }.error!!.code)
        assertEquals(listOf(VIDEO_ID), resolved)
        assertEquals(emptyList<String>(), files(audio))
    }

    @Test
    fun pausingKeepsTheJobForLater() {
        queue.enqueue(listOf(request(), request(SECOND)))
        cdn.intercept = {
            if (it == 2) engine.pause()
            null
        }
        engine.start()

        assertEquals(listOf(JobState.QUEUED, JobState.QUEUED), queue.list().map { it.state })
        cdn.intercept = { null }
        engine.start()
        assertEquals(listOf(JobState.DONE, JobState.DONE), queue.list().map { it.state })
    }

    @Test
    fun reportsProgressAtMostAFewTimesASecond() {
        var now = 1L
        val seen = mutableListOf<Long>()
        val throttled = DownloadQueue(File(folder.root, "other.json"), { now }) { seen.add(it.bytes) }
        throttled.enqueue(listOf(request()))
        val run = throttled.next()!!
        seen.clear()

        for (step in 1..10) {
            now += 100
            throttled.progress(run, step * 100L, 10_000)
        }

        assertEquals(listOf(100L, 400L, 700L, 1000L), seen)
    }

    @Test
    fun theWireFormatFollowsTheContract() {
        queue.enqueue(listOf(request()))
        engine.start()

        val json = JobJson.toWire(job(), { "file:///audio/$it" }, { "file:///covers/$it" })

        assertEquals(setOf("request", "state", "attempts", "retryAt", "bytes", "totalBytes", "result", "error"), json.keys().asSequence().toSet())
        assertEquals("done", json.getString("state"))
        assertTrue(json.isNull("error"))
        assertEquals(
            setOf("videoId", "title", "artist", "album", "coverUrl", "duration", "allowWebm", "albumArtist"),
            json.getJSONObject("request").keys().asSequence().toSet()
        )
        val result = json.getJSONObject("result")
        assertEquals(
            setOf("audioFile", "uri", "mimeType", "sizeBytes", "itag", "duration", "coverUri", "lyrics"),
            result.keys().asSequence().toSet()
        )
        assertEquals("file:///audio/$VIDEO_ID.m4a", result.getString("uri"))
        assertTrue(result.isNull("coverUri"))
        assertTrue(result.isNull("lyrics"))
    }
}
