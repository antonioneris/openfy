package com.openfy.player.online

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/** NativeDownloadRequest of the contract. */
data class DownloadRequest(
    val videoId: String,
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val duration: Long?,
    val allowWebm: Boolean,
    /** Who the album belongs to; empty for a loose song. */
    val albumArtist: String = ""
)

/** A finished download. Only file names are kept; URIs are built when sent. */
data class DownloadResult(
    val file: AudioFile,
    val itag: Int,
    val duration: Long?,
    val coverName: String?,
    val lyrics: Lyrics?
)

enum class JobState { QUEUED, RUNNING, DONE, FAILED }

data class JobError(val code: ErrorCode, val data: ErrorData)

data class Job(
    val request: DownloadRequest,
    val state: JobState = JobState.QUEUED,
    val bytes: Long = 0,
    val totalBytes: Long? = null,
    val result: DownloadResult? = null,
    val error: JobError? = null,
    /** Automatic attempts that already failed. */
    val attempts: Int = 0,
    /** While queued after a failure: when it may run again, in epoch milliseconds. */
    val retryAt: Long? = null
) {
    val videoId: String get() = request.videoId
}

/** NativeCollection of the contract: an album or playlist being downloaded. */
data class DownloadCollection(
    val collectionId: String,
    val type: String,
    val name: String,
    val artist: String,
    val coverUrl: String,
    val videoIds: List<String>
)

/** How far the collection of a job is, for the notification. */
data class Batch(val name: String, val finished: Int, val total: Int)

/** One attempt at a job. A cancelled or replaced run can no longer change the queue. */
class Run(val request: DownloadRequest) {
    val abort = Abort()
    internal var lastProgress = 0L
}

/**
 * The download queue and the collections being downloaded, kept on disk (see
 * [QueueFile]). [onChange] is called with the lock held, so it must not block or
 * call back into the queue.
 *
 * Failures are retried here: connection losses with a growing wait, a rate limit
 * by holding the whole queue. [clock] is wall time, because waits are stored.
 */
