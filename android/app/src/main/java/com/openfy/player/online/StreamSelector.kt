package com.openfy.player.online

object StreamSelector {
    private const val PREFERRED_ITAG = 140

    /** Original track first; then itag 140, other AAC and, only when allowed, Opus in WebM. */
    fun select(candidates: List<AudioCandidate>, allowWebm: Boolean): AudioCandidate {
        if (candidates.isEmpty()) {
            throw OnlineException(ErrorCode.EXTRACTOR_OUTDATED, ErrorData(detail = "no audio streams"))
        }
        return candidates
            .filter { allowWebm || it.container == Container.M4A }
            .sortedWith(
                compareByDescending<AudioCandidate> { it.original }
                    .thenByDescending { it.container == Container.M4A }
                    .thenByDescending { it.itag == PREFERRED_ITAG }
                    .thenByDescending { it.bitrate }
            )
            .firstOrNull()
            ?: throw OnlineException(
                ErrorCode.UNSUPPORTED_FORMAT,
                ErrorData(detail = "itags: " + candidates.joinToString(",") { it.itag.toString() })
            )
    }
}
