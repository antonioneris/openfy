package com.openfy.player.online

data class Playback(
    val title: String,
    val artist: String,
    val album: String,
    val playing: Boolean,
    val position: Long,
    val duration: Long,
    val hasPrevious: Boolean,
    val hasNext: Boolean,
    val cover: String?
)