class DownloadQueue(
    file: File,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val jitter: () -> Double = { Math.random() },
    parallel: Int = DEFAULT_PARALLEL,
    private val onChange: (Job) -> Unit = {}
) {
    /** How many jobs run at once; lowering it lets the running ones finish. */
    @Volatile
    var parallel = parallel.coerceIn(1, MAX_PARALLEL)
        set(value) { field = value.coerceIn(1, MAX_PARALLEL) }

    private val disk = QueueFile(file)
    private val jobs = LinkedHashMap<String, Job>()
    private val collections = LinkedHashMap<String, DownloadCollection>()

    /** Runs not yet released, cancelled ones included: their files may still be in use. */
    private val running = LinkedHashMap<String, Run>()

    /** Nothing starts before this; [holdCode] says why. */
    private var holdUntil = 0L
    private var holdCode: ErrorCode? = null
    private var rateStrikes = 0

    init {
        load()
    }

    @Synchronized
    fun list(): List<Job> = jobs.values.toList()

    @Synchronized
    fun collections(): List<DownloadCollection> = collections.values.toList()

    /** Jobs and collections of the same instant. */
    @Synchronized
    fun snapshot(): Pair<List<Job>, List<DownloadCollection>> = list() to collections()

    /** Whether the job is still going to use files of this video. */
    @Synchronized
    fun isWaiting(videoId: String): Boolean =
        jobs[videoId]?.let { it.state == JobState.QUEUED || it.state == JobState.DONE } == true

    @Synchronized
    fun hasQueued(): Boolean = jobs.values.any { it.state == JobState.QUEUED }

    @Synchronized
    fun queuedCount(): Int = jobs.values.count { it.state == JobState.QUEUED }

    @Synchronized
    fun runningIds(): Set<String> = running.keys.toSet()

    /** How many runs [next] would give now. */
    @Synchronized
    fun readyCount(): Int {
        val now = clock()
        val free = parallel - running.size
        if (free <= 0 || now < holdUntil) return 0
        return jobs.values.asSequence().filter { isReady(it, now) }.take(free).count()
    }

    /** Milliseconds until a queued job may start; null when none is queued. */
    @Synchronized
    fun readyIn(): Long? {
        val earliest = jobs.values.asSequence()
            .filter { it.state == JobState.QUEUED }
            .minOfOrNull { it.retryAt ?: 0L } ?: return null
        return (maxOf(earliest, holdUntil) - clock()).coerceAtLeast(0)
    }

    /** The song somebody is waiting to hear goes before everything else. */
    private var preferred: String? = null

    @Synchronized
    fun prefer(videoId: String) {
        preferred = videoId
    }

    @Synchronized
    fun job(videoId: String): Job? = jobs[videoId]

    /** Milliseconds until this job may start. */
    @Synchronized
    fun readyIn(videoId: String): Long =
        (maxOf(jobs[videoId]?.retryAt ?: 0L, holdUntil) - clock()).coerceAtLeast(0)

    /** The collection the video belongs to, counting whatever is no longer pending. */
    @Synchronized
    fun batchOf(videoId: String): Batch? {
        val collection = collections.values.firstOrNull { videoId in it.videoIds } ?: return null
        val pending = collection.videoIds.count {
            val state = jobs[it]?.state
            state == JobState.QUEUED || state == JobState.RUNNING
        }
        return Batch(collection.name, collection.videoIds.size - pending, collection.videoIds.size)
    }

    /**
     * Adds the requests and the collection in one write. A running or finished job is
     * left alone, a failed one starts over and one waiting to retry runs now.
     * Throws if it cannot be stored, and then nothing is added.
     */
    @Synchronized
    fun enqueue(requests: List<DownloadRequest>, collection: DownloadCollection? = null) {
        val added = requests.map { it.videoId }.toSet().count { it !in jobs }
        val newCollection = collection != null && collection.collectionId !in collections
        if (jobs.size + added > MAX_JOBS || (newCollection && collections.size >= MAX_COLLECTIONS)) {
            throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = "queue is full"))
        }
        val jobsBefore = LinkedHashMap(jobs)
        val collectionsBefore = LinkedHashMap(collections)
        val changed = LinkedHashMap<String, Job>()
        val ready = mutableListOf<Job>()
        for (request in requests) {
            val current = jobs[request.videoId]
            if (current == null || current.state == JobState.FAILED) {
                val job = Job(request)
                jobs[request.videoId] = job
                changed[job.videoId] = job
            } else if (current.state == JobState.QUEUED && current.retryAt != null) {
                val job = current.copy(retryAt = null, attempts = 0)
                jobs[request.videoId] = job
                changed[job.videoId] = job
            } else if (current.state == JobState.DONE) {
                // Nothing to download: say again that it is ready.
                ready.add(current)
            }
        }
        // Asking again is worth a new try without a connection, never against a rate limit.
        val lifted = requests.isNotEmpty() && holdCode == ErrorCode.OFFLINE
        val holdBefore = holdUntil
        if (lifted) holdUntil = 0
        if (collection != null) collections[collection.collectionId] = collection
        try {
            persist(changed.values, collection = collection, hold = lifted)
        } catch (error: Exception) {
            jobs.clear()
            jobs.putAll(jobsBefore)
            collections.clear()
            collections.putAll(collectionsBefore)
            holdUntil = holdBefore
            throw diskError(error)
        }
        changed.values.forEach(onChange)
        ready.forEach(onChange)
    }

    /** Takes the first job ready to run; null when there is none or the limit is reached. */
    @Synchronized
    fun next(): Run? {
        val now = clock()
        if (running.size >= parallel || now < holdUntil) return null
        val job = jobs[preferred]?.takeIf { isReady(it, now) }
            ?: jobs.values.firstOrNull { isReady(it, now) } ?: return null
        val run = Run(job.request)
        running[job.videoId] = run
        // Not stored: a running job is read back as queued anyway.
        val started = job.copy(state = JobState.RUNNING, bytes = 0, totalBytes = null, retryAt = null)
        jobs[job.videoId] = started
        onChange(started)
        return run
    }

    /** Kept in memory only, and reported at most about three times a second per job. */
    @Synchronized
    fun progress(run: Run, bytes: Long, totalBytes: Long) {
        val job = current(run) ?: return
        val updated = job.copy(bytes = bytes, totalBytes = totalBytes.takeIf { it > 0 })
        jobs[job.videoId] = updated
        val now = clock()
        if (run.lastProgress == 0L || now - run.lastProgress >= PROGRESS_INTERVAL_MS || bytes == totalBytes) {
            run.lastProgress = now
            onChange(updated)
        }
    }

    /** False if the job was cancelled or requeued meanwhile. */
    @Synchronized
    fun complete(run: Run, result: DownloadResult): Boolean {
        val job = current(run) ?: return false
        val size = result.file.sizeBytes
        val done = job.copy(state = JobState.DONE, bytes = size, totalBytes = size, result = result)
        val calm = rateStrikes > 0 && clock() >= holdUntil
        if (calm) rateStrikes = 0
        store(listOf(done), hold = calm)
        return true
    }

    /** Requeues the job with a wait, or fails it, and at times everything behind it. */
    @Synchronized
    fun fail(run: Run, error: JobError) {
        val job = current(run) ?: return
        val now = clock()
        val attempts = job.attempts + 1
        fun failed(target: Job) = target.copy(state = JobState.FAILED, error = error, retryAt = null)
        fun waiting(until: Long) =
            job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null, attempts = attempts, retryAt = until)
        /** This job and every queued one: trying them would only repeat the failure. */
        fun failAll() = listOf(failed(job.copy(attempts = attempts))) +
            jobs.values.filter { it.state == JobState.QUEUED }.map(::failed)

        when (error.code) {
            ErrorCode.RATE_LIMITED -> {
                if (holdCode == ErrorCode.RATE_LIMITED && now < holdUntil) {
                    // The other download hit the same limit: it is counted once.
                    store(listOf(waiting(holdUntil)))
                } else if (rateStrikes >= RATE_DELAYS.size) {
                    rateStrikes = 0
                    holdUntil = 0
                    store(failAll(), hold = true)
                } else {
                    holdUntil = now + jittered(RATE_DELAYS[rateStrikes], 0.2)
                    holdCode = ErrorCode.RATE_LIMITED
                    rateStrikes++
                    store(listOf(waiting(holdUntil)), hold = true)
                }
            }
            ErrorCode.NO_SPACE -> store(failAll())
            // The plugin was turned off meanwhile: the song waits for another, at no cost.
            ErrorCode.NO_PLUGIN -> store(listOf(job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null)))
            ErrorCode.OFFLINE -> {
                if (attempts < MAX_ATTEMPTS) {
                    val until = now + jittered(OFFLINE_DELAYS[attempts - 1], 0.5)
                    // Without a connection the others would only spend their attempts.
                    if (until > holdUntil) {
                        holdUntil = until
                        holdCode = ErrorCode.OFFLINE
                    }
                    store(listOf(waiting(until)), hold = true)
                } else {
                    if (holdCode == ErrorCode.OFFLINE) holdUntil = 0
                    store(failAll(), hold = true)
                }
            }
            ErrorCode.INTERRUPTED -> {
                if (attempts < MAX_ATTEMPTS) {
                    store(listOf(waiting(now + jittered(INTERRUPTED_DELAYS[attempts - 1], 0.5))))
                } else {
                    store(listOf(failed(job.copy(attempts = attempts))))
                }
            }
            else -> store(listOf(failed(job.copy(attempts = attempts))))
        }
    }

    /** Frees the place of a run, once nothing of it touches the files anymore. */
    @Synchronized
    fun release(run: Run) {
        if (running[run.request.videoId] === run) running.remove(run.request.videoId)
    }

    /**
     * Forgets queued, running and failed jobs; finished ones stay, so a download
     * that completed first wins. Returns the removed ids and how to stop their runs.
     */
    @Synchronized
    fun cancel(videoIds: Collection<String>): Pair<List<String>, List<() -> Unit>> {
        val removed = videoIds.distinct().filter { id -> jobs[id]?.let { it.state != JobState.DONE } == true }
        val stops = removed.mapNotNull { running[it]?.abort?.cancel() }
        removed.forEach { jobs.remove(it) }
        if (removed.isNotEmpty()) persist(emptyList(), removed = removed)
        return removed to stops
    }

    /**
     * Cancel asked outside the web side, from the notification. The jobs are kept as
     * failed with CANCELLED, so that the screen hears about it.
     */
    @Synchronized
    fun cancelFromSystem(): Pair<List<String>, List<() -> Unit>> {
        val pending = jobs.values.filter { it.state == JobState.QUEUED || it.state == JobState.RUNNING }
        val stops = running.values.mapNotNull { it.abort.cancel() }
        val cancelled = JobError(ErrorCode.CANCELLED, ErrorData())
        store(pending.map { it.copy(state = JobState.FAILED, error = cancelled, retryAt = null) })
        return pending.map { it.videoId } to stops
    }

    /** Stops the running jobs and puts them back in line, keeping their places. */
    @Synchronized
    fun requeueRunning(): List<() -> Unit> = running.values.toList().mapNotNull { run ->
        // Looked up first: an aborted run no longer owns its job.
        val job = current(run)
        val stop = run.abort.cancel()
        if (job != null) {
            val queued = job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null)
            jobs[job.videoId] = queued
            onChange(queued)
        }
        stop
    }

    /** Forgets finished jobs and returns them. Throws if that cannot be stored. */
    @Synchronized
    fun acknowledge(videoIds: Collection<String>): List<Job> {
        val done = videoIds.distinct().mapNotNull { jobs[it] }.filter { it.state == JobState.DONE }
        if (done.isEmpty()) return done
        val before = LinkedHashMap(jobs)
        done.forEach { jobs.remove(it.videoId) }
        try {
            persist(emptyList(), removed = done.map { it.videoId })
        } catch (error: Exception) {
            jobs.clear()
            jobs.putAll(before)
            throw diskError(error)
        }
        return done
    }

    @Synchronized
    fun acknowledgeCollections(collectionIds: Collection<String>) {
        val removed = collectionIds.distinct().filter { it in collections }
        if (removed.isEmpty()) return
        val before = LinkedHashMap(collections)
        removed.forEach { collections.remove(it) }
        try {
            persist(emptyList(), removedCollections = removed)
        } catch (error: Exception) {
            collections.clear()
            collections.putAll(before)
            throw diskError(error)
        }
    }

    private fun diskError(error: Exception) = OnlineException(
        if (Errors.isNoSpace(error)) ErrorCode.NO_SPACE else ErrorCode.UNKNOWN,
        ErrorData(detail = Errors.describe(error)),
        error
    )

    private fun isReady(job: Job, now: Long): Boolean =
        job.state == JobState.QUEUED && job.videoId !in running && (job.retryAt ?: 0L) <= now

    private fun current(run: Run): Job? =
        if (running[run.request.videoId] === run && !run.abort.isAborted) jobs[run.request.videoId] else null

    private fun jittered(delay: Long, spread: Double): Long = delay + (delay * spread * jitter()).toLong()

    /** For changes made by the worker: a failed write keeps the queue working in memory. */
    private fun store(changed: List<Job>, hold: Boolean = false) {
        changed.forEach { jobs[it.videoId] = it }
        try {
            persist(changed, hold = hold)
        } catch (error: Exception) {
            // The next write replaces the whole file.
        }
        changed.forEach(onChange)
    }

    private fun persist(
        changed: Collection<Job>,
        removed: List<String> = emptyList(),
        collection: DownloadCollection? = null,
        removedCollections: List<String> = emptyList(),
        hold: Boolean = false
    ) {
        if (!disk.canAppend() || disk.appended >= maxOf(COMPACT_AFTER, jobs.size)) {
            disk.rewrite(everything())
            return
        }
        val transaction = transaction(changed, listOfNotNull(collection))
        if (removed.isNotEmpty()) transaction.put("remove", JSONArray(removed))
        if (removedCollections.isNotEmpty()) transaction.put("removeCollections", JSONArray(removedCollections))
        if (hold) transaction.put("hold", holdJson())
        disk.append(transaction)
    }

    private fun everything() = transaction(jobs.values, collections.values).put("hold", holdJson())

    private fun transaction(changed: Collection<Job>, added: Collection<DownloadCollection>): JSONObject {
        val result = JSONObject()
        if (changed.isNotEmpty()) {
            result.put("put", JSONArray().also { list -> changed.forEach { list.put(JobJson.toStored(it)) } })
        }
        if (added.isNotEmpty()) {
            result.put("collections", JSONArray().also { list -> added.forEach { list.put(JobJson.toJson(it)) } })
        }
        return result
    }

    private fun holdJson() = JSONObject()
        .put("until", holdUntil)
        .put("code", holdCode?.name ?: JSONObject.NULL)
        .put("rateStrikes", rateStrikes)

    private fun replay(transaction: JSONObject) {
        transaction.optJSONArray("put")?.let { list ->
            for (index in 0 until list.length()) readable { restore(list.getJSONObject(index)) }
        }
        transaction.optJSONArray("remove")?.let { list ->
            for (index in 0 until list.length()) jobs.remove(list.getString(index))
        }
        transaction.optJSONArray("collections")?.let { list ->
            for (index in 0 until list.length()) readable {
                val collection = Validation.collection(list.getJSONObject(index))
                collections[collection.collectionId] = collection
            }
        }
        transaction.optJSONArray("removeCollections")?.let { list ->
            for (index in 0 until list.length()) collections.remove(list.getString(index))
        }
        transaction.optJSONObject("hold")?.let {
            holdUntil = it.getLong("until")
            holdCode = if (it.isNull("code")) null else ErrorCode.valueOf(it.getString("code"))
            rateStrikes = it.getInt("rateStrikes")
        }
    }

    /** A record that cannot be read is left out, without losing the others. */
    private fun readable(read: () -> Unit) {
        try {
            read()
        } catch (_: Exception) {
            // Only this one is lost.
        }
    }

    private fun restore(value: JSONObject) {
        var job = JobJson.fromStored(value)
        // Whatever was running when the app closed starts again.
        if (job.state == JobState.RUNNING) job = job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null)
        jobs[job.videoId] = job
    }

    private fun load() {
        try {
            val loaded = disk.read()
            loaded.legacy?.let { for (index in 0 until it.length()) readable { restore(it.getJSONObject(index)) } }
            loaded.transactions.forEach(::replay)
            // A wait this long can only come from a clock that was changed.
            val latest = clock() + LONGEST_WAIT_MS
            if (holdUntil > latest) holdUntil = 0
            for (job in jobs.values.toList()) {
                if ((job.retryAt ?: 0L) > latest) jobs[job.videoId] = job.copy(retryAt = null)
            }
            if (loaded.needsRewrite) {
                try {
                    disk.rewrite(everything())
                } catch (error: Exception) {
                    // The old file is still there, and the next write tries again.
                }
            }
        } catch (error: Exception) {
            jobs.clear()
            collections.clear()
            holdUntil = 0
            disk.setAside()
        }
    }

    companion object {
        const val DEFAULT_PARALLEL = 4
        /** The most the settings offer: more only brings the service's limits sooner. */
        const val MAX_PARALLEL = 8
        const val MAX_ATTEMPTS = 4
        const val MAX_JOBS = 10_000
        const val MAX_COLLECTIONS = 200
        private const val COMPACT_AFTER = 500
        private const val PROGRESS_INTERVAL_MS = 300L
        private const val LONGEST_WAIT_MS = 60L * 60 * 1000
        private val INTERRUPTED_DELAYS = longArrayOf(5_000, 30_000, 120_000)
        private val OFFLINE_DELAYS = longArrayOf(10_000, 60_000, 180_000)
        private val RATE_DELAYS = longArrayOf(60_000, 300_000, 900_000)
    }
}

