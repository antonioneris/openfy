package com.openfy.player.online

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin

class Equalizer(private val rate: Int, channels: Int) {
    private val frequencies = intArrayOf(60, 170, 310, 600, 1000, 3000, 6000, 12000)
    private val bands = Array(frequencies.size) { Band(channels) }
    private var remaining = 0
    private var flat = true
    val bypass get() = flat && remaining == 0

    fun setGains(gains: List<Double>, immediate: Boolean = false) {
        require(gains.size == bands.size)
        flat = gains.all { it == 0.0 }
        remaining = if (immediate) 0 else (rate / 50).coerceAtLeast(1)
        bands.forEachIndexed { index, band ->
            val frequency = frequencies[index]
            val gain = if (frequency * 2 < rate) gains[index] else 0.0
            val angle = 2 * PI * frequency / rate
            val alpha = sin(angle) / 2
            val amplitude = 10.0.pow(gain / 40)
            val a0 = 1 + alpha / amplitude
            band.target = doubleArrayOf(
                (1 + alpha * amplitude) / a0, -2 * cos(angle) / a0,
                (1 - alpha * amplitude) / a0, (1 - alpha / amplitude) / a0
            )
            if (immediate) band.step(1)
        }
    }

    fun beginFrame() {
        if (remaining > 0) {
            for (band in bands) band.step(remaining)
            remaining--
        }
    }

    fun sample(channel: Int, input: Double): Double {
        if (bypass) return input
        var value = input
        for (band in bands) value = band.filter(channel, value)
        return value.coerceIn(-1.0, 1.0)
    }

    private class Band(channels: Int) {
        private val coefficients = doubleArrayOf(1.0, 0.0, 0.0, 0.0)
        var target = coefficients.copyOf()
        private val history = Array(channels) { DoubleArray(4) }

        fun step(frames: Int) {
            for (i in coefficients.indices) coefficients[i] += (target[i] - coefficients[i]) / frames
        }

        fun filter(channel: Int, input: Double): Double {
            val h = history[channel]
            val output = coefficients[0] * input + coefficients[1] * (h[0] - h[2]) +
                coefficients[2] * h[1] - coefficients[3] * h[3]
            h[1] = h[0]
            h[0] = input
            h[3] = h[2]
            h[2] = output
            return output
        }
    }
}
