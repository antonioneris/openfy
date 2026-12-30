package com.openfy.player.online

data class MoveItem(val audioFile: String, val title: String, val artist: String, val album: String)

object MusicNames {
    private val forbidden = Regex("""[/\\:*?"<>|\p{Cc}\p{Cf}]""")

    fun clean(value: String, fallback: String): String {
        val safe = value.replace(forbidden, " ").replace(Regex("\\.{2,}"), " ")
            .trim { it.isWhitespace() || it == '.' }
        val end = safe.offsetByCodePoints(0, minOf(56, safe.codePointCount(0, safe.length)))
        return safe.substring(0, end).trimEnd(' ', '.').ifBlank { fallback }
    }

    fun unique(title: String, extension: String, taken: Set<String>): String {
        val base = clean(title, "Sem título")
        var name = "$base.$extension"
        var number = 2
        while (name.lowercase() in taken) {
            name = "$base ($number).$extension"
            number++
        }
        return name
    }

    fun relative(path: String): Boolean = path.length in 1..4096 &&
        path.split('/').all { it.isNotBlank() && it != "." && it != ".." &&
            it.length <= 255 && '\\' !in it && it.none { char -> char.isISOControl() } }
}
