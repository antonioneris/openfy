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
    fun aBackupKeepsWhatAPlaylistMisses() {
        val song = JSONObject().put("id", "abc").put("name", "Falta").put("artist", "Grupo")
            .put("duration", JSONObject.NULL).put("coverUrl", "https://img.example.com/a.jpg").put("extra", 1)
        val bad = JSONObject().put("id", "../x").put("name", "Ruim").put("artist", "")
        val list = JSONObject().put("id", "p").put("name", "Mix").put("trackIds", JSONArray())
            .put("ytPlaylistId", "PL1").put("sourceTracks", JSONArray().put(song).put(bad))
        val backup = JSONObject().put("version", 1).put("tracks", JSONArray()).put("playlists", JSONArray().put(list))
        val kept = LibraryBackup.validate(backup, false).getJSONArray("playlists").getJSONObject(0).getJSONArray("sourceTracks")
        assertEquals(1, kept.length())
        assertEquals("Falta", kept.getJSONObject(0).getString("name"))
        assertEquals("https://img.example.com/a.jpg", kept.getJSONObject(0).getString("coverUrl"))
        assertFalse(kept.getJSONObject(0).has("extra"))
    }

    @Test
    fun validatesMoveRequests() {
        assertThrows(OnlineException::class.java) {
            Validation.moveItems(JSONArray().put(JSONObject().put("audioFile", "../x.m4a")))
        }
    }
}
