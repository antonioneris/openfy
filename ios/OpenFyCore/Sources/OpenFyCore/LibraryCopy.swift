import Foundation

/// The library as the page last sent it, for what goes on with the page asleep: the
/// verse being sung, the covers of the songs ahead and what plays after the queue.
public final class LibraryCopy {
    struct Track: Codable, Equatable {
        var trackId: String
        var audioFile: String
        var title: String
        var artist: String
        var album: String
        var duration: Double
        var favorite: Bool
        var playCount: Double
        var coverKey: String
        var lyricsKey: String
    }

    private struct Saved: Codable { var tracks: [Track] = []; var autoplay = true }

    private let directory: URL
    private let jobs: () -> [Job]
    private let lock = NSRecursiveLock()
    private var saved: Saved
    private var byId: [String: Track] = [:]
    /// Lyrics or covers arrived.
    public var onChange: () -> Void = {}

    public init(_ directory: URL, jobs: @escaping () -> [Job] = { [] }) {
        self.directory = directory
        self.jobs = jobs
        saved = Disk.load(Saved.self, from: directory.appendingPathComponent("library.json")) ?? Saved()
        reindex()
    }

    private func reindex() { byId = Dictionary(saved.tracks.map { ($0.trackId, $0) }) { first, _ in first } }
    private func words(_ key: String) -> URL { directory.appendingPathComponent("lyrics/\(key).lrc") }
    private func coverFile(_ key: String) -> URL { directory.appendingPathComponent("covers/\(key).jpg") }

    /// Stores what the page sent and answers with what it still has to send.
    public func save(_ value: Any?) throws -> JSON {
        guard let row = value as? JSON else { throw OnlineError.invalid("library") }
        var ids = Set<String>()
        let tracks = try Validation.rows(row["tracks"], "tracks", max: Validation.maxFiles).map { row -> Track in
            let id = try Validation.id(row, "trackId")
            guard ids.insert(id).inserted else { throw OnlineError.invalid("trackId") }
            func key(_ name: String) throws -> String {
                guard Validation.has(row, name), row[name] as? String != "" else { return "" }
                return try Validation.key(row[name], name)
            }
            return Track(trackId: id, audioFile: try Validation.audioFile(row["audioFile"]), title: try Validation.text(row, "title"),
                         artist: try Validation.text(row, "artist"), album: try Validation.text(row, "album"),
                         duration: min(try Validation.number(row, "duration", max: .greatestFiniteMagnitude), Validation.maxDuration),
                         favorite: try Validation.flag(row, "favorite"),
                         playCount: try Validation.number(row, "playCount", max: Validation.maxInteger),
                         coverKey: try key("coverKey"), lyricsKey: try key("lyricsKey"))
        }
        let next = Saved(tracks: tracks, autoplay: try Validation.flag(row, "autoplay"))
        let answer = try lock.withLock { () -> JSON in
            try Disk.save(next, to: directory.appendingPathComponent("library.json"))
            saved = next
            reindex()
            return ["missingCovers": missing(\.coverKey, coverFile), "missingLyrics": missing(\.lyricsKey, words)]
        }
        onChange()
        return answer
    }

    /// Deletes the files no song uses and lists the ones to come.
    private func missing(_ key: KeyPath<Track, String>, _ file: (String) -> URL) -> [String] {
        let wanted = Set(saved.tracks.map { $0[keyPath: key] }.filter { !$0.isEmpty })
        Disk.contents(file("x").deletingLastPathComponent())
            .filter { !wanted.contains($0.deletingPathExtension().lastPathComponent) }.forEach(Disk.remove)
        return wanted.filter { Disk.size(file($0)) == nil }.sorted()
    }

    public func saveLyrics(_ value: Any?) throws {
        let rows = try Validation.rows(value, "lyrics", max: 100).map { row -> (String, Data) in
            guard let text = row["text"] as? String, text.utf16.count <= Validation.maxLyrics else { throw OnlineError.invalid("text") }
            return (try Validation.key(row["lyricsKey"], "lyricsKey"), Data(text.utf8))
        }
        try lock.withLock {
            try Disk.makeFolder(directory.appendingPathComponent("lyrics"))
            for (key, text) in rows { try text.write(to: words(key), options: .atomic) }
        }
        onChange()
    }

    public func saveCover(_ key: Any?, _ cover: Data) throws {
        let key = try Validation.key(key, "coverKey")
        try lock.withLock {
            try Disk.makeFolder(directory.appendingPathComponent("covers"))
            try cover.write(to: coverFile(key), options: .atomic)
        }
        onChange()
    }

    /// The synced lyrics, also of a download the page has not saved yet.
    func lyrics(_ item: QueueItem) -> String? {
        lock.withLock {
            if let track = byId[item.trackId] {
                return track.lyricsKey.isEmpty ? nil : try? String(contentsOf: words(track.lyricsKey), encoding: .utf8)
            }
            return jobs().first { $0.result?.file.audioFile == item.audioFile }?.result?.lyrics?.synced
        }
    }

    func cover(_ trackId: String) -> Data? {
        lock.withLock {
            guard let key = byId[trackId]?.coverKey, !key.isEmpty else { return nil }
            return try? Data(contentsOf: coverFile(key))
        }
    }

    /// What follows when the page left nothing: the same artist first, then favorites.
    func suggest(after current: QueueItem?, recent: [String]) -> [QueueItem] {
        lock.withLock {
            guard saved.autoplay else { return [] }
            let artist = plain(current?.artist ?? "")
            let skip = Set(recent + [current?.trackId ?? ""])
            func rank(_ track: Track) -> (Int, Int, Double) {
                (!artist.isEmpty && plain(track.artist) == artist ? 1 : 0, track.favorite ? 1 : 0, track.playCount)
            }
            return saved.tracks.filter { !skip.contains($0.trackId) }.map { (rank($0), $0) }
                .sorted { $0.0 > $1.0 }.prefix(10).map { _, track in
                    QueueItem(itemId: UUID().uuidString, trackId: track.trackId, audioFile: track.audioFile, title: track.title,
                              artist: track.artist, album: track.album, duration: track.duration)
                }
        }
    }
}
