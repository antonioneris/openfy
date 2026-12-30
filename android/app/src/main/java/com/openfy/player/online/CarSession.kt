package com.openfy.player.online

import android.content.ContentResolver
import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.MediaStore
import androidx.annotation.DrawableRes
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.CommandButton
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaLibraryService.LibraryParams
import androidx.media3.session.MediaLibraryService.MediaLibrarySession
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSession.MediaItemsWithStartPosition
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionError
import androidx.media3.session.SessionResult
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import com.openfy.player.R
import java.util.concurrent.Executor

/** Answers Android Auto, Bluetooth and voice. Everything that reads or waits runs on [worker]. */
@OptIn(UnstableApi::class)
class CarSession(
    private val context: Context,
    private val library: CarLibrary,
    private val online: CarOnline,
    private val thumbnails: Thumbnails,
    private val saved: SavedQueue,
    private val playback: NativePlayer,
    private val worker: Executor
) : MediaLibrarySession.Callback {
    private enum class Command(val label: String, val icon: Int, @DrawableRes val image: Int, val drawable: String) {
        DOWNLOAD("Baixar", CommandButton.ICON_UNDEFINED, R.drawable.car_download, "car_download"),
        DOWNLOADING("Baixando", CommandButton.ICON_SYNC, R.drawable.car_downloading, "car_downloading"),
        DOWNLOADED("Baixada", CommandButton.ICON_CHECK_CIRCLE_FILLED, R.drawable.car_downloaded, "car_downloaded"),
        LIKE("Curtir", CommandButton.ICON_HEART_UNFILLED, R.drawable.car_heart_outline, "car_heart_outline"),
        UNLIKE("Descurtir", CommandButton.ICON_HEART_FILLED, R.drawable.car_heart, "car_heart"),
        LYRICS_ON("Mostrar letra", CommandButton.ICON_SUBTITLES_OFF, R.drawable.car_lyrics_off, "car_lyrics_off"),
        LYRICS_OFF("Ocultar letra", CommandButton.ICON_SUBTITLES, R.drawable.car_lyrics, "car_lyrics"),
        SHUFFLE_ON("Ligar aleatório", CommandButton.ICON_SHUFFLE_OFF, R.drawable.car_shuffle_off, "car_shuffle_off"),
        SHUFFLE_OFF("Desligar aleatório", CommandButton.ICON_SHUFFLE_ON, R.drawable.car_shuffle, "car_shuffle"),
        REPEAT_ALL("Repetir tudo", CommandButton.ICON_REPEAT_OFF, R.drawable.car_repeat_off, "car_repeat_off"),
        REPEAT_ONE("Repetir uma", CommandButton.ICON_REPEAT_ALL, R.drawable.car_repeat, "car_repeat"),
        REPEAT_NONE("Não repetir", CommandButton.ICON_REPEAT_ONE, R.drawable.car_repeat_one, "car_repeat_one"),
        LOOP_A("Marcar A", CommandButton.ICON_UNDEFINED, R.drawable.car_loop_a, "car_loop_a"),
        LOOP_B("Marcar B", CommandButton.ICON_UNDEFINED, R.drawable.car_loop_b, "car_loop_b"),
        LOOP_OFF("Desligar A-B", CommandButton.ICON_UNDEFINED, R.drawable.car_loop_off, "car_loop_off"),
        PITCH_DOWN("Baixar meio tom", CommandButton.ICON_UNDEFINED, R.drawable.car_pitch_down, "car_pitch_down"),
        PITCH_UP("Subir meio tom", CommandButton.ICON_UNDEFINED, R.drawable.car_pitch_up, "car_pitch_up");

        val session = SessionCommand("com.openfy.player.$name", Bundle.EMPTY)
    }

    private val main = Handler(Looper.getMainLooper())
    private val onMain = Executor { main.post(it) }
    private var session: MediaLibrarySession? = null

    /** Places the car opened, the ones worth telling about changes. */
    private val opened = LinkedHashSet<String>()
    private var shown = emptyList<Command>()

    private val onLibrary: (Boolean) -> Unit = { main.post { refresh() } }

    /** Buttons under the songs of a list. */
    val itemButtons: List<CommandButton> =
        listOf(Command.DOWNLOAD, Command.DOWNLOADING, Command.DOWNLOADED, Command.LIKE, Command.UNLIKE).map(::button)

    fun attach(session: MediaLibrarySession) {
        this.session = session
        library.listeners.add(onLibrary)
        showButtons()
        worker.execute { library.current() }
    }

    fun release() {
        library.listeners.remove(onLibrary)
        session = null
    }

    /** The lists changed: the car asks again for the ones it has open. */
    fun refresh() {
        val session = session ?: return
        opened.forEach { session.notifyChildrenChanged(it, Int.MAX_VALUE, null) }
        playback.verses.update()
        showButtons()
    }

    /** The buttons of the player follow the song and its options. */
    fun showButtons() {
        playback.queue.updateArtwork()
        val track = playback.queue.current?.trackId?.let { library.latest.byId[it] }
        val guitar = playback.guitar
        // First, because the car hides the last ones when there is no room.
        val practice = if (!guitar.on || playback.queue.current == null) emptyList() else listOf(
            when {
                guitar.repeats -> Command.LOOP_OFF
                guitar.loop != null -> Command.LOOP_B
                else -> Command.LOOP_A
            },
            Command.PITCH_DOWN, Command.PITCH_UP
        )
        val next = practice + listOfNotNull(
            track?.let { if (it.favorite) Command.UNLIKE else Command.LIKE },
            if (!playback.verses.available) null
                else if (playback.verses.on) Command.LYRICS_OFF else Command.LYRICS_ON,
            if (playback.queue.shuffle) Command.SHUFFLE_OFF else Command.SHUFFLE_ON,
            when (playback.controls.repeatMode) {
                Player.REPEAT_MODE_ALL -> Command.REPEAT_ONE
                Player.REPEAT_MODE_ONE -> Command.REPEAT_NONE
                else -> Command.REPEAT_ALL
            }
        )
        if (next == shown) return
        shown = next
        session?.setMediaButtonPreferences(next.map(::button))
    }

    fun problem(code: ErrorCode?) {
        if (code == null) {
            session?.setPlaybackException(null)
            return
        }
        val kind = if (code == ErrorCode.OFFLINE || code == ErrorCode.INTERRUPTED) PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED
            else PlaybackException.ERROR_CODE_IO_UNSPECIFIED
        session?.setPlaybackException(PlaybackException(code.message, null, kind))
    }

    private fun button(command: Command): CommandButton = CommandButton.Builder(command.icon)
        .setDisplayName(command.label).setSessionCommand(command.session)
        .setCustomIconResId(command.image).setIconUri(drawable(command.drawable))
        .setSlots(CommandButton.SLOT_OVERFLOW).build()

    private fun drawable(name: String): Uri = Uri.Builder().scheme(ContentResolver.SCHEME_ANDROID_RESOURCE)
        .authority(context.packageName).appendPath("drawable").appendPath(name).build()

    private fun cover(kind: String, key: String): Uri = Uri.Builder().scheme(ContentResolver.SCHEME_CONTENT)
        .authority("${context.packageName}.covers").appendPath(kind).appendPath(key).build()

    private fun picture(coverKey: String, coverUrl: String): Uri? = when {
        coverKey.isNotEmpty() -> cover("library", coverKey)
        coverUrl.isNotEmpty() -> thumbnails.offer(coverUrl)?.let { cover("online", it) }
        else -> null
    }

    fun artwork(item: QueueItem): Uri? {
        val track = library.latest.byId[item.trackId]
        return picture(track?.coverKey.orEmpty(),
            track?.coverUrl?.ifEmpty { null } ?: item.videoId?.let(online::coverUrl).orEmpty())
    }

    private fun item(node: CarNode): MediaItem {
        val extras = Bundle()
        if (node.browsable) {
            val style = if (node.style == CarStyle.GRID) MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_GRID_ITEM
                else MediaConstants.EXTRAS_VALUE_CONTENT_STYLE_LIST_ITEM
            extras.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_PLAYABLE, style)
            extras.putInt(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_BROWSABLE, style)
        }
        node.group?.let { extras.putString(MediaConstants.EXTRAS_KEY_CONTENT_STYLE_GROUP_TITLE, it) }
        val metadata = MediaMetadata.Builder().setTitle(node.title)
            .setIsPlayable(node.playable).setIsBrowsable(node.browsable).setExtras(extras)
        if (node.subtitle.isNotEmpty()) metadata.setSubtitle(node.subtitle).setArtist(node.subtitle)
        (node.icon?.let(::drawable) ?: picture(node.coverKey, node.coverUrl))?.let(metadata::setArtworkUri)
        node.action?.let { metadata.setSupportedCommands(listOf(Command.valueOf(it.name).session.customAction)) }
        return MediaItem.Builder().setMediaId(node.id).setMediaMetadata(metadata.build()).build()
    }

    private fun <T> work(block: () -> T): ListenableFuture<T> {
        val future = SettableFuture.create<T>()
        worker.execute {
            try {
                future.set(block())
            } catch (error: Throwable) {
                future.setException(error)
            }
        }
        return future
    }

    private fun <T : Any> answer(block: () -> LibraryResult<T>): ListenableFuture<LibraryResult<T>> = work {
        try {
            block()
        } catch (error: Exception) {
            val mapped = Errors.map(error)
            LibraryResult.ofError(SessionError(
                if (mapped.code == ErrorCode.INVALID_INPUT) SessionError.ERROR_BAD_VALUE else SessionError.ERROR_IO,
                mapped.code.message
            ))
        }
    }

    private fun page(nodes: List<CarNode>, page: Int, size: Int, params: LibraryParams?): LibraryResult<ImmutableList<MediaItem>> {
        val from = (page.toLong() * size).coerceIn(0, nodes.size.toLong()).toInt()
        val to = (from.toLong() + size).coerceAtMost(nodes.size.toLong()).toInt()
        return LibraryResult.ofItemList(nodes.subList(from, to).map(::item), params)
    }

    private fun accepts(controller: MediaSession.ControllerInfo) =
        controller.uid == Process.myUid() || controller.uid == Process.SYSTEM_UID || controller.isTrusted ||
            CarAccess.isKnown(context, controller.packageName, controller.uid)

    override fun onConnectAsync(
        session: MediaSession,
        controller: MediaSession.ControllerInfo
    ): ListenableFuture<MediaSession.ConnectionResult> {
        if (!accepts(controller)) return Futures.immediateFuture(MediaSession.ConnectionResult.reject())
        val player = Player.Commands.Builder().addAllCommands()
            .remove(Player.COMMAND_CHANGE_MEDIA_ITEMS)
            .remove(Player.COMMAND_SET_SPEED_AND_PITCH)
            .build()
        val commands = MediaSession.ConnectionResult.DEFAULT_SESSION_AND_LIBRARY_COMMANDS.buildUpon()
        Command.entries.forEach { commands.add(it.session) }
        return Futures.immediateFuture(
            MediaSession.ConnectionResult.AcceptedResultBuilder(session, controller)
                .setAvailablePlayerCommands(player).setAvailableSessionCommands(commands.build()).build()
        )
    }

    override fun onGetLibraryRoot(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        params: LibraryParams?
    ): ListenableFuture<LibraryResult<MediaItem>> =
        Futures.immediateFuture(LibraryResult.ofItem(item(CarNode(CarTree.ROOT, "OpenFy", browsable = true)), params))

    override fun onGetChildren(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        parentId: String,
        page: Int,
        pageSize: Int,
        params: LibraryParams?
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
        // The tabs never change.
        if (parentId != CarTree.ROOT) {
            opened.remove(parentId)
            opened.add(parentId)
            if (opened.size > 30) opened.remove(opened.first())
        }
        return answer {
            val nodes = if (CarOnline.owns(parentId)) online.children(parentId)
                else library.current().tree.children(parentId)
            if (nodes == null) LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
            else page(nodes, page, pageSize, params)
        }
    }

    private fun find(id: String): CarNode? =
        if (CarOnline.owns(id)) online.find(id) else library.current().tree.find(id)

    override fun onGetItem(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        mediaId: String
    ): ListenableFuture<LibraryResult<MediaItem>> = answer {
        find(mediaId)?.let { LibraryResult.ofItem(item(it), null) } ?: LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
    }

    private fun results(query: String) = library.current().tree.search(query) + online.nodes(query)

    override fun onSearch(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        query: String,
        params: LibraryParams?
    ): ListenableFuture<LibraryResult<Void>> {
        // The car takes one answer, so it waits a little for the internet.
        worker.execute {
            val count = try {
                results(query).size
            } catch (error: Exception) {
                0
            }
            main.post { this.session?.notifySearchResultChanged(browser, query, count, params) }
        }
        return Futures.immediateFuture(LibraryResult.ofVoid(params))
    }

    override fun onGetSearchResult(
        session: MediaLibrarySession,
        browser: MediaSession.ControllerInfo,
        query: String,
        page: Int,
        pageSize: Int,
        params: LibraryParams?
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
        answer { page(results(query), page, pageSize, params) }

    /** Only our ids and spoken words are used: an address sent from outside is ignored. */
    override fun onSetMediaItems(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        mediaItems: List<MediaItem>,
        startIndex: Int,
        startPositionMs: Long
    ): ListenableFuture<MediaItemsWithStartPosition> {
        val asked = mediaItems.singleOrNull()
            ?: return Futures.immediateFailedFuture(OnlineException(ErrorCode.INVALID_INPUT))
        val words = asked.requestMetadata.searchQuery
        if (words != null && words.isBlank() && playback.queue.current != null) {
            return Futures.immediateFuture(now())
        }
        val future = work {
            val found = when {
                words == null -> if (CarOnline.owns(asked.mediaId)) online.queue(asked.mediaId)
                    else library.current().tree.queue(asked.mediaId)
                else -> voice(words, asked.requestMetadata.extras ?: Bundle.EMPTY)
            }
            found ?: throw OnlineException(ErrorCode.NOT_FOUND)
        }
        val result = SettableFuture.create<MediaItemsWithStartPosition>()
        future.addListener({
            try {
                val found = Futures.getDone(future)
                result.set(MediaItemsWithStartPosition(found.items.map(playback.queue::media), found.index, 0))
            } catch (error: Exception) {
                val empty = library.latest.tracks.isEmpty() && words == null && !CarOnline.owns(asked.mediaId)
                val message = when {
                    empty -> "Sua biblioteca está vazia. Use a busca para baixar músicas."
                    words != null -> "Não encontrei \"$words\"."
                    else -> Errors.map(error.cause ?: error).code.message
                }
                this.session?.sendError(SessionError(SessionError.ERROR_BAD_VALUE, message))
                result.setException(error)
            }
        }, onMain)
        return result
    }

    override fun onAddMediaItems(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        mediaItems: List<MediaItem>
    ): ListenableFuture<List<MediaItem>> =
        Futures.immediateFailedFuture(UnsupportedOperationException())

    private fun now() = MediaItemsWithStartPosition(playback.queue.items.map(playback.queue::media),
        playback.controls.currentMediaItemIndex, playback.controls.currentPosition)

    private fun voice(words: String, extras: Bundle): CarQueue? {
        val focus = extras.getString(MediaStore.EXTRA_MEDIA_FOCUS).orEmpty()
        val artist = extras.getString(MediaStore.EXTRA_MEDIA_ARTIST)
        val album = extras.getString(MediaStore.EXTRA_MEDIA_ALBUM).takeIf { focus == MediaStore.Audio.Albums.ENTRY_CONTENT_TYPE }
        val title = extras.getString(MediaStore.EXTRA_MEDIA_TITLE).takeIf { focus == "vnd.android.cursor.item/audio" }
        return library.current().tree.voice(words, artist, album, title)
            ?: if (words.isBlank()) null else online.voice(words)
    }

    /** Play pressed in the car, on a headset or in the system's player with the app closed. */
    override fun onPlaybackResumption(
        mediaSession: MediaSession,
        controller: MediaSession.ControllerInfo,
        isForPlayback: Boolean
    ): ListenableFuture<MediaItemsWithStartPosition> {
        if (playback.queue.current != null) return Futures.immediateFuture(now())
        val future = work {
            val last = saved.load()
            last?.items?.forEach(online::remember)
            last?.let { CarQueue(it.items, it.index) to it.position }
                ?: library.current().tree.queue(CarTree.SHUFFLE)?.let { it to 0L }
                ?: throw UnsupportedOperationException()
        }
        return Futures.transform(future, { (queue, position) ->
            MediaItemsWithStartPosition(queue.items.map(playback.queue::media), queue.index, position)
        }, onMain)
    }

    override fun onCustomCommand(
        session: MediaSession,
        controller: MediaSession.ControllerInfo,
        customCommand: SessionCommand,
        args: Bundle
    ): ListenableFuture<SessionResult> {
        val command = Command.entries.find { it.session.customAction == customCommand.customAction }
            ?: return Futures.immediateFuture(SessionResult(SessionError.ERROR_NOT_SUPPORTED))
        val id = args.getString(MediaConstants.EXTRA_KEY_MEDIA_ID)
        when (command) {
            Command.LYRICS_ON, Command.LYRICS_OFF -> playback.verses.show(command == Command.LYRICS_ON)
            Command.LOOP_A, Command.LOOP_B, Command.LOOP_OFF -> playback.mark()
            Command.PITCH_DOWN -> playback.tune(-1)
            Command.PITCH_UP -> playback.tune(1)
            Command.SHUFFLE_ON, Command.SHUFFLE_OFF -> playback.shuffle(command == Command.SHUFFLE_ON)
            Command.REPEAT_ALL -> playback.controls.repeatMode = Player.REPEAT_MODE_ALL
            Command.REPEAT_ONE -> playback.controls.repeatMode = Player.REPEAT_MODE_ONE
            Command.REPEAT_NONE -> playback.controls.repeatMode = Player.REPEAT_MODE_OFF
            Command.LIKE, Command.UNLIKE -> {
                val current = playback.queue.current?.trackId
                return change(id) {
                    val track = if (id == null) current?.let { library.current().byId[it] } else library.current().tree.trackOf(id)
                    if (track == null) throw OnlineException(ErrorCode.NOT_FOUND)
                    library.like(track.trackId, command == Command.LIKE, System.currentTimeMillis())
                    null
                }
            }
            Command.DOWNLOAD -> return change(id) {
                if (id == null || !online.download(id)) throw OnlineException(ErrorCode.NOT_FOUND)
                "Baixando"
            }
            Command.DOWNLOADING -> return change(id) { "Já está baixando" }
            Command.DOWNLOADED -> return change(id) { "Já está no aparelho" }
        }
        return Futures.immediateFuture(SessionResult(SessionResult.RESULT_SUCCESS))
    }

    /** Runs the action and tells the car to draw the item again, with a message if there is one. */
    private fun change(id: String?, block: () -> String?): ListenableFuture<SessionResult> = work {
        val extras = Bundle()
        id?.let { extras.putString(REFRESH_ITEM, it) }
        try {
            block()?.let { extras.putString(MESSAGE, it) }
            SessionResult(SessionResult.RESULT_SUCCESS, extras)
        } catch (error: Exception) {
            extras.putString(MESSAGE, Errors.map(error).code.message)
            SessionResult(SessionError.ERROR_IO, extras)
        }
    }

    private companion object {
        /** Of androidx.media.utils.MediaConstants, which Media3 does not repeat. */
        const val REFRESH_ITEM = "androidx.media.utils.extras.KEY_CUSTOM_BROWSER_ACTION_RESULT_REFRESH_ITEM"
        const val MESSAGE = "androidx.media.utils.extras.KEY_CUSTOM_BROWSER_ACTION_RESULT_MESSAGE"
    }
}
