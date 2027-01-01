package com.openfy.player.online

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor

/** Runs the queue, a few jobs at a time, on [worker]. */
class DownloadEngine(
    val queue: DownloadQueue,
    private val source: OnlineSource,
    private val store: AudioStore,
    private val downloader: AudioDownloader,
    private val covers: CoverStore,
    private val lyrics: LyricsClient,
    /** Needs as many threads as the queue runs jobs at once. */
    private val worker: Executor,
    /** Closes connections away from the caller's thread, which may be the main one. */
    private val closer: Executor,
    private val beforeJob: () -> Unit = {}
) {
    /** True from [pause] until the next [start]. */
    @Volatile
    var paused = false
        private set

    /** Called on the worker when nothing is running and nothing can start now. */
    val idleListeners = CopyOnWriteArrayList<() -> Unit>()

    private val lock = Any()

    /** Loops taking jobs from the queue. */
    private var slots = 0
    private var cleaned = false

    fun start() {
        paused = false
        if (!fill()) {
            worker.execute { notifyIfIdle() }
        }
    }

    /** How many songs download at once; more places open at once if something is running. */
    fun limit(parallel: Int) {
        queue.parallel = parallel
        if (synchronized(lock) { slots > 0 }) fill()
    }

    /** Stops after putting the running jobs back in line, until [start] is called. */
    fun pause() {
        synchronized(lock) { paused = true }
        close(queue.requeueRunning())
    }

    fun cancel(videoIds: Collection<String>) {
        val running = queue.runningIds()
        val (removed, stops) = queue.cancel(videoIds)
        close(stops)
        for (videoId in removed) {
            covers.delete(videoId)
            // A running download removes its own partial file when it stops.
            if (videoId !in running) store.removeParts(videoId)
        }
        // Whoever waits for a retry that will no longer come must hear it.
        worker.execute { notifyIfIdle() }
    }

    /** The notification's button: everything unfinished ends as cancelled. */
    fun cancelFromNotification() {
        val running = queue.runningIds()
        val (cancelled, stops) = queue.cancelFromSystem()
        close(stops)
        cancelled.filter { it !in running }.forEach {
            covers.delete(it)
            store.removeParts(it)
        }
    }

    fun acknowledge(videoIds: Collection<String>) {
        queue.acknowledge(videoIds).forEach { covers.delete(it.videoId) }
    }

    private fun close(stops: List<() -> Unit>) {
        stops.forEach { stop -> closer.execute { stop() } }
    }

    /** Starts the loops that have a job waiting; false if there is none at all. */
    private fun fill(): Boolean {
        val wanted = synchronized(lock) { if (paused) 0 else queue.readyCount() }
        repeat(wanted) {
            synchronized(lock) {
                if (slots >= queue.parallel) return true
                slots++
            }
            worker.execute { drain() }
        }
        return synchronized(lock) { wanted > 0 || slots > 0 }
    }

    private fun drain() {
        while (true) {
            val run = synchronized(lock) {
                // Once, before anything writes: partial files left by a killed app.
                if (!cleaned) {
                    cleaned = true
                    store.removeStaleParts(emptySet())
                }
                val next = if (paused) null else queue.next()
                if (next == null) slots--
                next
            } ?: break
            process(run)
            // Jobs may have become ready while only this loop was busy.
            fill()
        }
        notifyIfIdle()
    }

    private fun notifyIfIdle() {
        if (synchronized(lock) { slots == 0 }) idleListeners.forEach { it() }
    }

    private fun process(run: Run) {
        val request = run.request
        var downloaded: String? = null
        try {
            beforeJob()
            val download = store.findDownload(request.videoId, request.allowWebm) ?: downloader.download(
                request.videoId,
                request.allowWebm,
                resolve = { source.resolveAudio(request.videoId) },
                abort = run.abort,
                onProgress = { bytes, total -> queue.progress(run, bytes, total) }
            ).also { downloaded = it.file.audioFile }
            // Both are extras: they return null instead of failing.
            val cover = covers.fetch(request.videoId, coverUrl(run), run.abort)
            val words = lyrics.fetch(
                request.title, request.artist, request.album, download.duration ?: request.duration, run.abort
            )
            store.move(MoveItem(download.file.audioFile, request.title,
                request.albumArtist.ifEmpty { request.artist }, request.album))
            val result = DownloadResult(download.file, download.itag, download.duration, cover?.name, words)
            if (!queue.complete(run, result)) discard(request.videoId, downloaded)
        } catch (error: Throwable) {
            val mapped = Errors.map(error)
            queue.fail(run, JobError(mapped.code, mapped.data))
            discard(request.videoId, downloaded)
        } finally {
            queue.release(run)
        }
    }

    /** The album cover in place of a video's picture; the original one if none is found. */
    private fun coverUrl(run: Run): String {
        val request = run.request
        if (!SongCover.isVideoImage(request.coverUrl)) return request.coverUrl
        try {
            val query = SongCover.query(request.title, request.artist)
            // The same search does not always bring the song. An error ends it: a limit is not insisted on.
            repeat(3) {
                if (run.abort.isAborted) return request.coverUrl
                SongCover.find(request.title, request.artist, source.searchSongs(query))?.let { return it }
            }
        } catch (error: Exception) {
            return request.coverUrl
        }
        return request.coverUrl
    }

    /** After a cancellation, removes what this run created. */
    private fun discard(videoId: String, downloaded: String?) {
        // A requeued job keeps its files; a cancelled or removed one does not.
        if (queue.isWaiting(videoId)) return
        covers.delete(videoId)
        if (downloaded != null) store.delete(downloaded)
    }
}
