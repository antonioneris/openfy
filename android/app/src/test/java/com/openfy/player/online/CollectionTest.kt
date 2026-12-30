package com.openfy.player.online

import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val ALBUM_ID = "OLAK5uy_m2-RsObTU5xo-y6g3hgw5LLh2ZMzkFr28"
private const val LIST_ID = "PLfixture00000000000000000"
private const val OWNER_ID = "UCfixtureOwner000000000x"

/**
 * Albums and playlists through the real extractor. The album answers are recorded;
 * the playlist ones are written here in the same shape, with invented names.
 */
class CollectionTest {

    private val executor = Executors.newCachedThreadPool()

    @After
    fun tearDown() {
        executor.shutdownNow()
    }

    private fun catalog(downloader: FakeDownloader) = Catalog(NewPipeSource(downloader), executor)

    /** Ids of eleven characters: "video000001" and so on. */
    private fun id(number: Int) = "video%06d".format(number)

    private fun video(number: Int, title: String = "Song $number", live: Boolean = false): JSONObject {
        val badge = JSONObject()
            .put("text", if (live) "LIVE" else "2:05")
            .put("badgeStyle", if (live) "THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE" else "THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT")
        fun row(vararg texts: String) = JSONObject().put(
            "metadataParts",
            JSONArray(texts.map { JSONObject().put("text", JSONObject().put("content", it)) })
        )
        val image = JSONObject().put(
            "sources",
            JSONArray().put(
                JSONObject().put("url", "https://i.ytimg.com/vi/${id(number)}/hqdefault.jpg").put("width", 168).put("height", 94)
            )
        )
        val overlay = JSONObject().put(
            "thumbnailBottomOverlayViewModel",
            JSONObject().put("badges", JSONArray().put(JSONObject().put("thumbnailBadgeViewModel", badge)))
        )
        val metadata = JSONObject()
            .put("title", JSONObject().put("content", title))
            .put(
                "metadata",
                JSONObject().put(
                    "contentMetadataViewModel",
                    JSONObject().put(
                        "metadataRows",
                        JSONArray().put(row("Cantor - Topic")).put(row("10 views", "1 year ago"))
                    )
                )
            )
        return JSONObject().put(
            "lockupViewModel",
            JSONObject()
                .put(
                    "contentImage",
                    JSONObject().put(
                        "thumbnailViewModel",
                        JSONObject().put("image", image).put("overlays", JSONArray().put(overlay))
                    )
                )
                .put("metadata", JSONObject().put("lockupMetadataViewModel", metadata))
                .put("contentId", id(number))
                .put("contentType", "LOCKUP_CONTENT_TYPE_VIDEO")
        )
    }

    private fun page(videos: List<JSONObject>, next: String? = null): String {
        val items = JSONArray()
        videos.forEach { items.put(it) }
        if (next != null) {
            val endpoint = JSONObject().put("continuationCommand", JSONObject().put("token", next))
            items.put(
                JSONObject().put("continuationItemRenderer", JSONObject().put("continuationEndpoint", endpoint))
            )
        }
        val action = JSONObject().put("continuationItems", items)
        return JSONObject()
            .put("onResponseReceivedActions", JSONArray().put(JSONObject().put("appendContinuationItemsAction", action)))
            .toString()
    }

    private fun description(count: Int): String {
        val primary = JSONObject()
            .put("title", JSONObject().put("simpleText", "Lista"))
            .put("stats", JSONArray().put(JSONObject().put("simpleText", "$count videos")))
        val owner = JSONObject()
            .put("title", JSONObject().put("simpleText", "Dono"))
            .put("navigationEndpoint", JSONObject().put("browseEndpoint", JSONObject().put("browseId", OWNER_ID)))
        val items = JSONArray()
            .put(JSONObject().put("playlistSidebarPrimaryInfoRenderer", primary))
            .put(
                JSONObject().put(
                    "playlistSidebarSecondaryInfoRenderer",
                    JSONObject().put("videoOwner", JSONObject().put("videoOwnerRenderer", owner))
                )
            )
        return JSONObject()
            .put("sidebar", JSONObject().put("playlistSidebarRenderer", JSONObject().put("items", items)))
            .put("microformat", JSONObject().put("microformatDataRenderer", JSONObject().put("title", "Lista")))
            .toString()
    }

