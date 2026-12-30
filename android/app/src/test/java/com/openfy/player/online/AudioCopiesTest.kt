package com.openfy.player.online

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class AudioCopiesTest {
    @get:Rule val temp = TemporaryFolder()
    private val hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

    @Test
    fun rejectsWrongOffsetSizeAndHashThenDeduplicatesContent() {
        val store = AudioStore(temp.newFolder())
        val copies = AudioCopies(store)
        copies.begin("a", "sample.MP3", 3)
        expectError(ErrorCode.INVALID_INPUT) { copies.append("a", 1, byteArrayOf(1)) }
        copies.append("a", 0, "ab".toByteArray())
        expectError(ErrorCode.INVALID_INPUT) { copies.finish("a", hash) }
        expectError(ErrorCode.INVALID_INPUT) { copies.append("a", 2, "cd".toByteArray()) }
        copies.append("a", 2, "c".toByteArray())
        expectError(ErrorCode.INVALID_INPUT) { copies.finish("a", "0".repeat(64)) }
        val first = copies.finish("a", hash)
        assertEquals("$hash.mp3", first.audioFile)
        assertEquals("audio/mpeg", first.mimeType)
        copies.begin("b", "sample.wav", 3)
        copies.append("b", 0, "abc".toByteArray())
        assertEquals(first, copies.finish("b", hash.uppercase()))
        assertEquals(1, store.imports.listFiles()!!.size)
        assertEquals(3L, store.delete(first.audioFile))
        assertEquals(0L, store.delete(first.audioFile))
    }

    @Test
    fun restartAndProcessDeathOnlyDropPartialCopies() {
        val store = AudioStore(temp.newFolder())
        val copies = AudioCopies(store)
        copies.begin("a", "sample.flac", 3)
        copies.append("a", 0, "abc".toByteArray())
        val audio = copies.finish("a", hash)
        copies.begin("a", "sample.wav", 3)
        copies.append("a", 0, "ab".toByteArray())
        copies.begin("a", "sample.wav", 3)
        assertEquals(2, store.imports.listFiles()!!.size)
        AudioCopies(store)
        assertEquals(audio, store.get(audio.audioFile))
        assertFalse(store.imports.listFiles()!!.any { it.name.endsWith(".part") })
    }

    @Test
    fun rejectsHostileFilesAndSizes() {
        val copies = AudioCopies(AudioStore(temp.newFolder()))
        for (name in listOf("../x.mp3", "a\\b.mp3", "a/b.wav", "x.lrc", "x.exe", "\u0000.wav")) {
            expectError(ErrorCode.INVALID_INPUT) { copies.begin("a", name, 10) }
        }
        for (size in listOf(-1L, 0L, AudioCopies.MAX_SIZE + 1)) {
            expectError(ErrorCode.INVALID_INPUT) { copies.begin("a", "a.wav", size) }
        }
        for (name in listOf("$hash.lrc", "$hash.mp3/..", "a/$hash.wav", "$hash.MP3", "$hash.mp3.part")) {
            expectError(ErrorCode.INVALID_INPUT) { Validation.audioFile(name) }
        }
        copies.begin("a", "a.wav", AudioCopies.MAX_CHUNK + 1L)
        expectError(ErrorCode.INVALID_INPUT) { copies.append("a", 0, ByteArray(AudioCopies.MAX_CHUNK + 1)) }
    }
}
