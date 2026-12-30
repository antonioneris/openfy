package com.openfy.player.online

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import org.json.JSONObject

/** Bridge for the contract in src/services/online/nativePlugin.ts. */
@CapacitorPlugin(
    name = "OpenFyOnline",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")]
)
class OpenFyOnlinePlugin : Plugin() {

    private val executor = Executors.newCachedThreadPool()

    /** Stops long reads once the screen that asked for them is gone. */
    @Volatile
    private var destroyed = false

    private val graph: OnlineGraph by lazy { OnlineGraph.get(context) }

    private val folders: FolderAccess by lazy {
        FolderAccess(context.contentResolver, File(context.cacheDir, "import"))
    }

    private val onJob: (Job) -> Unit = { notifyListeners("downloadChanged", JSObject(graph.toWire(it).toString())) }

    override fun load() {
        // Runs after Capacitor's own plugins, which install the cookie jar.
        NoYouTubeCookies.install()
        executor.execute {
            graph.jobListeners.add(onJob)
            // Copies left by a closed app.
            folders.clearCache()
        }
    }

    /** The app is visible here, the one moment a foreground service may always be started. */
    override fun handleOnResume() {
        super.handleOnResume()
        executor.execute {
            if (graph.engine.queue.hasQueued()) DownloadService.start(context)
        }
    }

    override fun handleOnDestroy() {
        destroyed = true
        // Downloads go on in the service; only this screen stops listening.
        executor.execute { graph.jobListeners.remove(onJob) }
        executor.shutdown()
        super.handleOnDestroy()
    }

    @PluginMethod
    fun search(call: PluginCall) = answer(call) {
        val results = graph.catalog.search(call.getString("query"))
        JSObject()
            .put("songs", array(results.songs) { toJson(it) })
            .put("artists", array(results.artists) { toJson(it) })
            .put("albums", array(results.albums) { toJson(it, "ALBUM") })
            .put("playlists", array(results.playlists) { toJson(it, "PLAYLIST") })
            .put("failed", JSArray().also { list -> results.failed.forEach { list.put(it) } })
    }

    @PluginMethod
    fun getArtist(call: PluginCall) = answer(call) {
        val page = graph.catalog.artist(call.getString("artistId"))
        JSObject()
            .put("artistId", page.artistId)
            .put("name", page.name)
            .put("thumbnails", thumbnails(page.thumbnails))
            .put("songs", array(page.songs) { toJson(it) })
            .put("albums", array(page.albums) { toJson(it, "ALBUM") })
    }

    @PluginMethod
    fun getCollection(call: PluginCall) = answer(call) {
        val page = graph.catalog.collection(call.getString("playlistId")) { destroyed }
        JSObject()
            .put("type", page.type)
            .put("playlistId", page.playlistId)
            .put("name", page.name)
            .put("artist", artistRef(page.artistId, page.artistName))
            .put("thumbnails", thumbnails(page.thumbnails))
            .put("tracks", array(page.tracks) { toJson(it) })
            .put("skipped", page.skipped)
            .put("truncated", page.truncated)
    }

    @PluginMethod
    fun enqueueDownloads(call: PluginCall) {
        try {
            val requests = Validation.downloadRequests(call.data.optJSONArray("requests"))
            val collection = if (call.data.isNull("collection")) {
                null
            } else {
                Validation.collection(call.data.optJSONObject("collection"))
            }
            graph.engine.queue.enqueue(requests, collection)
            if (requests.isNotEmpty() && shouldAskForNotifications()) {
                requestPermissionForAlias("notifications", call, "onNotificationPermission")
            } else {
                startDownloads(call)
            }
        } catch (error: Throwable) {
            reject(call, Errors.map(error))
        }
    }

    /** Granted or not, the downloads go on. */
    @PermissionCallback
    fun onNotificationPermission(call: PluginCall) = startDownloads(call)

    private fun shouldAskForNotifications(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return false
        if (getPermissionState("notifications") == PermissionState.GRANTED) return false
        val preferences = context.getSharedPreferences("openfy-online", Context.MODE_PRIVATE)
        if (preferences.getBoolean("askedNotifications", false)) return false
        preferences.edit().putBoolean("askedNotifications", true).apply()
        return true
    }

    private fun startDownloads(call: PluginCall) {
        if (graph.engine.queue.hasQueued()) DownloadService.start(context)
        call.resolve()
    }

