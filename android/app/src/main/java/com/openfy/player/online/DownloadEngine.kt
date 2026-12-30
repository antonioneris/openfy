package com.openfy.player.online

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor

/** Runs the queue, one job at a time, on [worker]. */
class DownloadEngine(
    val queue: DownloadQueue,
    private val source: OnlineSource,
    private val store: AudioStore,
    private val downloader: AudioDownloader,
    private val covers: CoverStore,
    private val lyrics: LyricsClient,
    private val worker: Executor,
    /** Closes connections away from the caller's thread, which may be the main one. */
    private val closer: Executor,
    private val beforeJob: () -> Unit = {}
) {
    /** True from [pause] until the next [start]. */
    @Volatile
    var paused = false
        private set

    /** Called on the worker when it has nothing left to do. */
    val idleListeners = CopyOnWriteArrayList<() -> Unit>()

    fun start() {
        paused = false
        worker.execute {
            while (!paused) {
                val run = queue.next() ?: break
                process(run)
            }
            idleListeners.forEach { it() }
        }
    }

    /** Stops after putting the running job back in line, until [start] is called. */
    fun pause() {
        paused = true
        close(queue.requeueActive())
    }

    fun cancel(videoIds: Collection<String>) {
        val running = queue.activeVideoId()
        val (removed, stop) = queue.cancel(videoIds)
        close(stop)
        for (videoId in removed) {
            covers.delete(videoId)
            // The running download removes its own partial file when it stops.
            if (videoId != running) store.removeParts(videoId)
        }
    }

    /** The notification's button: everything unfinished ends as cancelled. */
    fun cancelFromNotification() {
        val running = queue.activeVideoId()
        val (cancelled, stop) = queue.cancelFromSystem()
        close(stop)
        cancelled.filter { it != running }.forEach {
            covers.delete(it)
            store.removeParts(it)
        }
    }

    fun acknowledge(videoIds: Collection<String>) {
        queue.acknowledge(videoIds).forEach { covers.delete(it.videoId) }
    }

    private fun close(stop: (() -> Unit)?) {
        if (stop != null) closer.execute { stop() }
    }

    private fun process(run: Run) {
        val request = run.request
        var downloaded: String? = null
        try {
            beforeJob()
            // Nothing else writes while this runs: any partial file is a leftover.
            store.removeStaleParts(emptySet())
            val download = store.findDownload(request.videoId, request.allowWebm) ?: downloader.download(
                request.videoId,
                request.allowWebm,
                resolve = { source.resolveAudio(request.videoId) },
                abort = run.abort,
                onProgress = { bytes, total -> queue.progress(run, bytes, total) }
            ).also { downloaded = it.file.audioFile }
            // Both are extras: they return null instead of failing.
            val cover = covers.fetch(request.videoId, request.coverUrl, run.abort)
            val words = lyrics.fetch(
                request.title, request.artist, request.album, download.duration ?: request.duration, run.abort
            )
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

    /** After a cancellation, removes what this run created. */
    private fun discard(videoId: String, downloaded: String?) {
        // A requeued job keeps its files; a cancelled or removed one does not.
        if (queue.isWaiting(videoId)) return
        covers.delete(videoId)
        if (downloaded != null) store.delete(downloaded)
    }
}
