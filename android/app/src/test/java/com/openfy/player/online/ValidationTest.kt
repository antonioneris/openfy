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
        for (value in listOf(null, "", "short", "NPdgPZ0u3zQx", "../../../etc", "NPdgPZ0u3z/", "NPdgPZ0u3z.")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.videoId(value) }
        }
        assertEquals(VIDEO_ID, Validation.videoId(VIDEO_ID))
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
            "$VIDEO_ID.mp3", "$VIDEO_ID.m4a.part", "$VIDEO_ID.m4a.meta", "..\\$VIDEO_ID.m4a"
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
    fun allowsOnlyHttpsAudioHosts() {
        assertTrue(Validation.isAudioUrl("$HOST_URL?itag=140"))
        val refused = listOf(
            "http://rr1.googlevideo.com/a",
            "https://googlevideo.com.evil.test/a",
            "https://evilgooglevideo.com/a",
            "https://googlevideo.com/a",
            "https://user@rr1.googlevideo.com/a",
            "https://rr1.googlevideo.com:8443/a",
            "https://evil.test/?u=.googlevideo.com",
            "https://evil.test\\@rr1.googlevideo.com/a",
            "file:///data/data/x",
            "not a url"
        )
        for (url in refused) assertFalse(url, Validation.isAudioUrl(url))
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
        for (url in listOf("https://evil.test/a.jpg", "file:///etc/passwd", "https://googleusercontent.com.evil.test/a")) {
            assertEquals("", Validation.downloadRequest(json { it.put("coverUrl", url) }).coverUrl)
        }
    }

    @Test
    fun refusesBadFileAndArtistIds() {
        for (value in listOf(null, "", "content://x", "0123abcd-../", "0123abcd")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.fileId(value) }
        }
        assertEquals("0123abcd-7", Validation.fileId("0123abcd-7"))
        expectError(ErrorCode.INVALID_INPUT) { Validation.artistId("UC123") }
    }
}