    /** Two pages with a repeated entry, a deleted video and a live one. */
    private fun playlist() = FakeDownloader(
        playlist = description(8),
        pages = mapOf(
            "" to page(listOf(video(1), video(2)), next = "PAGE2"),
            "PAGE2" to page(
                listOf(video(2), video(3, "[Deleted video]"), video(4, live = true), video(5))
            )
        )
    )

    @Test
    fun anAlbumIsReadFromTheRecordedAnswers() {
        val downloader = FakeDownloader()
        val album = catalog(downloader).collection(ALBUM_ID)

        assertEquals("ALBUM", album.type)
        assertEquals("Tranquillity 5", album.name)
        assertEquals("Kevin MacLeod", album.artistName)
        assertEquals("UCSZXFhRIx6b0dFX3xS8L1yQ", album.artistId)
        assertEquals(
            listOf("MV5FdTsOgxQ", "QtnkhBI7e_w", "Y3Q6gZTlcIo", "4z177qgbrXo", "LyBijOqSJdE"),
            album.tracks.map { it.videoId }
        )
        assertEquals("White Lotus", album.tracks.first().name)
        assertEquals(2072L, album.tracks.first().duration)
        assertEquals(0, album.skipped)
        assertFalse(album.truncated)
        assertTrue(album.thumbnails.all { Validation.isImageUrl(it.url) })
        assertTrue(album.thumbnails.isNotEmpty())
        assertTrue(downloader.unexpected.isEmpty())
    }

    @Test
    fun everyPageIsReadInOrderAndWhatCannotBeDownloadedIsCounted() {
        val list = catalog(playlist()).collection(LIST_ID)

        assertEquals("PLAYLIST", list.type)
        assertEquals("Lista", list.name)
        assertEquals("Dono", list.artistName)
        assertEquals(OWNER_ID, list.artistId)
        assertEquals(listOf(id(1), id(2), id(5)), list.tracks.map { it.videoId })
        assertEquals("Cantor", list.tracks.first().artistName)
        // Eight entries announced: one repeated, one deleted, one live and two never listed.
        assertEquals(5, list.skipped)
        assertFalse(list.truncated)
    }

    @Test
    fun readingStopsAtTheLimit() {
        val list = NewPipeSource(playlist()).collection(LIST_ID, 2) { false }

        assertEquals(listOf(id(1), id(2)), list.tracks.map { it.videoId })
        assertTrue(list.truncated)
    }

    @Test
    fun readingCanBeInterruptedBetweenPages() {
        var checks = 0
        expectError(ErrorCode.CANCELLED) { catalog(playlist()).collection(LIST_ID) { ++checks > 1 } }
    }

    @Test
    fun aPrivateOrRemovedPlaylistIsUnavailable() {
        val alert = """{"alerts":[{"alertRenderer":{"type":"ERROR","text":{"runs":[{"text":"The playlist does not exist."}]}}}],""" +
            """"padding":"${"x".repeat(60)}"}"""

        expectError(ErrorCode.UNAVAILABLE) { catalog(FakeDownloader(playlist = alert)).collection(LIST_ID) }
    }

    @Test
    fun mixesAccountListsAndJunkAreRefusedBeforeAnyRequest() {
        val downloader = FakeDownloader()
        val catalog = catalog(downloader)
        val refused = listOf(
            null, "", "LM", "WL", "LL", "RDCLAK5uy_kFQXdnqMaQCVx2wpUM4ZfbsGCDibZtkJk", "RDAMVM$VIDEO_ID",
            "PLshort", "PL../../../etc/passwd", "$LIST_ID&list=other", "https://www.youtube.com/playlist?list=$LIST_ID"
        )
        for (value in refused) expectError(ErrorCode.INVALID_INPUT) { catalog.collection(value) }
        assertNull(downloader.searched.firstOrNull())
        assertTrue(downloader.unexpected.isEmpty())
    }
}
