package com.openfy.player.online

import java.io.File
import java.io.FileOutputStream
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
    val allowWebm: Boolean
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
    val error: JobError? = null
) {
    val videoId: String get() = request.videoId
}

/** One attempt at a job. A cancelled or replaced run can no longer change the queue. */
class Run(val request: DownloadRequest) {
    val abort = Abort()
}

/**
 * The download queue, kept on disk with atomic writes. [onChange] is called with
 * the lock held, so it must not block or call back into the queue.
 */
class DownloadQueue(
    private val file: File,
    private val clock: () -> Long = { System.nanoTime() / 1_000_000 },
    private val onChange: (Job) -> Unit = {}
) {
    private val jobs = LinkedHashMap<String, Job>()
    private var active: Run? = null
    private var lastProgress = 0L

    init {
        load()
    }

    @Synchronized
    fun list(): List<Job> = jobs.values.toList()

    /** Whether the job is still going to use files of this video. */
    @Synchronized
    fun isWaiting(videoId: String): Boolean =
        jobs[videoId]?.let { it.state == JobState.QUEUED || it.state == JobState.DONE } == true

    @Synchronized
    fun hasQueued(): Boolean = jobs.values.any { it.state == JobState.QUEUED }

    @Synchronized
    fun activeVideoId(): String? = active?.request?.videoId

    /** A queued, running or finished job is left alone; a failed one starts over. */
    @Synchronized
    fun enqueue(requests: List<DownloadRequest>) {
        val changed = mutableListOf<Job>()
        for (request in requests) {
            val current = jobs[request.videoId]
            if (current == null || current.state == JobState.FAILED) {
                val job = Job(request)
                jobs[request.videoId] = job
                changed.add(job)
            } else if (current.state == JobState.DONE) {
                // Nothing to download: say again that it is ready.
                changed.add(current)
            }
        }
        save()
        changed.forEach(onChange)
    }

    /** Takes the first queued job; null when there is none or one is already running. */
    @Synchronized
    fun next(): Run? {
        if (active != null) return null
        val job = jobs.values.firstOrNull { it.state == JobState.QUEUED } ?: return null
        val run = Run(job.request)
        active = run
        lastProgress = 0
        update(job.copy(state = JobState.RUNNING, bytes = 0, totalBytes = null, error = null))
        return run
    }

    /** Kept in memory only, and reported at most about three times a second. */
    @Synchronized
    fun progress(run: Run, bytes: Long, totalBytes: Long) {
        val job = current(run) ?: return
        val updated = job.copy(bytes = bytes, totalBytes = totalBytes.takeIf { it > 0 })
        jobs[job.videoId] = updated
        val now = clock()
        if (lastProgress == 0L || now - lastProgress >= PROGRESS_INTERVAL_MS || bytes == totalBytes) {
            lastProgress = now
            onChange(updated)
        }
    }

    /** False if the job was cancelled or requeued meanwhile. */
    @Synchronized
    fun complete(run: Run, result: DownloadResult): Boolean {
        val job = current(run) ?: return false
        active = null
        val size = result.file.sizeBytes
        update(job.copy(state = JobState.DONE, bytes = size, totalBytes = size, result = result))
        return true
    }

    @Synchronized
    fun fail(run: Run, error: JobError) {
        val job = current(run) ?: return
        active = null
        update(job.copy(state = JobState.FAILED, error = error))
    }

    /** Frees the run that ended without changing its job. */
    @Synchronized
    fun release(run: Run) {
        if (active === run) active = null
    }

    /**
     * Forgets queued, running and failed jobs; finished ones stay, so a download
     * that completed first wins. Returns the removed ids and how to stop the run.
     */
    @Synchronized
    fun cancel(videoIds: Collection<String>): Pair<List<String>, (() -> Unit)?> {
        val removed = videoIds.distinct().filter { id -> jobs[id]?.let { it.state != JobState.DONE } == true }
        var stop: (() -> Unit)? = null
        val running = active
        if (running != null && running.request.videoId in removed) {
            stop = running.abort.cancel()
            active = null
        }
        removed.forEach { jobs.remove(it) }
        save()
        return removed to stop
    }

    /**
     * Cancel asked outside the web side, from the notification. The jobs are kept as
     * failed with CANCELLED, so that the screen hears about it.
     */
    @Synchronized
    fun cancelFromSystem(): Pair<List<String>, (() -> Unit)?> {
        val pending = jobs.values.filter { it.state == JobState.QUEUED || it.state == JobState.RUNNING }
        val stop = active?.abort?.cancel()
        active = null
        pending.forEach { update(it.copy(state = JobState.FAILED, error = JobError(ErrorCode.CANCELLED, ErrorData()))) }
        return pending.map { it.videoId } to stop
    }

    /** Stops the running job and puts it back in line, keeping its place. */
    @Synchronized
    fun requeueActive(): (() -> Unit)? {
        val running = active ?: return null
        // Looked up first: an aborted run no longer owns its job.
        val job = current(running)
        val stop = running.abort.cancel()
        if (job != null) update(job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null))
        active = null
        return stop
    }

    /** Forgets finished jobs and returns them. */
    @Synchronized
    fun acknowledge(videoIds: Collection<String>): List<Job> {
        val done = videoIds.distinct().mapNotNull { jobs[it] }.filter { it.state == JobState.DONE }
        done.forEach { jobs.remove(it.videoId) }
        save()
        return done
    }

    private fun current(run: Run): Job? =
        if (active === run && !run.abort.isAborted) jobs[run.request.videoId] else null

    private fun update(job: Job) {
        jobs[job.videoId] = job
        save()
        onChange(job)
    }

    private fun load() {
        if (!file.isFile) return
        try {
            val array = JSONArray(file.readText())
            for (index in 0 until array.length()) {
                var job = JobJson.fromStored(array.getJSONObject(index))
                // Whatever was running when the app closed starts again.
                if (job.state == JobState.RUNNING) job = job.copy(state = JobState.QUEUED, bytes = 0, totalBytes = null)
                jobs[job.videoId] = job
            }
        } catch (error: Exception) {
            // Keep the unreadable file for inspection and start empty.
            jobs.clear()
            file.renameTo(File(file.path + ".bad"))
        }
    }

    /** A failed write keeps the queue working in memory. */
    private fun save() {
        val temporary = File(file.path + ".tmp")
        try {
            val array = JSONArray()
            jobs.values.forEach { array.put(JobJson.toStored(it)) }
            file.parentFile?.mkdirs()
            FileOutputStream(temporary).use {
                it.write(array.toString().toByteArray(Charsets.UTF_8))
                it.fd.sync()
            }
            if (!temporary.renameTo(file)) temporary.delete()
        } catch (error: Exception) {
            temporary.delete()
        }
    }

    private companion object {
        const val PROGRESS_INTERVAL_MS = 300L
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
            error
        )
    }
}
