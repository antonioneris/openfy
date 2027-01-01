import Foundation

/// A playlist often holds video clips, whose picture is a frame of the video. These find the song's album cover.
enum SongCover {
    private static let noise =
        "official|oficial|video|vídeo|audio|áudio|lyrics|lyric|letra|legendado|clipe|clip|visualizer|visualiser|hd|hq|4k|mv|m/v"
    // Words of another recording: a part that has one of them stays.
    private static let keep =
        "(?<![\\p{L}\\p{N}])(?:live|ao vivo|remix|cover|version|acoustic|acústico|slowed|sped|speed|instrumental|karaoke)(?![\\p{L}\\p{N}])"
    private static let open = "[(\\[](?![^()\\[\\]]*\(keep))"
    private static let featWord = "(?:feat|ft)(?:\\.\\s*|\\s+)"
    private static let bracketNoise =
        "\(open)[^()\\[\\]]*(?<![\\p{L}\\p{N}])(?:\(noise))(?![\\p{L}\\p{N}])[^()\\[\\]]*[)\\]]"
    private static let bracketFeat = "\(open)\\s*\(featWord)[^()\\[\\]]*[)\\]]"
    // Stops at the "A - B" separator, so that the song is not lost with the guest, and at a bracket.
    private static let feat =
        "(?<![\\p{L}\\p{N}])\(featWord)(?:(?!\(keep)).)*?(?=\\s[-–—]\\s|\\s*[(\\[]|$)"
    private static let artists = "\\s*[,&]\\s*|\\s+(?:e|and|x)\\s+|\\s+(?:feat|ft)(?:\\.\\s*|\\s+)"
    private static let artistSuffix = "(?:\\s*-\\s*Topic|\\s*VEVO|\\s*Official)+$"

    static func isVideoImage(_ address: String) -> Bool {
        guard let host = URL(string: address)?.host?.lowercased() else { return false }
        return host == "ytimg.com" || host.hasSuffix(".ytimg.com")
    }

    private static func replace(_ text: String, _ pattern: String, _ value: String) -> String {
        text.replacingOccurrences(of: pattern, with: value, options: [.regularExpression, .caseInsensitive])
    }

    static func clean(_ text: String) -> String {
        let bare = [bracketNoise, bracketFeat, feat].reduce(text) { replace($0, $1, " ") }
        return replace(bare, "\\s+", " ").trimmingCharacters(in: .whitespaces)
    }

    private static func norm(_ text: String) -> String {
        replace(text.decomposedStringWithCanonicalMapping.lowercased(), "[^\\p{L}\\p{N}]+", "")
    }

    private static func stripArtist(_ artist: String) -> String {
        replace(artist.trimmingCharacters(in: .whitespaces), artistSuffix, "").trimmingCharacters(in: .whitespaces)
    }

    private static func split(_ title: String) -> (whole: String, a: String, b: String) {
        let cleaned = clean(title)
        guard let separator = cleaned.range(of: "\\s[-–—]\\s", options: .regularExpression) else { return (cleaned, "", "") }
        return (cleaned, String(cleaned[..<separator.lowerBound]), String(cleaned[separator.upperBound...]))
    }

    static func query(_ title: String, _ artist: String) -> String {
        let parts = split(title)
        let text = parts.b.isEmpty ? "\(parts.whole) \(stripArtist(artist))" : "\(parts.a) \(parts.b)"
        return text.trimmingCharacters(in: .whitespaces)
    }

    private static func artistNames(_ artist: String) -> Set<String> {
        // No artist name has a line break, so it can mark where to cut.
        let parts = replace(artist, artists, "\n").components(separatedBy: "\n")
        return Set(([artist] + parts).map(norm).filter { !$0.isEmpty })
    }

    // The whole name or one of its parts; "contains" would take a tribute band for the artist.
    private static func sameArtist(_ x: String, _ y: String) -> Bool { !artistNames(x).isDisjoint(with: artistNames(y)) }

    /// The large cover of the first result that is surely the same song, or nil.
    static func find(title: String, artist: String, in results: [Song]) -> String? {
        let parts = split(title)
        let asked = stripArtist(artist)
        for result in results {
            let name = norm(clean(result.name))
            guard !name.isEmpty, let address = result.thumbnails.last?.url, !isVideoImage(address) else { continue }
            let by = result.artist.name
            let same = (name == norm(parts.whole) && sameArtist(by, asked)) ||
                (name == norm(parts.b) && (sameArtist(by, asked) || sameArtist(by, parts.a)))
            guard same else { continue }
            let large = CoverStore.large(address)
            if Validation.isImageUrl(large) { return large }
        }
        return nil
    }
}
