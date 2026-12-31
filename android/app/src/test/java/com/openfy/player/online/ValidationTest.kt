package com.openfy.player.online

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ValidationTest {
    @get:Rule
    val folder = TemporaryFolder()

    @Test
    fun refusesBadVideoIds() {
        for (value in listOf(null, "", "a".repeat(49), "../../../etc", "NPdgPZ0u3z/", "NPdgPZ0u3z.", "a b")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.videoId(value) }
        }
        assertEquals(VIDEO_ID, Validation.videoId(VIDEO_ID))
        assertEquals("a".repeat(48), Validation.videoId("a".repeat(48)))
    }

    @Test
    fun refusesBadQueries() {
        for (value in listOf(null, "", "   ", "a".repeat(201), "a\u0000b")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.query(value) }
        }
        assertEquals("abba", Validation.query("  abba "))
    }

    @Test
    fun refusesPathTraversalInFileNames() {
        val store = AudioStore(folder.newFolder("audio"))
        val outside = folder.newFile("NPdgPZ0u3zQ.m4a")
        val names = listOf(
            null, "", "..", "../$VIDEO_ID.m4a", "/etc/passwd", "a/$VIDEO_ID.m4a", "$VIDEO_ID.m4a/..",
            "$VIDEO_ID.ogg", "${"a".repeat(49)}.mp3", "$VIDEO_ID.m4a.part", "$VIDEO_ID.m4a.meta", "..\\$VIDEO_ID.m4a"
        )
        for (name in names) {
            expectError(ErrorCode.INVALID_INPUT) { store.delete(Validation.audioFile(name)) }
        }
        assertTrue(outside.exists())
    }

    @Test
    fun refusesALinkThatLeavesTheFolder() {
        val directory = folder.newFolder("audio")
        val outside = folder.newFile("secret")
        java.nio.file.Files.createSymbolicLink(File(directory, "$VIDEO_ID.m4a").toPath(), outside.toPath())
        expectError(ErrorCode.INVALID_INPUT) { AudioStore(directory).delete("$VIDEO_ID.m4a") }
        assertTrue(outside.exists())
    }

    @Test
    fun allowsOnlyTheHostsOfThePlugin() {
        fun allowed(url: String) =
            PluginHttp.publicUrl(url)?.let { PluginHttp.allowed(it, listOf("*.googlevideo.com", "api.example.com")) } == true
        assertTrue(allowed("$HOST_URL?itag=140"))
        assertTrue(allowed("https://api.example.com:443/a"))
        val refused = listOf(
            "http://rr1.googlevideo.com/a",
            "https://googlevideo.com.evil.test/a",
            "https://evilgooglevideo.com/a",
            "https://googlevideo.com/a",
            "https://x.api.example.com/a",
            "https://user@rr1.googlevideo.com/a",
            "https://rr1.googlevideo.com:8443/a",
            "https://evil.test/?u=.googlevideo.com",
            "https://evil.test\\@rr1.googlevideo.com/a",
            "file:///data/data/x",
            "not a url"
        )
        for (url in refused) assertFalse(url, allowed(url))
    }

    @Test
    fun aCoverComesFromAPublicServerOnly() {
        assertTrue(Validation.isImageUrl("https://images.example.com/a.jpg"))
        for (url in listOf(
            "http://example.com/a", "https://192.168.0.1/a", "https://127.0.0.1/a", "https://[::1]/a",
            "https://localhost/a", "https://printer.local/a", "https://db.internal/a",
            "https://example.com/" + "a".repeat(2048)
        )) assertFalse(url, Validation.isImageUrl(url))
    }

    @Test
    fun aPastedAddressIsHttpsAndShort() {
        assertEquals("https://example.com/list/1", Validation.link("  https://example.com/list/1 "))
        for (url in listOf(null, "", "http://example.com", "https://a b", "file:///x", "https://" + "a".repeat(2048))) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.link(url) }
        }
    }

    private fun json(change: (org.json.JSONObject) -> Unit = {}) = org.json.JSONObject()
        .put("videoId", VIDEO_ID).put("title", "T").put("artist", "A").put("album", "")
        .put("coverUrl", "https://lh3.googleusercontent.com/a").put("duration", 125.4).put("allowWebm", false)
        .also(change)

    @Test
    fun readsADownloadRequest() {
        val request = Validation.downloadRequest(json())
        assertEquals(125L, request.duration)
        assertEquals("https://lh3.googleusercontent.com/a", request.coverUrl)
        assertEquals(null, Validation.downloadRequest(json { it.put("duration", org.json.JSONObject.NULL) }).duration)
        // Queues stored by older versions have no album artist.
        assertEquals("", request.albumArtist)
        val album = Validation.downloadRequest(json { it.put("albumArtist", "Linkin Park") })
        assertEquals(album, JobJson.fromStored(JobJson.toStored(Job(album))).request)
    }

    @Test
    fun refusesBadDownloadRequests() {
        val changes: List<(org.json.JSONObject) -> Unit> = listOf(
            { it.put("videoId", "../x") },
            { it.put("title", " ") },
            { it.put("title", 1) },
            { it.put("artist", "a".repeat(1001)) },
            { it.remove("album") },
            { it.put("duration", -1) },
            { it.put("allowWebm", "true") },
            { it.remove("coverUrl") }
        )
        for (change in changes) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.downloadRequest(json(change)) }
        }
        expectError(ErrorCode.INVALID_INPUT) { Validation.downloadRequests(null) }
        val many = org.json.JSONArray()
        repeat(5001) { many.put(VIDEO_ID) }
        expectError(ErrorCode.INVALID_INPUT) { Validation.videoIds(many) }
    }

    @Test
    fun dropsACoverFromAnotherHost() {
        for (url in listOf("https://10.0.0.1/a.jpg", "file:///etc/passwd", "http://example.com/a")) {
            assertEquals("", Validation.downloadRequest(json { it.put("coverUrl", url) }).coverUrl)
        }
    }

    @Test
    fun refusesBadFileAndArtistIds() {
        for (value in listOf(null, "", "content://x", "0123abcd-../", "0123abcd")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.fileId(value) }
        }
        assertEquals("0123abcd-7", Validation.fileId("0123abcd-7"))
        expectError(ErrorCode.INVALID_INPUT) { Validation.artistId("a".repeat(81)) }
        expectError(ErrorCode.INVALID_INPUT) { Validation.playlistId("../x") }
    }
}
