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
}
