import Foundation

struct DownloadedAudio {
    var file: AudioFile
    var itag: Int
    var duration: Int?
}

/// Downloads one song in ranged requests into a partial file, renamed only when
/// complete. A refused address is asked for again, twice at most. Refused after the
/// start and again at the same byte, it is a rate limit: only waiting helps.
struct AudioDownloader {
    let http: HTTP
    let store: AudioStore
    var chunk = 1 << 20
    var freeSpace: (URL) -> Int = Disk.freeSpace

    private struct Refused: Error { let status: Int }
    private struct SizeChanged: Error {}
    static let margin = 16 * 1024 * 1024

    func download(_ videoId: String, resolve: () async throws -> ResolvedAudio,
                  progress: (Int, Int) -> Void) async throws -> DownloadedAudio {
        try Disk.makeFolder(store.directory)
        let part = store.part(for: videoId)
        defer { Disk.remove(part) }
        var facts = ErrorData(attempts: 0)
        var total: Int?
        var offset = 0
        var restarted = false
        var refusedAt: Int?
        do {
            while true {
                try Task.checkCancellation()
                facts.attempts! += 1
                let resolved = try await resolve()
                let candidate = try resolved.best()
                // Only the same stream of the same size can be continued.
                if facts.itag != candidate.itag || (total != nil && candidate.contentLength != nil && candidate.contentLength != total) {
                    Disk.remove(part)
                    total = nil
                    offset = 0
                    refusedAt = nil
                }
                facts.itag = candidate.itag
                do {
                    try await transfer(candidate, to: part, total: &total, offset: &offset, progress: progress)
                } catch let refused as Refused {
                    facts.httpStatus = refused.status
                    // The address may only have expired, so a new one is tried first.
                    if offset > 0 {
                        if offset == refusedAt || facts.attempts! >= 3 {
                            facts.detail = "audio refused after the start"
                            throw OnlineError(.rateLimited, facts)
                        }
                        refusedAt = offset
                    } else if facts.attempts! >= 3 {
                        facts.detail = "audio address refused"
                        throw OnlineError(.extractorOutdated, facts)
                    }
                    continue
                } catch is SizeChanged {
                    if restarted || facts.attempts! >= 3 { throw OnlineError(.interrupted, detail: "file size changed") }
                    restarted = true
                    Disk.remove(part)
                    total = nil
                    offset = 0
                    refusedAt = nil
                    continue
                }
                guard let total, Disk.size(part) == total else { throw OnlineError(.interrupted, detail: "incomplete file") }
                let name = AudioStore.name(for: videoId)
                try Disk.move(part, to: try store.resolve(name))
                return DownloadedAudio(file: try store.get(name), itag: candidate.itag, duration: resolved.duration)
            }
        } catch {
            if Task.isCancelled { throw OnlineError(.cancelled) }
            facts.bytes = offset
            facts.totalBytes = total
            var known = OnlineError.from(error, facts)
            known.data = ErrorData(detail: known.data.detail, httpStatus: known.data.httpStatus ?? facts.httpStatus,
                                   itag: facts.itag, bytes: offset, totalBytes: total, attempts: facts.attempts)
            throw known
        }
    }

    private func transfer(_ candidate: AudioCandidate, to part: URL, total: inout Int?, offset: inout Int,
                          progress: (Int, Int) -> Void) async throws {
        if offset == 0 { FileManager.default.createFile(atPath: part.path, contents: nil) }
        let handle = try FileHandle(forWritingTo: part)
        defer { try? handle.close() }
        try handle.seekToEnd()
        while total == nil || offset < total! {
            try Task.checkCancellation()
            let end = min(offset + chunk, total ?? .max) - 1
            let headers = ["User-Agent": YouTube.userAgent, "Accept-Encoding": "identity", "Range": "bytes=\(offset)-\(end)"]
            let (response, data) = try await http.get(candidate.url, headers: headers, allowed: Validation.isAudioUrl)
            let size = try check(response, data, offset: offset, end: end)
            if let total, size != total { throw SizeChanged() }
            if total == nil {
                if let expected = candidate.contentLength, expected != size {
                    throw OnlineError(.interrupted, detail: "size differs from the page")
                }
                guard freeSpace(store.directory) >= size + Self.margin else { throw OnlineError(.noSpace) }
                total = size
            }
            try handle.write(contentsOf: data)
            offset += data.count
            progress(offset, size)
        }
        try handle.synchronize()
    }

