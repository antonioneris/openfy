package com.openfy.player.online

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private const val A = "videoAAAAAA"
private const val B = "videoBBBBBB"
private const val C = "videoCCCCCC"

/** Retries, holds and what stays on disk, with a clock moved by hand. */
class QueueTest {
    @get:Rule
    val folder = TemporaryFolder()

    private var now = 1_000_000L
    private lateinit var file: File
    private lateinit var queue: DownloadQueue

    @Before
    fun setUp() {
        file = File(folder.root, "queue.json")
        queue = open()
    }

    private fun open() = DownloadQueue(file, { now }, { 0.0 }, parallel = 2)

    private fun add(vararg ids: String) = queue.enqueue(ids.map { request(it) })

    private fun job(id: String) = queue.list().first { it.videoId == id }

    private fun fail(run: Run, code: ErrorCode) {
        queue.fail(run, JobError(code, ErrorData()))
        queue.release(run)
    }

    private fun finish(run: Run, lyrics: Lyrics? = null) {
        val result = DownloadResult(AudioFile("${run.request.videoId}.m4a", "audio/mp4", 10), 140, 125, null, lyrics)
        assertTrue(queue.complete(run, result))
        queue.release(run)
    }

    private fun states() = queue.list().map { it.state }

    private fun collection(vararg ids: String, id: String = "PLfixture00000000000000000") =
        DownloadCollection(id, "PLAYLIST", "Lista", "Dono", "", ids.toList())

    @Test
    fun atMostTwoRunAndTheyStartInOrder() {
        add(A, B, C)
        val first = queue.next()!!
        val second = queue.next()!!

        assertEquals(listOf(A, B), listOf(first.request.videoId, second.request.videoId))
        assertNull(queue.next())
        assertEquals(0, queue.readyCount())
        finish(second)
        assertEquals(C, queue.next()!!.request.videoId)
    }

    @Test
    fun aCancelledVideoQueuedAgainWaitsForTheOldRunToEnd() {
        add(A)
        val old = queue.next()!!
        queue.cancel(listOf(A))
        add(A)

        assertNull(queue.next())
        queue.release(old)
        assertEquals(A, queue.next()!!.request.videoId)
    }

    @Test
    fun aLostConnectionMidwayIsRetriedWithGrowingWaitsAndThenFails() {
        add(A)
        for ((attempt, wait) in listOf(5_000L, 30_000L, 120_000L).withIndex()) {
            fail(queue.next()!!, ErrorCode.INTERRUPTED)
            assertEquals(JobState.QUEUED, job(A).state)
            assertEquals(attempt + 1, job(A).attempts)
            assertEquals(now + wait, job(A).retryAt)
            assertEquals(wait, queue.readyIn())
            assertNull(queue.next())
            now += wait
        }
        fail(queue.next()!!, ErrorCode.INTERRUPTED)

        assertEquals(JobState.FAILED, job(A).state)
        assertEquals(4, job(A).attempts)
        assertNull(job(A).retryAt)
        assertNull(queue.readyIn())
    }

    @Test
    fun aWaitingJobDoesNotHoldTheOnesBehindIt() {
        add(A, B)
        fail(queue.next()!!, ErrorCode.INTERRUPTED)

        assertEquals(B, queue.next()!!.request.videoId)
    }

    @Test
    fun whatCannotWorkIsNeverRetried() {
        val codes = listOf(ErrorCode.UNAVAILABLE, ErrorCode.UNSUPPORTED_FORMAT, ErrorCode.INVALID_INPUT)
        add(A, B, C)
        for (code in codes) fail(queue.next()!!, code)

        assertEquals(List(3) { JobState.FAILED }, states())
    }

    @Test
    fun askingAgainRunsAWaitingJobNow() {
        add(A)
        fail(queue.next()!!, ErrorCode.INTERRUPTED)
        add(A)

        assertNull(job(A).retryAt)
        assertEquals(0, job(A).attempts)
        assertNotNull(queue.next())
    }

    @Test
    fun aRateLimitHoldsEveryJobAndFailsThemAllIfItPersists() {
        add(A, B, C)
        val first = queue.next()!!
        val second = queue.next()!!
        fail(first, ErrorCode.RATE_LIMITED)
        // The same limit seen by the other download counts once.
        fail(second, ErrorCode.RATE_LIMITED)

        assertEquals(List(3) { JobState.QUEUED }, states())
        assertNull(queue.next())
        assertEquals(60_000L, queue.readyIn())

        // Neither asking again nor reopening the app gets around it.
        add(A, B, C)
        queue = open()
        assertNull(queue.next())

        for (wait in listOf(60_000L, 300_000L)) {
            now += wait
            fail(queue.next()!!, ErrorCode.RATE_LIMITED)
        }
        assertEquals(900_000L, queue.readyIn())
        now += 900_000
        fail(queue.next()!!, ErrorCode.RATE_LIMITED)

        assertEquals(List(3) { JobState.FAILED }, states())
        assertTrue(queue.list().all { it.error!!.code == ErrorCode.RATE_LIMITED })
    }

    @Test
    fun withoutAConnectionTheQueueWaitsAndAskingAgainTriesAtOnce() {
        add(A, B)
        fail(queue.next()!!, ErrorCode.OFFLINE)

        assertNull(queue.next())
        assertEquals(10_000L, queue.readyIn())
        // A new request lifts the hold; the one that just failed still waits its turn.
        add(C)
        assertEquals(B, queue.next()!!.request.videoId)
    }