    @PluginMethod
    fun listDownloads(call: PluginCall) = answer(call) {
        val (jobs, collections) = graph.engine.queue.snapshot()
        JSObject()
            .put("jobs", array(jobs) { JSObject(graph.toWire(it).toString()) })
            .put("collections", array(collections) { JSObject(JobJson.toJson(it).toString()) })
    }

    @PluginMethod
    fun cancelDownloads(call: PluginCall) = answer(call) {
        graph.engine.cancel(Validation.videoIds(call.data.optJSONArray("videoIds")))
        JSObject()
    }

    @PluginMethod
    fun acknowledgeDownloads(call: PluginCall) = answer(call) {
        graph.engine.acknowledge(Validation.videoIds(call.data.optJSONArray("videoIds")))
        JSObject()
    }

    @PluginMethod
    fun acknowledgeCollections(call: PluginCall) = answer(call) {
        graph.engine.queue.acknowledgeCollections(Validation.collectionIds(call.data.optJSONArray("collectionIds")))
        JSObject()
    }

    @PluginMethod
    fun getAudioFile(call: PluginCall) = answer(call) {
        val file = graph.store.get(Validation.audioFile(call.getString("audioFile")))
        JSObject()
            .put("audioFile", file.audioFile)
            .put("uri", graph.audioUri(file.audioFile))
            .put("mimeType", file.mimeType)
            .put("sizeBytes", file.sizeBytes)
    }

    @PluginMethod
    fun deleteAudioFile(call: PluginCall) = answer(call) {
        val name = Validation.audioFile(call.getString("audioFile"))
        JSObject().put("freedBytes", graph.store.delete(name))
    }

    @PluginMethod
    fun pickFolder(call: PluginCall) {
        startActivityForResult(call, Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), "onFolderPicked")
    }

    @ActivityCallback
    fun onFolderPicked(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val tree: Uri? = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || tree == null) {
            call.resolve(JSObject().put("folder", JSONObject.NULL))
            return
        }
        answer(call) {
            val picked = folders.open(tree)
            val files = array(picked.files) { (fileId, file) ->
                JSObject()
                    .put("fileId", fileId)
                    .put("name", file.name)
                    .put("folder", file.folder)
                    .put("sizeBytes", file.sizeBytes)
                    .put("lastModified", file.lastModified)
            }
            JSObject().put("folder", JSObject().put("name", picked.name).put("files", files))
        }
    }

    @PluginMethod
    fun readPickedFile(call: PluginCall) = answer(call) {
        val (file, mimeType) = folders.read(Validation.fileId(call.getString("fileId")))
        JSObject().put("uri", Uri.fromFile(file).toString()).put("mimeType", mimeType)
    }

    @PluginMethod
    fun releaseFolder(call: PluginCall) = answer(call) {
        folders.release()
        JSObject()
    }

    /** Runs off the main thread and answers the call exactly once. */
    private fun answer(call: PluginCall, block: () -> JSObject) {
        try {
            executor.execute {
                val result = try {
                    NoYouTubeCookies.install()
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

    private fun <T> array(items: List<T>, convert: (T) -> JSObject): JSArray {
        val array = JSArray()
        items.forEach { array.put(convert(it)) }
        return array
    }

    private fun thumbnails(items: List<Thumbnail>): JSArray =
        array(items) { JSObject().put("url", it.url).put("width", it.width).put("height", it.height) }

    private fun artistRef(artistId: String?, name: String): JSObject = JSObject()
        .put("artistId", artistId as Any? ?: JSONObject.NULL)
        .put("name", name)

    private fun toJson(song: SongResult): JSObject = JSObject()
        .put("type", "SONG")
        .put("videoId", song.videoId)
        .put("name", song.name)
        .put("artist", artistRef(song.artistId, song.artistName))
        .put("album", JSONObject.NULL)
        .put("duration", song.duration ?: JSONObject.NULL)
        .put("thumbnails", thumbnails(song.thumbnails))

    private fun toJson(artist: ArtistResult): JSObject = JSObject()
        .put("type", "ARTIST")
        .put("artistId", artist.artistId)
        .put("name", artist.name)
        .put("thumbnails", thumbnails(artist.thumbnails))

    private fun toJson(collection: CollectionResult, type: String): JSObject {
        val json = JSObject()
            .put("type", type)
            .put("playlistId", collection.playlistId)
            .put("name", collection.name)
            .put("artist", artistRef(collection.artistId, collection.artistName))
            .put("thumbnails", thumbnails(collection.thumbnails))
        if (type == "ALBUM") json.put("albumId", collection.playlistId)
        return json
    }
}
