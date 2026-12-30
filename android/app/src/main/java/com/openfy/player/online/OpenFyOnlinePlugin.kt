package com.openfy.player.online

import android.net.Uri
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import org.json.JSONObject

/** Bridge for the contract in src/services/online/nativePlugin.ts. */
@CapacitorPlugin(name = "OpenFyOnline")
class OpenFyOnlinePlugin : Plugin() {

    private val executor = Executors.newCachedThreadPool()

    private val audioDirectory: File by lazy { File(context.noBackupFilesDir, "audio") }

    // Created on first use, on a worker thread and after Capacitor's own plugins have loaded.
    private val repository: OnlineRepository by lazy {
        NoYouTubeCookies.install()
        val source = NewPipeSource(OpenFyDownloader())
        val store = AudioStore(audioDirectory)
        val downloader = AudioDownloader(
            http = UrlConnectionAudioHttp(),
            store = store,
            freeSpace = { audioDirectory.usableSpace },
            userAgent = { source.streamUserAgent() }
        )
        OnlineRepository(source, store, downloader)
    }

    @Volatile
    private var started: OnlineRepository? = null

    private fun repository(): OnlineRepository = repository.also { started = it }

    @PluginMethod
    fun searchSongs(call: PluginCall) = answer(call) {
        val songs = JSArray()
        repository().searchSongs(call.getString("query")).forEach { songs.put(toJson(it)) }
        JSObject().put("songs", songs)
    }

    @PluginMethod
    fun downloadSong(call: PluginCall) = answer(call) {
        val allowWebm = call.data.opt("allowWebm") as? Boolean
            ?: throw OnlineException(ErrorCode.INVALID_INPUT, ErrorData(detail = "allowWebm"))
        val download = repository().downloadSong(call.getString("videoId"), allowWebm)
        toJson(download.file)
            .put("videoId", download.videoId)
            .put("itag", download.itag)
            .put("duration", download.duration ?: JSONObject.NULL)
    }

    @PluginMethod
    fun getAudioFile(call: PluginCall) = answer(call) {
        toJson(repository().getAudioFile(call.getString("audioFile")))
    }

    @PluginMethod
    fun deleteAudioFile(call: PluginCall) = answer(call) {
        JSObject().put("freedBytes", repository().deleteAudioFile(call.getString("audioFile")))
    }

    override fun handleOnDestroy() {
        started?.close()
        executor.shutdownNow()
        super.handleOnDestroy()
    }

    /** Runs off the main thread and answers the call exactly once. */
    private fun answer(call: PluginCall, block: () -> JSObject) {
        try {
            executor.execute {
                val result = try {
                    block()
                } catch (error: Throwable) {
                    reject(call, Errors.map(error))
                    return@execute
                }
                call.resolve(result)
            }
        } catch (error: RejectedExecutionException) {
            reject(call, OnlineException(ErrorCode.CANCELLED))
        }
    }

    private fun reject(call: PluginCall, error: OnlineException) {
        val data = JSObject()
        error.data.detail?.let { data.put("detail", it) }
        error.data.httpStatus?.let { data.put("httpStatus", it) }
        error.data.itag?.let { data.put("itag", it) }
        error.data.bytes?.let { data.put("bytes", it) }
        error.data.totalBytes?.let { data.put("totalBytes", it) }
        error.data.attempts?.let { data.put("attempts", it) }
        call.reject(error.code.message, error.code.name, data)
    }

    private fun toJson(file: AudioFile): JSObject = JSObject()
        .put("audioFile", file.audioFile)
        .put("uri", Uri.fromFile(File(audioDirectory, file.audioFile)).toString())
        .put("mimeType", file.mimeType)
        .put("sizeBytes", file.sizeBytes)

    private fun toJson(song: SongResult): JSObject {
        val thumbnails = JSArray()
        song.thumbnails.forEach {
            thumbnails.put(JSObject().put("url", it.url).put("width", it.width).put("height", it.height))
        }
        val artist = JSObject()
            .put("artistId", song.artistId as Any? ?: JSONObject.NULL)
            .put("name", song.artistName)
        return JSObject()
            .put("type", "SONG")
            .put("videoId", song.videoId)
            .put("name", song.name)
            .put("artist", artist)
            .put("album", JSONObject.NULL)
            .put("duration", song.duration ?: JSONObject.NULL)
            .put("thumbnails", thumbnails)
    }
}