/** NativeJob as JSON, both for the web side and for the disk. */
object JobJson {
    private fun orNull(value: Any?): Any = value ?: JSONObject.NULL

    private fun JSONObject.text(name: String): String? = if (isNull(name)) null else getString(name)

    private fun JSONObject.number(name: String): Long? = if (isNull(name)) null else getLong(name)

    private fun request(value: DownloadRequest) = JSONObject()
        .put("videoId", value.videoId)
        .put("title", value.title)
        .put("artist", value.artist)
        .put("album", value.album)
        .put("coverUrl", value.coverUrl)
        .put("duration", orNull(value.duration))
        .put("allowWebm", value.allowWebm)
        .put("albumArtist", value.albumArtist)

    private fun errorData(value: ErrorData) = JSONObject().apply {
        value.detail?.let { put("detail", it) }
        value.httpStatus?.let { put("httpStatus", it) }
        value.itag?.let { put("itag", it) }
        value.bytes?.let { put("bytes", it) }
        value.totalBytes?.let { put("totalBytes", it) }
        value.attempts?.let { put("attempts", it) }
    }

    private fun lyrics(value: Lyrics?): Any =
        if (value == null) JSONObject.NULL
        else JSONObject().put("synced", orNull(value.synced)).put("plain", orNull(value.plain))

