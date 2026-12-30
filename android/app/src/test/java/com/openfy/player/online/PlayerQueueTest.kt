package com.openfy.player.online

import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.ByteArrayDataSource
import androidx.media3.datasource.DataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.test.utils.TestExoPlayerBuilder
import androidx.media3.test.utils.robolectric.TestPlayerRunHelper
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.LooperMode

@OptIn(UnstableApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
@LooperMode(LooperMode.Mode.PAUSED)
class PlayerQueueTest {
    private lateinit var player: ExoPlayer
    private lateinit var queue: PlayerQueue
    private val items = List(6) { QueueItem("item$it", "track$it", "video000001.m4a", "", "", "", 10.0) }

    @Before
    fun create() {
        val size = 160_000
        val wav = ByteBuffer.allocate(size + 44).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(size + 36).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(8000).putInt(16000)
            .putShort(2).putShort(16).put("data".toByteArray()).putInt(size).array()
        val source = DataSource.Factory { ByteArrayDataSource(wav) }
        player = TestExoPlayerBuilder(RuntimeEnvironment.getApplication())
            .setMediaSourceFactory(DefaultMediaSourceFactory(source)).build()
        queue = PlayerQueue(player, Random(7))
    }

    @After
    fun release() {
        player.release()
    }

    @Test
    fun replacingNeighborsPreservesCurrentPeriodAndIgnoresPlayAndPosition() {
        queue.replace(items, 2, 4000, false)
        TestPlayerRunHelper.runUntilPlaybackState(player, Player.STATE_READY)
        val timeline = androidx.media3.common.Timeline.Period()
        val uid = player.currentTimeline.getPeriod(player.currentPeriodIndex, timeline, true).uid
        val changed = listOf(items[4], items[2], items[3])
        queue.upNext = items
        queue.replace(changed, 1, 0, true)
        assertEquals(changed, queue.items)
        assertEquals(1, player.currentMediaItemIndex)
        assertEquals(4000L, player.currentPosition)
        assertFalse(player.playWhenReady)
        assertEquals(uid, player.currentTimeline.getPeriod(player.currentPeriodIndex, timeline, true).uid)
        assertTrue(queue.upNext.isEmpty())
        assertEquals(2L, queue.revision)
    }

    @Test
    fun previousRestartsOnlyAfterThreeSecondsAndWrapsOnlyWithRepeatAll() {
        queue.replace(items, 1, 3001, false)
        queue.previous()
        assertEquals(1, player.currentMediaItemIndex)
        assertEquals(0L, player.currentPosition)
        player.seekTo(3000)
        queue.previous()
        assertEquals(0, player.currentMediaItemIndex)
        queue.previous()
        assertEquals(0, player.currentMediaItemIndex)
        player.repeatMode = Player.REPEAT_MODE_ALL
        queue.previous()
        assertEquals(items.last(), queue.current)
    }

    @Test
    fun repeatAllDrawsNewOrderAndIncrementsRevision() {
        queue.replace(items, items.lastIndex, 0, false)
        player.repeatMode = Player.REPEAT_MODE_ALL
        queue.shuffle = true
        queue.next()
        assertEquals(0, player.currentMediaItemIndex)
        assertEquals(items.toSet(), queue.items.toSet())
        assertNotEquals(items, queue.items)
        assertEquals(2L, queue.revision)
        queue.restartShuffled()
        assertEquals(3L, queue.revision)
    }

    @Test
    fun upNextReplacesQueueOnlyWithRepeatAndShuffleOff() {
        queue.replace(items, items.lastIndex, 0, true)
        queue.upNext = items.take(2)
        player.repeatMode = Player.REPEAT_MODE_ONE
        assertFalse(queue.advance())
        player.repeatMode = Player.REPEAT_MODE_OFF
        queue.shuffle = true
        assertFalse(queue.advance())
        queue.shuffle = false
        assertTrue(queue.advance())
        assertEquals(items.take(2), queue.items)
        assertEquals(0, player.currentMediaItemIndex)
        assertTrue(player.playWhenReady)
        assertTrue(queue.upNext.isEmpty())
    }

    @Test
    fun aDownloadedSongGetsItsFileWithoutChangingTheStream() {
        val online = items[0].copy(audioFile = "", trackId = "online:$VIDEO_ID", videoId = VIDEO_ID, online = true)
        queue.replace(listOf(online, items[1]), 0, 2000, false)
        val address = player.currentMediaItem!!.localConfiguration!!.uri
        assertEquals("openfy-online:$VIDEO_ID", address.toString())
        queue.downloaded(VIDEO_ID, "$VIDEO_ID.m4a", "Baixadas/[$VIDEO_ID].m4a")
        assertEquals("$VIDEO_ID.m4a", queue.current!!.audioFile)
        assertEquals("Baixadas/[$VIDEO_ID].m4a", queue.current!!.trackId)
        assertEquals(address, player.currentMediaItem!!.localConfiguration!!.uri)
        assertEquals(2000L, player.currentPosition)
        assertEquals(2L, queue.revision)
        // The page sends the queue back without knowing how the song is read.
        queue.replace(listOf(queue.current!!.copy(online = false), items[2]), 0, 0, false)
        assertEquals(address, player.currentMediaItem!!.localConfiguration!!.uri)
        // Nor may an older copy take the file away.
        queue.replace(listOf(online.copy(), items[3]), 0, 0, false)
        assertEquals("$VIDEO_ID.m4a", queue.current!!.audioFile)
    }

    @Test
    fun shufflingInTheCarKeepsTheSongAndCanBeUndone() {
        queue.replace(items, 2, 4000, false)
        queue.reorder(true)
        assertEquals(items[2], queue.current)
        assertEquals(4000L, player.currentPosition)
        assertEquals(items.toSet(), queue.items.toSet())
        assertNotEquals(items, queue.items)
        queue.reorder(false)
        assertEquals(items, queue.items)
        assertEquals(items[2], queue.current)
        assertEquals(4000L, player.currentPosition)
    }

    @Test
    fun aListChosenWhileShufflingStartsWithTheChosenSong() {
        queue.shuffle = true
        queue.load(items.map(queue::media), 3, 0)
        assertEquals(items[3], queue.current)
        assertEquals(items.toSet(), queue.items.toSet())
        queue.reorder(false)
        assertEquals(items, queue.items)
    }

    @Test
    fun aCoverFoundLaterReachesTheCurrentSong() {
        queue.replace(items, 1, 3000, false)
        val cover = android.net.Uri.parse("content://covers/1")
        queue.artwork = { if (it == items[1]) cover else null }
        queue.updateArtwork()
        assertEquals(cover, player.currentMediaItem!!.mediaMetadata.artworkUri)
        assertEquals(3000L, player.currentPosition)
        assertEquals(1L, queue.revision)
    }

    @Test
    fun aRestoredQueueIsNotReadBeforePlaying() {
        queue.restore(SavedPlayback(items, 1, 7000, false, "none", emptyList()))
        assertEquals(Player.STATE_IDLE, player.playbackState)
        assertEquals(items[1], queue.current)
        assertEquals(7000L, player.currentPosition)
        assertFalse(player.playWhenReady)
    }

    @Test
    fun withThePageClosedTheSuggestionFollowsTheQueue() {
        queue.replace(items.take(1), 0, 0, true)
        assertFalse(queue.advance())
        queue.suggest = { items.drop(4) }
        assertTrue(queue.advance())
        assertEquals(items.drop(4), queue.items)
    }
}
