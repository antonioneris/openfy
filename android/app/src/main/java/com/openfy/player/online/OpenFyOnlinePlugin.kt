package com.openfy.player.online

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.activity.OnBackPressedCallback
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
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import org.json.JSONObject

/** Bridge for the contract in src/services/online/nativePlugin.ts. */
@CapacitorPlugin(
    name = "OpenFyOnline",
    permissions = [Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications")]
)
class OpenFyOnlinePlugin : Plugin() {

    private val main = Handler(Looper.getMainLooper())
    private var player: NativePlayer? = null
    private var bound = false
    private val pending = mutableListOf<(NativePlayer?) -> Unit>()
    private val onPlayer: (String, JSONObject) -> Unit = { event, data ->
        notifyListeners(event, JSObject(data.toString()))
    }

    private val connection = object : ServiceConnection {
        override fun onServiceConnected(name: ComponentName, service: IBinder) {
            if (destroyed || !bound) return
            player = (service as PlaybackService.LocalBinder).player
            player?.listeners?.add(onPlayer)
            completePending()
        }

        override fun onServiceDisconnected(name: ComponentName) {
            player?.listeners?.remove(onPlayer)
            player = null
            completePending()
        }

        override fun onBindingDied(name: ComponentName) = disconnect()
        override fun onNullBinding(name: ComponentName) = disconnect()
    }

    private fun completePending() {
        val calls = pending.toList()
        pending.clear()
        calls.forEach { it(player) }
    }

    private fun disconnect() {
        player?.listeners?.remove(onPlayer)
        player = null
        if (bound) context.unbindService(connection)
        bound = false
        completePending()
    }

    private val executor = Executors.newCachedThreadPool()

    /** Stops long reads once the screen that asked for them is gone. */
    @Volatile
    private var destroyed = false

    private val graph: OnlineGraph by lazy { OnlineGraph.get(context) }

    private val folders: FolderAccess by lazy {
        FolderAccess(context.contentResolver, File(context.cacheDir, "import"))
    }

    private val onJob: (Job) -> Unit = { notifyListeners("downloadChanged", JSObject(graph.toWire(it).toString())) }

    private val onLibrary: (Boolean) -> Unit = { liked -> if (liked) notifyListeners("libraryChanged", JSObject()) }

    private val onPlugins: () -> Unit = { notifyListeners("pluginsChanged", pluginList()) }

    private val back = object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
            if (hasListeners("backPressed")) {
                notifyListeners("backPressed", JSObject())
            } else {
                isEnabled = false
                try {
                    activity.onBackPressedDispatcher.onBackPressed()
                } finally {
                    isEnabled = true
                }
            }
        }
    }

    override fun load() {
        activity.onBackPressedDispatcher.addCallback(activity, back)
        executor.execute {
            graph.jobListeners.add(onJob)
            graph.library.listeners.add(onLibrary)
            graph.plugins.listeners.add(onPlugins)
            // Copies left by a closed app.
            folders.clearCache()
        }
    }

    /** The app is visible here, the one moment a foreground service may always be started. */
    override fun handleOnResume() {
        super.handleOnResume()
        executor.execute {
            if (graph.engine.hasWork()) DownloadService.start(context)
        }
    }

    override fun handleOnDestroy() {
        destroyed = true
        back.remove()
        if (Looper.myLooper() == main.looper) disconnect() else main.post { disconnect() }
        // Downloads go on in the service; only this screen stops listening.
        executor.execute {
            graph.jobListeners.remove(onJob)
            graph.library.listeners.remove(onLibrary)
            graph.plugins.listeners.remove(onPlugins)
        }
        executor.shutdown()
        super.handleOnDestroy()
    }

    private fun pluginList(): JSObject = JSObject().put("plugins", graph.plugins.list())

    @PluginMethod
    fun listPlugins(call: PluginCall) = answer(call) { pluginList() }

    @PluginMethod
    fun previewPlugin(call: PluginCall) = answer(call) {
        val data = call.data
        val preview = when {
            data.has("data") -> graph.plugins.previewData(data.opt("data") as? String ?: Validation.invalid("data"))
            data.has("url") -> graph.plugins.previewUrl(Validation.link(data.opt("url") as? String))
            else -> graph.plugins.previewUpdate(Validation.pluginId(data.opt("updateOf") as? String))
        }
        JSObject().put("preview", preview?.let { JSObject(it.toString()) } ?: JSONObject.NULL)
    }

    @PluginMethod
    fun installPlugin(call: PluginCall) = answer(call) {
        graph.plugins.install(call.data.opt("token") as? String ?: Validation.invalid("token"))
        pluginList()
    }

    @PluginMethod
    fun setPluginEnabled(call: PluginCall) = answer(call) {
        val id = Validation.pluginId(call.data.opt("id") as? String)
        graph.plugins.setEnabled(id, Validation.flag(call.data, "enabled"))
        pluginList()
    }

    @PluginMethod
    fun setPluginSettings(call: PluginCall) = answer(call) {
        val id = Validation.pluginId(call.data.opt("id") as? String)
        graph.plugins.setSettings(id, call.data.optJSONObject("values") ?: Validation.invalid("values"))
        pluginList()
    }

    @PluginMethod
    fun removePlugin(call: PluginCall) = answer(call) {
        graph.plugins.remove(Validation.pluginId(call.data.opt("id") as? String))
        pluginList()
    }

    @PluginMethod
    fun resolveLink(call: PluginCall) = answer(call) {
        JSObject(graph.catalog.link(call.getString("url")).toString())
    }

    @PluginMethod
    fun suggest(call: PluginCall) = answer(call) {
        val found = graph.catalog.suggest(call.getString("query"))
        JSObject()
            .put("suggestions", JSArray().also { list -> found.suggestions.forEach { list.put(it) } })
            .put("artists", array(found.artists) { toJson(it) })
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
            .put("year", page.year ?: JSONObject.NULL)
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
        if (graph.engine.hasWork()) DownloadService.start(context)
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
        val name = Validation.audioFile(call.data.opt("audioFile") as? String)
        if (call.data.has("playing")) Validation.flag(call.data, "playing")
        audioJson(graph.store.get(name))
    }

    private fun audioJson(file: AudioFile): JSObject = JSObject()
        .put("audioFile", file.audioFile)
        .put("uri", graph.audioUri(file.audioFile))
        .put("mimeType", file.mimeType)
        .put("sizeBytes", file.sizeBytes)

    @PluginMethod
    fun deleteAudioFile(call: PluginCall) = answer(call) {
        val name = Validation.audioFile(call.data.opt("audioFile") as? String)
        JSObject().put("freedBytes", graph.store.delete(name))
    }

    @PluginMethod
    fun pickFolder(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).addFlags(
            Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        )
        startActivityForResult(call, intent, "onFolderPicked")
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
            val (picked, backup) = graph.folder.select(tree, folders)
            val files = array(picked.files) { (fileId, file) ->
                JSObject()
                    .put("fileId", fileId)
                    .put("name", file.name)
                    .put("folder", file.folder)
                    .put("sizeBytes", file.sizeBytes)
                    .put("lastModified", file.lastModified)
            }
            JSObject(backup.toString()).put("folder", JSObject().put("name", picked.name).put("files", files))
        }
    }

    @PluginMethod
    fun getMusicFolder(call: PluginCall) = answer(call) {
        JSObject(graph.folder.status().toString())
    }

    @PluginMethod
    fun getDownloadLimit(call: PluginCall) = answer(call) {
        JSObject().put("limit", graph.engine.queue.parallel)
    }

    @PluginMethod
    fun setDownloadLimit(call: PluginCall) = answer(call) {
        val limit = Validation.integer(call.data, "limit", DownloadQueue.MAX_PARALLEL.toLong()).toInt()
        if (limit < 1) Validation.invalid("limit")
        graph.settings.edit().putInt("downloads", limit).apply()
        graph.engine.limit(limit)
        JSObject().put("limit", limit)
    }

    @PluginMethod
    fun moveDownloads(call: PluginCall) = answer(call) {
        val items = Validation.moveItems(call.data.optJSONArray("items"))
        for (item in items) {
            if (destroyed) break
            graph.store.move(item)
        }
        JSObject()
    }

    @PluginMethod
    fun readBackup(call: PluginCall) = answer(call) {
        JSObject(graph.folder.readBackup().toString())
    }

    @PluginMethod
    fun writeBackup(call: PluginCall) = answer(call) {
        val (data, revision) = Validation.backup(call.data)
        JSObject().put("revision", graph.folder.writeBackup(data, revision))
    }

    private fun withPlayer(call: PluginCall, action: (NativePlayer) -> JSONObject) {
        main.post {
            val run: (NativePlayer?) -> Unit = { current ->
                val result = try {
                    if (current == null) throw OnlineException(ErrorCode.CANCELLED)
                    JSObject(action(current).toString())
                } catch (error: Exception) {
                    reject(call, Errors.map(error))
                    null
                }
                if (result != null) call.resolve(result)
            }
            if (destroyed || player != null) {
                run(if (destroyed) null else player)
                return@post
            }
            pending.add(run)
            if (!bound) {
                val intent = Intent(context, PlaybackService::class.java).setAction(PlaybackService.LOCAL)
                bound = try {
                    context.bindService(intent, connection, Context.BIND_AUTO_CREATE)
                } catch (_: RuntimeException) {
                    false
                }
                if (!bound) completePending()
            }
        }
    }

    @PluginMethod
    fun setQueue(call: PluginCall) = withPlayer(call) { current ->
        val data = call.data
        val items = Validation.items(data)
        val index = Validation.index(data, items.size)
        val position = Validation.position(data)
        val play = Validation.flag(data, "play")
        current.queue.replace(items, index, position, play)
        current.state()
    }

    @PluginMethod
    fun setUpNext(call: PluginCall) = withPlayer(call) {
        it.queue.upNext = Validation.items(call.data)
        JSONObject()
    }

    @PluginMethod
    fun playerCommand(call: PluginCall) = withPlayer(call) {
        it.command(call.data)
        it.state()
    }

    @PluginMethod
    fun setPlayerOptions(call: PluginCall) = withPlayer(call) {
        it.options(Validation.options(call.data))
        JSONObject()
    }

    @PluginMethod
    fun getPlayerState(call: PluginCall) = withPlayer(call) { it.state(includeItems = true) }

    private fun checkCover(cover: ByteArray) {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(cover, 0, cover.size, bounds)
        if (bounds.outMimeType != "image/jpeg" || bounds.outWidth !in 1..320 ||
            bounds.outHeight !in 1..320 || BitmapFactory.decodeByteArray(cover, 0, cover.size) == null) {
            Validation.invalid("cover")
        }
    }

    @PluginMethod
    fun setTrackCover(call: PluginCall) = withPlayer(call) {
        val track = Validation.id(call.data, "trackId")
        val cover = Validation.base64(call.data, "cover", 150_000)
        if (cover.isNotEmpty()) checkCover(cover)
        it.queue.setCover(track, cover.takeIf { bytes -> bytes.isNotEmpty() })
        JSONObject()
    }

    @PluginMethod
    fun saveCarLibrary(call: PluginCall) = answer(call) {
        val missing = graph.library.save(call.data.optJSONObject("library") ?: Validation.invalid("library"))
        val lyrics = graph.library.missingLyrics()
        JSObject().put("missingCovers", JSArray().also { list -> missing.forEach { list.put(it) } })
            .put("missingLyrics", JSArray().also { list -> lyrics.forEach { list.put(it) } })
    }

    @PluginMethod
    fun saveCarLyrics(call: PluginCall) = answer(call) {
        graph.library.saveLyrics(Validation.carLyrics(call.data.optJSONArray("lyrics")))
        JSObject()
    }

    @PluginMethod
    fun saveCarCover(call: PluginCall) = answer(call) {
        val cover = Validation.base64(call.data, "cover", 150_000)
        checkCover(cover)
        graph.library.saveCover(Validation.id(call.data, "coverKey"), cover)
        JSObject()
    }

    @PluginMethod
    fun listLibraryChanges(call: PluginCall) = answer(call) {
        JSObject().put("changes", graph.library.changes())
    }

    @PluginMethod
    fun acknowledgeLibraryChanges(call: PluginCall) = answer(call) {
        graph.library.acknowledge(Validation.entryIds(call.data))
        JSObject()
    }

    @PluginMethod
    fun stopPlayback(call: PluginCall) = withPlayer(call) {
        it.stop()
        JSONObject()
    }

    @PluginMethod
    fun listListening(call: PluginCall) = answer(call, graph.listeningWorker) {
        JSObject().put("entries", graph.listening.list())
    }

    @PluginMethod
    fun acknowledgeListening(call: PluginCall) = answer(call, graph.listeningWorker) {
        graph.listening.acknowledge(Validation.entryIds(call.data))
        JSObject()
    }

    @PluginMethod
    fun beginAudioCopy(call: PluginCall) = answer(call, graph.copyWorker) {
        val data = call.data
        graph.copies.begin(Validation.id(data, "trackId"), data.opt("fileName") as? String
            ?: Validation.invalid("fileName"), Validation.integer(data, "sizeBytes", AudioCopies.MAX_SIZE))
        JSObject()
    }

    @PluginMethod
    fun appendAudioCopy(call: PluginCall) = answer(call, graph.copyWorker) {
        val data = call.data
        graph.copies.append(Validation.id(data, "trackId"), Validation.integer(data, "offset", AudioCopies.MAX_SIZE),
            Validation.base64(data, "data", AudioCopies.MAX_CHUNK))
        JSObject()
    }

    @PluginMethod
    fun finishAudioCopy(call: PluginCall) = answer(call, graph.copyWorker) {
        val data = call.data
        audioJson(graph.copies.finish(Validation.id(data, "trackId"),
            data.opt("sha256") as? String ?: Validation.invalid("sha256")))
    }

    @PluginMethod
    fun minimizeApp(call: PluginCall) {
        activity.runOnUiThread {
            activity.moveTaskToBack(true)
            call.resolve()
        }
    }

    @PluginMethod
    fun readPickedFile(call: PluginCall) = answer(call) {
        val (file, mimeType) = folders.read(Validation.fileId(call.data.opt("fileId") as? String))
        JSObject().put("uri", Uri.fromFile(file).toString()).put("mimeType", mimeType)
    }

    @PluginMethod
    fun releaseFolder(call: PluginCall) = answer(call) {
        folders.release()
        JSObject()
    }

    /** Runs off the main thread and answers the call exactly once. */
    private fun answer(call: PluginCall, worker: Executor = executor, block: () -> JSObject) {
        try {
            worker.execute {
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
        .put("album", if (song.albumName.isEmpty()) JSONObject.NULL
            else JSObject().put("albumId", "").put("name", song.albumName))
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
