package com.openfy.player.online

class SleepTimer {
    var target: Any? = null
    var volume = 1f

    fun remaining(now: Long, duration: Long, position: Long): Long = when (val sleep = target) {
        is Long -> sleep - now
        "end" -> if (duration > 0) duration - position else Long.MAX_VALUE
        else -> Long.MAX_VALUE
    }

    fun gain(remaining: Long): Float = volume * (remaining / 5000f).coerceIn(0f, 1f)
}
