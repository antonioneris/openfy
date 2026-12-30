package com.openfy.player.online

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], manifest = Config.NONE)
class PlayerValidationTest {
    @Test
    fun rejectsMalformedBase64AndOversizedBlocks() {
        val row = JSONObject()
        for (data in listOf("AA", "A===", "AA=A", "AB==", "AB C", "AAA!", "AAAA", "A".repeat(800000))) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.base64(row.put("data", data), "data", 2) }
        }
        assertArrayEquals(byteArrayOf(0, 1), Validation.base64(row.put("data", "AAE="), "data", 2))
    }

    @Test
    fun queueAllowsOpaqueTrackIdsButRejectsPathsAndDuplicateItemIds() {
        val track = QueueItem("one", "Importado/Disco/faixa.wav", "video000001.webm", "", "", "", 0.0)
        val row = JSONObject().put("items", JSONArray().put(track.json()))
        assertEquals(listOf(track), Validation.items(row))
        for (name in listOf("file:///x", "../video000001.webm", "content://x", "video000001.webm?x")) {
            row.put("items", JSONArray().put(track.copy(audioFile = name).json()))
            expectError(ErrorCode.INVALID_INPUT) { Validation.items(row) }
        }
        row.put("items", JSONArray().put(track.json()).put(track.json()))
        expectError(ErrorCode.INVALID_INPUT) { Validation.items(row) }
        for (value in listOf(-1, 0.5, 2, "0")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.index(row.put("index", value), 2) }
        }
        assertEquals(-1, Validation.index(row.put("index", -1), 0))
    }

    @Test
    fun checksGainsAndTimerTypes() {
        val gains = JSONArray(List(8) { 0 })
        val row = JSONObject().put("equalizer", gains)
        assertEquals(8, Validation.options(row).equalizer!!.size)
        gains.put(0, 13)
        expectError(ErrorCode.INVALID_INPUT) { Validation.options(row) }
        expectError(ErrorCode.INVALID_INPUT) {
            Validation.options(JSONObject().put("equalizer", JSONArray(List(10) { 0 })))
        }
        for (value in listOf(-1, "now", 0.5, false)) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.options(JSONObject().put("sleep", value)) }
        }
    }

    @Test
    fun checksTheLoopAndThePitch() {
        for (value in listOf(-12, 0, 3, 12)) assertEquals(value, Validation.options(JSONObject().put("pitch", value)).pitch)
        for (value in listOf(13, -13, 1.5, "3", true)) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.options(JSONObject().put("pitch", value)) }
        }
        expectError(ErrorCode.INVALID_INPUT) { Validation.options(JSONObject().put("guitar", 1)) }
        assertEquals(1500L to 9250L, Validation.loop(JSONObject().put("a", 1.5).put("b", 9.25)))
        assertEquals(0L to null, Validation.loop(JSONObject().put("a", 0).put("b", JSONObject.NULL)))
        for (row in listOf(JSONObject(), JSONObject().put("a", -1), JSONObject().put("a", 1).put("b", "2"))) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.loop(row) }
        }
    }

    @Test
    fun theLoopTurnsBackBeforeTheNextSong() {
        assertEquals(4_000L, Loop.turn(2_000, 4_000, 10_000))
        assertEquals(9_850L, Loop.turn(2_000, 10_000, 10_000))
        // Not known yet, or wrong while the song loads.
        assertEquals(4_000L, Loop.turn(2_000, 4_000, 0))
        assertEquals(4_000L, Loop.turn(2_000, 4_000, 1_020))
    }

    @Test
    fun oneButtonMarksTheLoop() {
        val a = Loop.mark(null, "i", 10_000)
        assertEquals(Loop("i", 10_000), a)
        // Too short, or before the start: the start moves.
        assertEquals(Loop("i", 10_200), Loop.mark(a, "i", 10_200))
        assertEquals(Loop("i", 4_000), Loop.mark(a, "i", 4_000))
        val whole = Loop.mark(a, "i", 25_000)
        assertEquals(Loop("i", 10_000, 25_000), whole)
        assertEquals(null, Loop.mark(whole, "i", 12_000))
    }
}