    @Test
    fun aConnectionThatStaysAwayFailsTheWholeQueue() {
        add(A, B)
        for (wait in listOf(10_000L, 60_000L, 180_000L)) {
            fail(queue.next()!!, ErrorCode.OFFLINE)
            now += wait
        }
        fail(queue.next()!!, ErrorCode.OFFLINE)

        assertEquals(List(2) { JobState.FAILED }, states())
        assertNull(queue.readyIn())
    }

    @Test
    fun aFullDeviceStopsTheQueueWithoutTouchingWhatIsDone() {
        add(A, B, C)
        finish(queue.next()!!)
        fail(queue.next()!!, ErrorCode.NO_SPACE)

        assertEquals(listOf(JobState.DONE, JobState.FAILED, JobState.FAILED), states())
        assertEquals(ErrorCode.NO_SPACE, job(C).error!!.code)
        assertNull(queue.next())
    }

    @Test
    fun waitsAndCollectionsSurviveARestart() {
        queue.enqueue(listOf(request(A), request(B)), collection(C, A, B))
        fail(queue.next()!!, ErrorCode.INTERRUPTED)
        finish(queue.next()!!, Lyrics(null, "linha 1\nlinha 2"))
        val jobs = queue.list()

        queue = open()

        assertEquals(jobs, queue.list())
        assertEquals(listOf(collection(C, A, B)), queue.collections())
        queue.acknowledgeCollections(listOf("PLfixture00000000000000000", "PLunknown000000000000"))
        queue = open()
        assertTrue(queue.collections().isEmpty())
        assertEquals(jobs, queue.list())
    }

    @Test
    fun theCollectionCountsWhatIsNoLongerPending() {
        queue.enqueue(listOf(request(A), request(B)), collection(C, A, B))
        finish(queue.next()!!)

        // C was already in the library.
        assertEquals(Batch("Lista", 2, 3), queue.batchOf(B))
        assertNull(queue.batchOf("videoDDDDDD"))
    }

    @Test
    fun theFormatOfThePreviousVersionIsReadAndConverted() {
        add(A, B)
        finish(queue.next()!!, Lyrics("[00:01.00] a", null))
        val jobs = queue.list()
        val legacy = JSONArray()
        jobs.forEach { legacy.put(JobJson.toStored(it).apply { remove("attempts"); remove("retryAt") }) }
        file.writeText(legacy.toString())

        queue = open()

        assertEquals(jobs, queue.list())
        assertFalse(file.readText().startsWith("["))
        assertEquals(jobs, open().list())
    }

    @Test
    fun aWriteCutInTheMiddleLosesOnlyThatChange() {
        add(A)
        add(B)
        file.appendText("{\"put\":[{\"request\"")

        queue = open()
        add(C)

        assertEquals(listOf(A, B, C), open().list().map { it.videoId })
    }

    @Test
    fun whatCannotBeStoredIsNotAccepted() {
        val blocked = File(folder.newFile("taken"), "queue.json")
        queue = DownloadQueue(blocked, { now }, { 0.0 })

        expectError(ErrorCode.UNKNOWN) { queue.enqueue(listOf(request(A)), collection(A)) }

        assertTrue(queue.list().isEmpty())
        assertTrue(queue.collections().isEmpty())
    }

    @Test
    fun aChangeAppendsOnlyItself() {
        queue.enqueue((0 until 50).map { request("video%06d".format(it)) })
        val size = file.length()

        finish(queue.next()!!)

        assertTrue(file.length() - size < 1000)
    }

    @Test
    fun twoThousandJobsStayFast() {
        val started = System.currentTimeMillis()
        val ids = (0 until 2000).map { "video%06d".format(it) }
        val words = Lyrics("[00:01.00] linha\n".repeat(100), null)
        queue.enqueue(ids.map { request(it) }, collection(*ids.toTypedArray()))
        while (true) finish(queue.next() ?: break, words)
        ids.chunked(100).forEach { queue.acknowledge(it.take(50)) }

        queue = open()

        assertEquals(1000, queue.list().size)
        assertEquals(2000, queue.collections().single().videoIds.size)
        assertTrue(System.currentTimeMillis() - started < 120_000)
    }

    @Test
    fun theRequestedCollectionIsChecked() {
        fun json() = JSONObject()
            .put("collectionId", "PLfixture00000000000000000")
            .put("type", "PLAYLIST")
            .put("name", "Lista")
            .put("artist", "Dono")
            .put("coverUrl", "https://192.168.0.1/a.jpg")
            .put("videoIds", JSONArray().put(A))

        assertEquals("", Validation.collection(json()).coverUrl)
        val broken = listOf<(JSONObject) -> Unit>(
            { it.put("collectionId", "../x") },
            { it.put("type", "MIX") },
            { it.put("name", "a".repeat(1001)) },
            { it.put("videoIds", JSONArray().put("../../../a")) },
            { it.put("videoIds", JSONArray(List(5001) { A })) }
        )
        for (change in broken) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.collection(json().also(change)) }
        }
    }

    @Test
    fun aRecordThatCannotBeReadIsLeftOutAlone() {
        val file = File(folder.root, "partly.json")
        val written = DownloadQueue(file)
        written.enqueue(listOf(request(A), request(B)))
        file.writeText(file.readText().replaceFirst("\"videoId\":\"$A\"", "\"videoId\":\"../x\""))

        assertEquals(listOf(B), DownloadQueue(file).list().map { it.videoId })
    }
}
