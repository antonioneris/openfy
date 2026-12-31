package com.openfy.player.online

import android.content.Context
import android.net.Uri
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONObject

/** The objects shared by the plugin and the download service, one per process. */
class OnlineGraph private constructor(context: Context) {
    private val audioDirectory = File(context.noBackupFilesDir, "audio")

    val folder = MusicFolder(context)
    val store = AudioStore(audioDirectory, folder)
    val copyWorker = Executors.newSingleThreadExecutor()
    val copies = AudioCopies(store)
    val listeningWorker = Executors.newSingleThreadExecutor()
    val listening by lazy { ListeningFile(File(context.noBackupFilesDir, "listening.json")) }
    val covers = CoverStore(File(context.noBackupFilesDir, "covers"), UrlConnectionAudioHttp())
    private val pluginEngine = PluginEngine(
        SandboxScripts(context),
        // Copied from public/ by "cap sync".
        { context.assets.open("public/plugin-runtime.js").use { String(it.readBytes(), Charsets.UTF_8) } },
        UrlConnectionAudioHttp()
    )
    val plugins = PluginStore(File(context.noBackupFilesDir, "plugins"), pluginEngine, UrlConnectionAudioHttp())
    val source: OnlineSource = PluginSource(plugins, pluginEngine)
    val catalog = Catalog(source)

    /** Plugin and service register here; called with the queue locked, so only hand off. */
    val jobListeners = java.util.concurrent.CopyOnWriteArrayList<(Job) -> Unit>()

    val settings = context.getSharedPreferences("player", Context.MODE_PRIVATE)

    private val queue = DownloadQueue(
        File(context.noBackupFilesDir, "download-queue.json"),
        parallel = settings.getInt("downloads", DownloadQueue.DEFAULT_PARALLEL)
    ) { job ->
        jobListeners.forEach { it(job) }
    }

    /** Lists, searches and waits of the car. */
    val carWorker = Executors.newCachedThreadPool()
    val library = CarLibrary(context.noBackupFilesDir) { queue.list() }
    val thumbnails = Thumbnails(File(context.cacheDir, "car-thumbnails"), UrlConnectionAudioHttp())
    val saved = SavedQueue(File(context.noBackupFilesDir, SavedQueue.FILE))
    val online = CarOnline(catalog, queue, store, library, carWorker, { DownloadService.start(context) })

    /** True while a player lives, which can then run downloads the system refuses a service for. */
    @Volatile
    var playerAlive = false

    val engine = DownloadEngine(
        queue,
        source,
        store,
        AudioDownloader(
            http = UrlConnectionAudioHttp(),
            store = store,
            freeSpace = { audioDirectory.usableSpace }
        ),
        covers,
        LyricsClient(UrlConnectionAudioHttp()),
        worker = Executors.newFixedThreadPool(DownloadQueue.MAX_PARALLEL),
        closer = Executors.newSingleThreadExecutor()
    )

    fun audioUri(name: String): String {
        val file = store.resolve(name)
        return if (file.isFile || Validation.imported(name)) Uri.fromFile(file).toString()
        else folder.uri(name)?.toString() ?: Uri.fromFile(file).toString()
    }

    fun toWire(job: Job): JSONObject =
        JobJson.toWire(job, ::audioUri) { Uri.fromFile(covers.file(it)).toString() }

    init {
        jobListeners.add { job ->
            online.onJob()
            if (job.state == JobState.DONE) carWorker.execute { library.refresh() }
        }
        plugins.listeners.add {
            online.forget()
            // The car asks again for its lists.
            library.listeners.forEach { it(false) }
            if (engine.hasWork()) DownloadService.start(context) else engine.recheck()
        }
    }

    companion object {
        private var instance: OnlineGraph? = null

        /** Reads the queue from disk the first time: call it off the main thread when possible. */
        @Synchronized
        fun get(context: Context): OnlineGraph {
            return instance ?: OnlineGraph(context.applicationContext).also { instance = it }
        }
    }
}