    /// Checks what came, and returns the size of the whole file.
    private func check(_ response: HTTPURLResponse, _ data: Data, offset: Int, end: Int) throws -> Int {
        let status = response.statusCode
        func problem(_ code: ErrorCode, _ detail: String) -> OnlineError {
            OnlineError(code, ErrorData(detail: detail, httpStatus: status))
        }
        switch status {
        case 206:
            let numbers = (response.value(forHTTPHeaderField: "Content-Range") ?? "")
                .components(separatedBy: CharacterSet.decimalDigits.inverted).filter { !$0.isEmpty }.compactMap(Int.init)
            guard numbers.count == 3, numbers[0] == offset, numbers[1] >= offset, numbers[1] <= end,
                  numbers[1] < numbers[2] else { throw problem(.interrupted, "unexpected Content-Range") }
            guard data.count == numbers[1] - numbers[0] + 1 else { throw problem(.interrupted, "response ended early") }
            return numbers[2]
        case 200:
            // The range was ignored: only useful from the beginning.
            guard offset == 0 else { throw SizeChanged() }
            guard !data.isEmpty, response.expectedContentLength == Int64(data.count) else { throw problem(.interrupted, "incomplete response") }
            return data.count
        case 403, 404, 410: throw Refused(status: status)
        case 429: throw problem(.rateLimited, "too many requests")
        case 500...: throw problem(.interrupted, "server error")
        default: throw problem(.extractorOutdated, "unexpected status")
        }
    }
}

/// Covers of downloads the page has not saved yet. No cover is never an error.
struct CoverStore {
    let directory: URL
    let http: HTTP
    private static let types = ["image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"]

    /// Search results carry small covers; the address itself says the size.
    static func large(_ address: String) -> String {
        address.replacingOccurrences(of: "=w[0-9]+-h[0-9]+", with: "=w544-h544", options: .regularExpression)
    }

    func fetch(_ videoId: String, _ address: String) async -> String? {
        guard !address.isEmpty,
              let (type, data) = await http.small(Self.large(address), limit: 5 << 20, allowed: Validation.isImageUrl),
              let ext = Self.types[type] else { return nil }
        delete(videoId)
        let name = "\(videoId).\(ext)"
        do {
            try Disk.makeFolder(directory)
            try data.write(to: file(name), options: .atomic)
            return name
        } catch { return nil }
    }

    func file(_ name: String) -> URL { directory.appendingPathComponent(name) }
    func delete(_ videoId: String) { Self.types.values.forEach { Disk.remove(file("\(videoId).\($0)")) } }
}

/// Lyrics from lrclib.net. Only the song's names and duration are sent.
struct LyricsClient {
    let http: HTTP
    private static let noise = "\\s*[(\\[].*?(official|video|audio|lyrics|lyric|clip|hd|hq|music video|music|remastered|feat|ft|version|edit).*?[\\])]"

    private struct Answer: Decodable {
        var trackName: String?
        var artistName: String?
        var duration: Double?
        var syncedLyrics: String?
        var plainLyrics: String?
    }

    private func clean(_ value: String) -> String {
        value.replacingOccurrences(of: Self.noise, with: "", options: [.regularExpression, .caseInsensitive])
            .trimmingCharacters(in: .whitespaces)
    }

    func fetch(title: String, artist: String, album: String, duration: Int?) async -> Lyrics? {
        let track = clean(title), singer = clean(artist), record = clean(album)
        guard !track.isEmpty, !singer.isEmpty else { return nil }
        // The album often differs from the one lrclib knows, so try without it too.
        for album in record.isEmpty ? [""] : [record, ""] {
            if let found = await get(track, singer, album, duration) { return found }
        }
        return nil
    }

    private func get(_ track: String, _ artist: String, _ album: String, _ duration: Int?) async -> Lyrics? {
        var parts = URLComponents(string: "https://lrclib.net/api/get")!
        parts.queryItems = [URLQueryItem(name: "track_name", value: track), URLQueryItem(name: "artist_name", value: artist)]
        if !album.isEmpty { parts.queryItems!.append(URLQueryItem(name: "album_name", value: album)) }
        if let duration, (1...3600).contains(duration) { parts.queryItems!.append(URLQueryItem(name: "duration", value: "\(duration)")) }
        // A plus would be read as a space.
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        guard let (_, data) = await http.small(parts.string!, limit: 256 * 1024, allowed: Validation.isLyricsUrl),
              let answer = try? JSONDecoder().decode(Answer.self, from: data) else { return nil }
        // The words of another recording would be wrong or out of time.
        guard same(answer.trackName, track), same(answer.artistName, artist) else { return nil }
        if let duration, let found = answer.duration, abs(found - Double(duration)) > 3 { return nil }
        func text(_ value: String?) -> String? {
            value.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        }
        let lyrics = Lyrics(synced: text(answer.syncedLyrics), plain: text(answer.plainLyrics))
        return lyrics.synced == nil && lyrics.plain == nil ? nil : lyrics
    }

    private func same(_ found: String?, _ wanted: String) -> Bool {
        guard let found else { return true }
        let (a, b) = (plain(found), plain(wanted))
        return a.isEmpty || b.isEmpty || a.contains(b) || b.contains(a)
    }
}
