package com.openfy.player.online

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class MusicFolderTest {
    @Test
    fun namesAreSafeAndCollisionsKeepTheExistingFiles() {
        val name = MusicNames.clean("../.A\\B:*?\"<>|\u0000..", "fallback")
        assertEquals("A B", name)
        assertEquals("fallback", MusicNames.clean("...", "fallback"))
        assertTrue(MusicNames.clean("🎵".repeat(100), "fallback").toByteArray().size <= 224)
        assertEquals("Faixa (3).m4a", MusicNames.unique("Faixa", "m4a", setOf("faixa.m4a", "faixa (2).m4a")))
        assertFalse(MusicNames.relative("Album/../a.m4a"))
        assertFalse(MusicNames.relative("/a.m4a"))
    }

    @Test
    fun aBackupCannotSetTheLocationOfAnIndexedFile() {
        val row = JSONObject().put("id", "faixa").put("favorite", true).put("playCount", 1)
            .put("lastPlayed", 0).put("audioFile", "video000001.m4a").put("videoId", "video000001")
            .put("title", "Faixa").put("artist", "Grupo").put("album", "").put("duration", 20)
            .put("path", "../arquivo.m4a").put("uri", "content://invalid")
        val backup = JSONObject().put("version", 1).put("tracks", JSONArray().put(row)).put("playlists", JSONArray())
        val clean = LibraryBackup.validate(backup, false).getJSONArray("tracks").getJSONObject(0)
        assertFalse(clean.has("path"))
        assertFalse(clean.has("uri"))
        assertThrows(OnlineException::class.java) { LibraryBackup.validate(backup, true) }
        row.put("videoId", "video000002")
        assertThrows(OnlineException::class.java) { LibraryBackup.validate(backup, false) }
    }

    @Test
    fun validatesPlaybackAndMoveRequests() {
        val state = JSONObject().put("title", "Faixa").put("artist", "").put("album", "")
            .put("playing", true).put("hasNext", false).put("hasPrevious", false)
            .put("position", 1.5).put("duration", 10)
        assertEquals(1500L, Validation.playback(state).position)
        state.put("position", -1)
        assertThrows(OnlineException::class.java) { Validation.playback(state) }
        state.put("position", 0).put("cover", "A".repeat(200001))
        assertThrows(OnlineException::class.java) { Validation.playback(state) }
        assertThrows(OnlineException::class.java) {
            Validation.moveItems(JSONArray().put(JSONObject().put("audioFile", "../x.m4a")))
        }
    }
}
