package com.openfy.player.online

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EqualizerTest {
    private val rate = 48000
    private val bands = listOf(60, 170, 310, 600, 1000, 3000, 6000, 12000)

    @Test
    fun matchesWebAudioPeakingResponseAtAndBetweenCenters() {
        val gains = listOf(6.0, -2.0, 1.0, 0.0, -4.0, 7.0, -3.0, 2.0)
        val filter = Equalizer(rate, 2)
        for (frequency in bands + listOf(90, 420, 8000)) {
            filter.setGains(gains, immediate = true)
            val omega = 2 * PI * frequency / rate
            val expected = bands.indices.fold(1.0) { response, i ->
                val center = 2 * PI * bands[i] / rate
                val amplitude = 10.0.pow(gains[i] / 40)
                val difference = 2 * sin((center + omega) / 2) * sin((center - omega) / 2)
                val width = sin(center) * sin(omega) / 2
                response * sqrt((difference * difference + (width * amplitude).pow(2)) /
                    (difference * difference + (width / amplitude).pow(2)))
            }
            var energy = 0.0
            for (frame in 0 until rate) {
                filter.beginFrame()
                val output = filter.sample(0, 0.01 * sin(omega * frame))
                assertEquals(0.0, filter.sample(1, 0.0), 0.0)
                if (frame >= rate / 2) energy += output * output
            }
            assertEquals(expected, sqrt(energy * 4 / rate) / 0.01, 0.001)
        }
    }

    /** The player drains the processors with an empty buffer; failing there stopped every song. */
    @Test
    @OptIn(UnstableApi::class)
    fun anEmptyBufferIsNoErrorAndSoundPassesThrough() {
        val processor = EqualizerProcessor()
        processor.configure(AudioProcessor.AudioFormat(rate, 2, C.ENCODING_PCM_16BIT))
        processor.flush(AudioProcessor.StreamMetadata.DEFAULT)
        for (gains in listOf(List(8) { 0.0 }, List(8) { 6.0 })) {
            processor.gains = gains
            processor.queueInput(AudioProcessor.EMPTY_BUFFER)
            assertEquals(0, processor.output.remaining())
            val input = ByteBuffer.allocateDirect(400).order(ByteOrder.nativeOrder())
            repeat(200) { input.putShort(1000) }
            input.flip()
            processor.queueInput(input)
            assertEquals(0, input.remaining())
            assertEquals(400, processor.output.remaining())
            processor.queueInput(AudioProcessor.EMPTY_BUFFER)
            assertEquals(0, processor.output.remaining())
        }
    }

    @Test
    fun rampClampsAndReturnsToTransparentMono() {
        val filter = Equalizer(rate, 1)
        filter.setGains(List(8) { 0.0 }, immediate = true)
        assertTrue(filter.bypass)
        assertEquals(0.123, filter.sample(0, 0.123), 0.0)
        filter.setGains(List(8) { 12.0 })
        repeat(2000) {
            filter.beginFrame()
            assertTrue(filter.sample(0, sin(2 * PI * it / 48)) in -1.0..1.0)
        }
        filter.setGains(List(8) { 0.0 })
        repeat(960) { filter.beginFrame() }
        assertTrue(filter.bypass)
        assertEquals(-0.5, filter.sample(0, -0.5), 0.0)
    }
}
