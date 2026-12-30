package com.openfy.player.online

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.BaseAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

@OptIn(UnstableApi::class)
class EqualizerProcessor : BaseAudioProcessor() {
    @Volatile
    var gains: List<Double> = List(8) { 0.0 }
    private var applied = gains
    private lateinit var filter: Equalizer

    override fun onConfigure(inputAudioFormat: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat {
        return when (inputAudioFormat.encoding) {
            C.ENCODING_PCM_16BIT, C.ENCODING_PCM_FLOAT -> inputAudioFormat
            else -> throw AudioProcessor.UnhandledAudioFormatException(inputAudioFormat)
        }
    }

    override fun onFlush(streamMetadata: AudioProcessor.StreamMetadata) {
        filter = Equalizer(inputAudioFormat.sampleRate, inputAudioFormat.channelCount)
        applied = gains
        filter.setGains(applied, immediate = true)
    }

    override fun queueInput(inputBuffer: ByteBuffer) {
        // The player also asks with nothing to process, and its empty buffer cannot be put into itself.
        if (!inputBuffer.hasRemaining()) return
        val output = replaceOutputBuffer(inputBuffer.remaining())
        val next = gains
        if (applied != next) {
            filter.setGains(next)
            applied = next
        }
        if (filter.bypass) {
            output.put(inputBuffer)
        } else {
            inputBuffer.order(ByteOrder.nativeOrder())
            val floating = inputAudioFormat.encoding == C.ENCODING_PCM_FLOAT
            while (inputBuffer.hasRemaining()) {
                filter.beginFrame()
                for (channel in 0 until inputAudioFormat.channelCount) {
                    if (floating) {
                        val value = inputBuffer.float
                        output.putFloat(filter.sample(channel, if (value.isFinite()) value.toDouble() else 0.0).toFloat())
                    } else {
                        val value = filter.sample(channel, inputBuffer.short / 32768.0)
                        output.putShort((value * 32768).roundToInt().coerceIn(-32768, 32767).toShort())
                    }
                }
            }
        }
        output.flip()
    }
}