    private fun job(value: Job, result: (DownloadResult) -> JSONObject) = JSONObject()
        .put("request", request(value.request))
        .put("state", value.state.name.lowercase())
        .put("attempts", value.attempts)
        .put("retryAt", orNull(value.retryAt))
        .put("bytes", value.bytes)
        .put("totalBytes", orNull(value.totalBytes))
        .put("result", orNull(value.result?.let(result)))
        .put(
            "error",
            orNull(value.error?.let { JSONObject().put("code", it.code.name).put("data", errorData(it.data)) })
        )

    private fun result(value: DownloadResult) = JSONObject()
        .put("audioFile", value.file.audioFile)
        .put("mimeType", value.file.mimeType)
        .put("sizeBytes", value.file.sizeBytes)
        .put("itag", value.itag)
        .put("duration", orNull(value.duration))
        .put("lyrics", lyrics(value.lyrics))

    fun toWire(value: Job, audioUri: (String) -> String, coverUri: (String) -> String): JSONObject =
        job(value) {
            result(it)
                .put("uri", audioUri(it.file.audioFile))
                .put("coverUri", orNull(it.coverName?.let(coverUri)))
        }

    fun toStored(value: Job): JSONObject = job(value) { result(it).put("coverName", orNull(it.coverName)) }

    fun toJson(value: DownloadCollection): JSONObject = JSONObject()
        .put("collectionId", value.collectionId)
        .put("type", value.type)
        .put("name", value.name)
        .put("artist", value.artist)
        .put("coverUrl", value.coverUrl)
        .put("videoIds", JSONArray(value.videoIds))

