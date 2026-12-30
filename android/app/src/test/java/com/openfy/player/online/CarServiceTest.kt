package com.openfy.player.online

import android.content.ComponentName
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageInfo
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.MediaBrowser
import androidx.media3.session.MediaConstants
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.SessionCommand
import androidx.media3.session.SessionResult
import androidx.media3.session.SessionToken
import com.google.common.util.concurrent.ListenableFuture
import java.io.FileNotFoundException
import java.nio.ByteBuffer
import java.nio.ByteOrder
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config

/** The real service, asked through a media browser as the car does. */
@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class CarServiceTest {
    private val app = RuntimeEnvironment.getApplication()
    private lateinit var service: ServiceController<PlaybackService>
    private lateinit var browser: MediaBrowser
    private lateinit var graph: OnlineGraph

    private fun <T> wait(future: ListenableFuture<T>): T {
        until { future.isDone }
        return future.get()
    }

    private fun until(condition: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (!condition()) {
            assertTrue("timed out", System.currentTimeMillis() < end)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    @Before
    fun connect() {
        graph = OnlineGraph.get(app)
        val tracks = JSONArray()
        for (i in 1..3) tracks.put(
            JSONObject().put("trackId", "t$i").put("audioFile", "video00000$i.m4a").put("title", "Canção $i")
                .put("artist", "Ana").put("album", "Disco").put("duration", 100).put("trackNumber", i)
                .put("favorite", false).put("playCount", 0).put("lastPlayed", 0).put("coverKey", "")
        )
        graph.library.save(JSONObject().put("tracks", tracks).put("playlists", JSONArray()).put("autoplay", true))
        service = Robolectric.buildService(PlaybackService::class.java).create()
        val name = ComponentName(app, PlaybackService::class.java)
        val binder = service.get().onBind(Intent(MediaLibraryService.SERVICE_INTERFACE))
        shadowOf(app).setComponentNameAndServiceForBindService(name, binder)
        browser = wait(MediaBrowser.Builder(app, SessionToken(app, name)).buildAsync())
    }

    @After
    fun close() {
        browser.release()
        service.destroy()
        // The graph lives as long as the process, so it is shared by these tests.
        graph.listeningWorker.submit { graph.saved.clear() }.get()
        val changes = graph.library.changes()
        graph.library.acknowledge(List(changes.length()) { changes.getJSONObject(it).getString("entryId") })
    }

    private fun children(id: String): List<MediaItem> =
        wait(browser.getChildren(id, 0, Int.MAX_VALUE, null)).value!!

    @Test
    fun aSongChosenInAnAlbumPlaysTheAlbum() {
        val root = wait(browser.getLibraryRoot(null)).value!!
        assertEquals(listOf("Início", "Playlists", "Álbuns", "Artistas"),
            children(root.mediaId).map { it.mediaMetadata.title.toString() })
        val album = children(CarTree.ALBUMS).single()
        assertTrue(album.mediaMetadata.isBrowsable!!)
        val songs = children(album.mediaId)
        assertEquals(3, songs.size)
        assertEquals("Ana", songs[0].mediaMetadata.subtitle.toString())
        browser.setMediaItem(songs[1])
        until { browser.mediaItemCount == 3 }
        assertEquals(1, browser.currentMediaItemIndex)
        assertEquals("Canção 2", browser.mediaMetadata.title.toString())
        val binder = service.get().onBind(Intent(PlaybackService.LOCAL)) as PlaybackService.LocalBinder
        assertEquals(listOf("t1", "t2", "t3"), binder.player.queue.items.map { it.trackId })
        // And it is there after the app is closed.
        until { graph.saved.load()?.items?.size == 3 }
    }

    @Test
    fun anAddressFromOutsideIsNeverPlayed() {
        browser.setMediaItem(MediaItem.fromUri("file:///data/data/com.openfy.player/files/x.mp3"))
        val until = System.currentTimeMillis() + 500
        until { System.currentTimeMillis() > until }
        val binder = service.get().onBind(Intent(PlaybackService.LOCAL)) as PlaybackService.LocalBinder
        assertTrue(binder.player.queue.items.isEmpty())
        assertFalse(browser.isCommandAvailable(Player.COMMAND_CHANGE_MEDIA_ITEMS))
    }

    @Test
    fun theVolumeOfThePageIsKeptForACarWithoutIt() {
        val binder = service.get().onBind(Intent(PlaybackService.LOCAL)) as PlaybackService.LocalBinder
        binder.player.options(PlayerOptions(volume = 0.5f, equalizer = List(8) { 3.0 }))
        browser.release()
        service.destroy()
        service = Robolectric.buildService(PlaybackService::class.java).create()
        val again = service.get().onBind(Intent(PlaybackService.LOCAL)) as PlaybackService.LocalBinder
        assertEquals(0.5f, again.player.controls.volume)
        graph.settings.edit().clear().commit()
    }

    @Test
    fun voicePlaysTheSongAsked() {
        browser.setMediaItem(MediaItem.Builder().setRequestMetadata(
            MediaItem.RequestMetadata.Builder().setSearchQuery("cancao 3").build()).build())
        // The browser shows what it asked for, without a title, until the answer comes.
        until { browser.mediaMetadata.title != null }
        assertEquals("Canção 3", browser.mediaMetadata.title.toString())
    }

    @Test
    fun aLikeReachesTheLibraryAndTheItem() {
        val song = children(children(CarTree.ALBUMS).single().mediaId)[0]
        assertEquals(listOf("com.openfy.player.LIKE"), song.mediaMetadata.supportedCommands)
        val result = wait(browser.sendCustomCommand(SessionCommand("com.openfy.player.LIKE", Bundle.EMPTY),
            Bundle().apply { putString(MediaConstants.EXTRA_KEY_MEDIA_ID, song.mediaId) }))
        assertEquals(SessionResult.RESULT_SUCCESS, result.resultCode)
        assertEquals(song.mediaId,
            result.extras.getString("androidx.media.utils.extras.KEY_CUSTOM_BROWSER_ACTION_RESULT_REFRESH_ITEM"))
        assertTrue(graph.library.current().byId.getValue("t1").favorite)
        assertEquals(listOf("com.openfy.player.UNLIKE"),
            wait(browser.getItem(song.mediaId)).value!!.mediaMetadata.supportedCommands)
    }

    /** A WAV, which can be sought: the player goes by what is inside the file. */
    private fun silence(seconds: Int): ByteArray {
        val rate = 8000
        val size = rate * seconds
        return ByteBuffer.allocate(44 + size).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + size).put("WAVEfmt ".toByteArray()).putInt(16)
            .putShort(1).putShort(1).putInt(rate).putInt(rate).putShort(1).putShort(8)
            .put("data".toByteArray()).putInt(size).put(ByteArray(size) { 128.toByte() }).array()
    }

    @Test
    fun theVerseTakesThePlaceOfTheArtistOnlyWhileAsked() {
        val key = "d".repeat(40)
        val tracks = JSONArray()
        for (i in 1..2) tracks.put(
            JSONObject().put("trackId", "t$i").put("audioFile", "video00000$i.m4a").put("title", "Canção $i")
                .put("artist", "Ana").put("album", "Disco").put("duration", 100).put("trackNumber", i)
                .put("favorite", false).put("playCount", 0).put("lastPlayed", 0).put("coverKey", "")
                .apply { if (i == 1) put("lyricsKey", key) }
        )
        graph.library.save(JSONObject().put("tracks", tracks).put("playlists", JSONArray()).put("autoplay", false))
        graph.library.saveLyrics(mapOf(key to "[00:00.00] Primeiro verso\n[00:03.00]\n[00:05.00] Outro verso"))
        // Without a file the player fails, and a failed session shows nothing new.
        val files = listOf("video000001.m4a", "video000002.m4a").map(graph.store::resolve)
        for (file in files) {
            file.parentFile!!.mkdirs()
            file.writeBytes(silence(10))
        }
        fun artist() = browser.mediaMetadata.artist?.toString()
        fun offers(name: String) = browser.mediaButtonPreferences.any { it.sessionCommand?.customAction == "com.openfy.player.$name" }
        fun ask(name: String) = wait(browser.sendCustomCommand(SessionCommand("com.openfy.player.$name", Bundle.EMPTY), Bundle.EMPTY))
        browser.setMediaItem(children(children(CarTree.ALBUMS).single().mediaId)[0])
        until { offers("LYRICS_ON") }
        assertEquals("Ana", artist())
        ask("LYRICS_ON")
        until { artist() == "Primeiro verso" }
        assertTrue(offers("LYRICS_OFF"))
        assertEquals("Canção 1", browser.mediaMetadata.title.toString())
        // As the page seeks: a browser may only do it once the song has loaded.
        val binder = service.get().onBind(Intent(PlaybackService.LOCAL)) as PlaybackService.LocalBinder
        fun seek(seconds: Int) = binder.player.command(JSONObject().put("action", "seek").put("position", seconds))
        // Nobody sings here, so the artist is back.
        seek(4)
        until { artist() == "Ana" }
        seek(6)
        until { artist() == "Outro verso" }
        // The queue of the page keeps the artist.
        assertEquals("Ana", binder.player.queue.current!!.artist)
        // The next song has no lyrics: no button and no verse of the one before.
        browser.seekToNext()
        until { browser.mediaMetadata.title.toString() == "Canção 2" && !offers("LYRICS_OFF") }
        assertEquals("Ana", artist())
        assertFalse(offers("LYRICS_ON"))
        // The choice is kept.
        browser.seekToPrevious()
        until { artist() == "Primeiro verso" }
        ask("LYRICS_OFF")
        until { artist() == "Ana" }
        assertTrue(offers("LYRICS_ON"))
        graph.settings.edit().clear().commit()
        files.forEach { it.delete() }
    }

    @Test
    fun onlyCoversLeaveTheProvider() {
        val key = "b".repeat(40)
        val row = JSONObject().put("trackId", "t1").put("audioFile", "video000001.m4a").put("title", "Um")
            .put("artist", "").put("album", "").put("duration", 0).put("favorite", false)
            .put("playCount", 0).put("lastPlayed", 0).put("coverKey", key)
        graph.library.save(JSONObject().put("tracks", JSONArray().put(row)).put("playlists", JSONArray()).put("autoplay", true))
        graph.library.saveCover(key, byteArrayOf(1, 2, 3))
        val provider = Robolectric.buildContentProvider(CarCoverProvider::class.java).create().get()
        fun open(path: String, mode: String = "r") =
            provider.openFile(Uri.parse("content://com.openfy.player.covers/$path"), mode)
        open("library/$key").use { assertEquals(3L, it.statSize) }
        val bad = listOf("library/..%2Fcar-library.json", "library/${"c".repeat(40)}", "x/$key", key, "online/$key", "library/$key/x")
        for (path in bad) assertThrows(path, FileNotFoundException::class.java) { open(path) }
        assertThrows(FileNotFoundException::class.java) { open("library/$key", "rw") }
    }

    @Test
    fun onlySystemAppsWithAKnownNameAreLetIn() {
        val name = "com.google.android.projection.gearhead"
        fun install(uid: Int, flags: Int) {
            val info = PackageInfo().apply {
                packageName = name
                applicationInfo = ApplicationInfo().apply { packageName = name; this.uid = uid; this.flags = flags }
            }
            shadowOf(app.packageManager).installPackage(info)
            shadowOf(app.packageManager).setPackagesForUid(uid, name)
        }
        install(12345, 0)
        assertFalse(CarAccess.isKnown(app, name, 12345))
        install(12345, ApplicationInfo.FLAG_SYSTEM)
        assertTrue(CarAccess.isKnown(app, name, 12345))
        assertFalse(CarAccess.isKnown(app, name, 54321))
        assertFalse(CarAccess.isKnown(app, "com.exemplo.player", 12345))
    }
}
