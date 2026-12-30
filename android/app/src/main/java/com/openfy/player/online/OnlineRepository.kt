package com.openfy.player.online

import java.util.concurrent.Callable
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask

/** What the plugin calls. All methods block and must run off the main thread. */
class OnlineRepository(
    private val source: OnlineSource,
    private val store: AudioStore,
    private val downloader: AudioDownloader
) {
    private val inFlight = ConcurrentHashMap<String, FutureTask<Download>>()

    @Volatile
    private var closed = false

    fun close() {
        closed = true
    }

    fun searchSongs(query: String?): List<SongResult> {
        val valid = Validation.query(query)
        return try {
            source.searchSongs(valid)
        } catch (error: Exception) {
            throw Errors.map(error)
        }
    }

    /** A second call for a video already being downloaded waits for the first one. */
    fun downloadSong(videoId: String?, allowWebm: Boolean): Download {
        val id = Validation.videoId(videoId)
        val task = FutureTask(Callable { fetch(id, allowWebm) })
        val running = inFlight.putIfAbsent(id, task)
        if (running == null) {
            try {
                task.run()
            } finally {
                inFlight.remove(id, task)
            }
        }
        return try {
            (running ?: task).get()
        } catch (error: ExecutionException) {
            throw Errors.map(error.cause ?: error)
        } catch (error: InterruptedException) {
            throw Errors.map(error)
        }
    }

    private fun fetch(videoId: String, allowWebm: Boolean): Download {
        // A live view: a download registers itself before it creates its partial file.
        store.removeStaleParts(inFlight.keys)
        store.findDownload(videoId, allowWebm)?.let { return it }
        return downloader.download(
            videoId,
            allowWebm,
            resolve = { source.resolveAudio(videoId) },
            isCancelled = { closed || Thread.currentThread().isInterrupted }
        )
    }

    fun getAudioFile(name: String?): AudioFile = store.get(Validation.audioFile(name))

    fun deleteAudioFile(name: String?): Long = store.delete(Validation.audioFile(name))
}