    fun fromStored(value: JSONObject): Job {
        val request = Validation.downloadRequest(value.getJSONObject("request"))
        val result = value.optJSONObject("result")?.let {
            val words = it.optJSONObject("lyrics")
            DownloadResult(
                AudioFile(Validation.audioFile(it.getString("audioFile")), it.getString("mimeType"), it.getLong("sizeBytes")),
                it.getInt("itag"),
                it.number("duration"),
                it.text("coverName"),
                words?.let { lyrics -> Lyrics(lyrics.text("synced"), lyrics.text("plain")) }
            )
        }
        val error = value.optJSONObject("error")?.let {
            val data = it.getJSONObject("data")
            JobError(
                ErrorCode.valueOf(it.getString("code")),
                ErrorData(
                    data.text("detail"),
                    data.number("httpStatus")?.toInt(),
                    data.number("itag")?.toInt(),
                    data.number("bytes"),
                    data.number("totalBytes"),
                    data.number("attempts")?.toInt()
                )
            )
        }
        return Job(
            request,
            JobState.valueOf(value.getString("state").uppercase()),
            value.getLong("bytes"),
            value.number("totalBytes"),
            result,
            error,
            value.optInt("attempts", 0),
            if (value.has("retryAt")) value.number("retryAt") else null
        )
    }
}
