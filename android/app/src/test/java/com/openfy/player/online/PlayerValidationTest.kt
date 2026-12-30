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
}
