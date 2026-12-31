import Foundation

/// Everything that arrives from JavaScript, and every address, is checked here.
public enum Validation {
    public static let maxItems = 5000
    public static let maxFiles = 10_000
    static let maxDuration = 86_400.0
    static let maxPitch = 12.0
    static let maxText = 1000
    static let maxLyrics = 60_000
    static let maxInteger = 9_007_199_254_740_991.0

    private static let songId = "[A-Za-z0-9_-]{1,48}"
    private static let pageId = "[A-Za-z0-9_-]{1,80}"

    static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: "^(?:\(pattern))\\z", options: .regularExpression) != nil
    }

    private static func hasControl(_ value: String) -> Bool {
        value.unicodeScalars.contains { $0.properties.generalCategory == .control }
    }

    static func withoutControl(_ value: String) -> String {
        String(String.UnicodeScalarView(value.unicodeScalars.filter { $0.properties.generalCategory != .control }))
    }

    static func text(_ row: JSON, _ name: String) throws -> String {
        guard let raw = row[name] as? String, raw.utf16.count <= maxText else { throw OnlineError.invalid(name) }
        return withoutControl(raw)
    }

    public static func id(_ row: JSON, _ name: String) throws -> String {
        guard let id = row[name] as? String, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              id.utf16.count <= 4096, !hasControl(id),
              !["__proto__", "constructor", "prototype"].contains(id) else { throw OnlineError.invalid(name) }
        return id
    }

    private static func isFlag(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID()
    }

    public static func flag(_ row: JSON, _ name: String) throws -> Bool {
        guard isFlag(row[name]), let value = row[name] as? Bool else { throw OnlineError.invalid(name) }
        return value
    }

    public static func number(_ row: JSON, _ name: String, max: Double, min: Double = 0) throws -> Double {
        guard !isFlag(row[name]), let value = (row[name] as? NSNumber)?.doubleValue,
              value >= min, value <= max else { throw OnlineError.invalid(name) }
        return value
    }

    public static func integer(_ row: JSON, _ name: String, max: Double) throws -> Int {
        let value = try number(row, name, max: max)
        guard value == value.rounded() else { throw OnlineError.invalid(name) }
        return Int(value)
    }

    static func has(_ row: JSON, _ name: String) -> Bool { row[name] != nil && !(row[name] is NSNull) }

    static func rows(_ value: Any?, _ name: String, max: Int = maxItems) throws -> [JSON] {
        guard let rows = value as? [JSON], rows.count <= max else { throw OnlineError.invalid(name) }
        return rows
    }

    static func strings(_ value: Any?, _ name: String, max: Int = maxItems) throws -> [String] {
        guard let list = value as? [String], list.count <= max else { throw OnlineError.invalid(name) }
        return list
    }

    // MARK: Names and ids

    public static func query(_ value: Any?) throws -> String {
        let query = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !query.isEmpty, query.utf16.count <= 200, !hasControl(query) else { throw OnlineError.invalid("query") }
        return query
    }

    public static func videoId(_ value: Any?) throws -> String {
        guard let id = value as? String, matches(id, songId) else { throw OnlineError.invalid("videoId") }
        return id
    }

    public static func artistId(_ value: Any?) throws -> String {
        guard let id = value as? String, matches(id, pageId) else { throw OnlineError.invalid("artistId") }
        return id
    }

    public static func playlistId(_ value: Any?) throws -> String {
        guard let id = value as? String, matches(id, pageId) else { throw OnlineError.invalid("playlistId") }
        return id
    }

    /// An address the user pasted.
    static func url(_ value: Any?) throws -> String {
        let url = (value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard url.utf16.count <= 2048, !hasControl(url), url.lowercased().hasPrefix("https://"),
              URL(string: url)?.host != nil else { throw OnlineError.invalid("url") }
        return url
    }

    static func imported(_ name: String) -> Bool {
        matches(name, "[a-f0-9]{64}\\.[a-z0-9]{2,4}") && FileTypes.isAudio(name)
    }

    /// The opaque name of a song: never a path.
    public static func audioFile(_ value: Any?) throws -> String {
        guard let name = value as? String, matches(name, "\(songId)\\.(m4a|mp3|webm)") || imported(name) else {
            throw OnlineError.invalid("audioFile")
        }
        return name
    }

    public static func fileId(_ value: Any?) throws -> String {
        guard let id = value as? String, matches(id, "[0-9a-f]{8}-[0-9]{1,6}") else { throw OnlineError.invalid("fileId") }
        return id
    }

    static func key(_ value: Any?, _ name: String) throws -> String {
        guard let key = value as? String, matches(key, "[a-f0-9]{40}") else { throw OnlineError.invalid(name) }
        return key
    }

    public static func videoIds(_ value: Any?) throws -> [String] { try strings(value, "videoIds").map(videoId) }

    public static func collectionIds(_ value: Any?) throws -> [String] {
        try strings(value, "collectionIds").map(playlistId)
    }

    public static func entryIds(_ value: Any?) throws -> [String] {
        let ids = try strings(value, "entryIds", max: maxFiles)
        guard ids.allSatisfy({ matches($0, "[a-f0-9-]{36}") }) else { throw OnlineError.invalid("entryIds") }
        return ids
    }

    // MARK: Downloads

    public static func downloadRequests(_ value: Any?) throws -> [DownloadRequest] {
        try rows(value, "requests").map(downloadRequest)
    }

    static func downloadRequest(_ row: JSON) throws -> DownloadRequest {
        let title = try text(row, "title")
        guard !title.trimmingCharacters(in: .whitespaces).isEmpty else { throw OnlineError.invalid("title") }
        let cover = row["coverUrl"] as? String
        guard let cover else { throw OnlineError.invalid("coverUrl") }
        return DownloadRequest(
            videoId: try videoId(row["videoId"]), title: title, artist: try text(row, "artist"),
            album: try text(row, "album"), albumArtist: has(row, "albumArtist") ? try text(row, "albumArtist") : "",
            // A cover from anywhere else is never fetched, and does not stop the download.
            coverUrl: isImageUrl(cover) ? cover : "",
            duration: has(row, "duration") ? Int(try number(row, "duration", max: maxDuration)) : nil,
            allowWebm: try flag(row, "allowWebm"))
    }

    public static func collection(_ value: Any?) throws -> DownloadCollection {
        guard let row = value as? JSON else { throw OnlineError.invalid("collection") }
        guard let type = row["type"] as? String, ["ALBUM", "PLAYLIST"].contains(type) else { throw OnlineError.invalid("type") }
        guard let cover = row["coverUrl"] as? String else { throw OnlineError.invalid("coverUrl") }
        return DownloadCollection(
            collectionId: try playlistId(row["collectionId"]), type: type, name: try text(row, "name"),
            artist: try text(row, "artist"), coverUrl: isImageUrl(cover) ? cover : "",
            videoIds: try videoIds(row["videoIds"]))
    }

    public static func moveItems(_ value: Any?) throws -> [MoveItem] {
        try rows(value, "items").map {
            MoveItem(audioFile: try audioFile($0["audioFile"]), title: try text($0, "title"),
                     artist: try text($0, "artist"), album: try text($0, "album"))
        }
    }

    // MARK: Player

    public static func items(_ value: Any?) throws -> [QueueItem] {
        var ids = Set<String>()
        return try rows(value, "items", max: maxFiles).map { row in
            let itemId = try id(row, "itemId")
            guard ids.insert(itemId).inserted else { throw OnlineError.invalid("itemId") }
            return QueueItem(itemId: itemId, trackId: try id(row, "trackId"), audioFile: try audioFile(row["audioFile"]),
                             title: try text(row, "title"), artist: try text(row, "artist"), album: try text(row, "album"),
                             duration: try number(row, "duration", max: maxDuration))
        }
    }

    public static func index(_ row: JSON, size: Int) throws -> Int {
        let index = try number(row, "index", max: Double(size), min: -1)
        if size == 0 && index == -1 { return -1 }
        guard index == index.rounded(), index >= 0, Int(index) < size else { throw OnlineError.invalid("index") }
        return Int(index)
    }

    /// Seconds.
    public static func position(_ row: JSON) throws -> Double { try number(row, "position", max: maxDuration) }

    public static func options(_ row: JSON) throws -> PlayerOptions {
        var options = PlayerOptions()
        if row["volume"] != nil { options.volume = try number(row, "volume", max: 1) }
        if row["shuffle"] != nil { options.shuffle = try flag(row, "shuffle") }
        if row["verse"] != nil { options.verse = try flag(row, "verse") }
        if row["guitar"] != nil { options.guitar = try flag(row, "guitar") }
        if row["pitch"] != nil {
            let pitch = try number(row, "pitch", max: maxPitch, min: -maxPitch)
            guard pitch == pitch.rounded() else { throw OnlineError.invalid("pitch") }
            options.pitch = Int(pitch)
        }
        if let mode = row["repeat"] {
            guard let mode = (mode as? String).flatMap(Repeat.init) else { throw OnlineError.invalid("repeat") }
            options.repeats = mode
        }
        if let gains = row["equalizer"] {
            guard let gains = gains as? [NSNumber], gains.count == 8,
                  gains.allSatisfy({ abs($0.doubleValue) <= 12 }) else { throw OnlineError.invalid("equalizer") }
            options.equalizer = gains.map(\.doubleValue)
        }
        if let sleep = row["sleep"] {
            if sleep is NSNull { options.sleep = .off }
            else if sleep as? String == "end" { options.sleep = .end }
            else { options.sleep = .at(Double(try integer(row, "sleep", max: maxInteger))) }
        }
        return options
    }

    public static func base64(_ value: Any?, _ name: String, limit: Int) throws -> Data {
        guard let raw = value as? String, raw.utf8.count <= (limit + 2) / 3 * 4,
              let data = Data(base64Encoded: raw), data.count <= limit, data.base64EncodedString() == raw else {
            throw OnlineError.invalid(name)
        }
        return data
    }

    // MARK: Addresses

    /// The server of an https address on port 443 without user or password; nil for anything else.
    static func httpsHost(_ value: String) -> String? {
        guard let url = URL(string: value), let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              parts.scheme?.lowercased() == "https", parts.user == nil, parts.password == nil,
              parts.port == nil || parts.port == 443, let host = parts.host?.lowercased(),
              url.host?.lowercased() == host, matches(host, "[a-z0-9.-]+") else { return nil }
        return host
    }

    /// A server with a public name: not an IP, not this device or its network.
    static func isPublicUrl(_ value: String) -> Bool {
        guard let host = httpsHost(value) else { return false }
        return matches(host, "([a-z0-9]([a-z0-9-]*[a-z0-9])?\\.)+[a-z][a-z0-9-]*[a-z0-9]")
            && !host.hasSuffix(".local") && !host.hasSuffix(".internal")
    }

    static func isImageUrl(_ value: String) -> Bool { value.utf8.count <= 2048 && isPublicUrl(value) }

    static func isLyricsUrl(_ value: String) -> Bool { httpsHost(value) == "lrclib.net" }
}

/// The files the app plays, by extension.
public enum FileTypes {
    private static let types = [
        "mp3": "audio/mpeg", "m4a": "audio/mp4", "aac": "audio/aac", "ogg": "audio/ogg", "oga": "audio/ogg",
        "opus": "audio/ogg", "flac": "audio/flac", "wav": "audio/wav", "webm": "audio/webm", "lrc": "text/plain",
    ]

    static func ext(_ name: String) -> String {
        guard let dot = name.lastIndex(of: ".") else { return "" }
        return name[name.index(after: dot)...].lowercased()
    }

    static func isWanted(_ name: String) -> Bool { !name.hasPrefix(".") && types[ext(name)] != nil }
    static func isAudio(_ name: String) -> Bool { isWanted(name) && ext(name) != "lrc" }
    public static func mimeType(_ name: String) -> String { types[ext(name)] ?? "application/octet-stream" }
}

/// Lower case, without accents or punctuation, for comparing names.
func plain(_ text: String) -> String {
    text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en"))
        .lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted)
        .filter { !$0.isEmpty }.joined(separator: " ")
}
