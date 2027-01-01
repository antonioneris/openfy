import Foundation

struct Thumbnail: Equatable {
    var url: String
    var width: Int
    var height: Int
    var json: JSON { ["url": url, "width": width, "height": height] }
}

struct ArtistRef: Equatable {
    var id: String?
    var name: String
    var json: JSON { ["artistId": orNull(id), "name": name] }
}

struct Song: Equatable {
    var videoId: String
    var name: String
    var artist: ArtistRef
    var duration: Int?
    var thumbnails: [Thumbnail]

    var json: JSON {
        ["type": "SONG", "videoId": videoId, "name": name, "artist": artist.json, "album": NSNull(),
         "duration": orNull(duration), "thumbnails": thumbnails.map(\.json)]
    }
}

struct Listing: Equatable {
    /// "ALBUM", "PLAYLIST" or "ARTIST"; `id` is a playlist id for the first two.
    var type: String
    var id: String
    var name: String
    var artist: ArtistRef
    var thumbnails: [Thumbnail]

    var json: JSON {
        var row: JSON = ["type": type, "name": name, "thumbnails": thumbnails.map(\.json)]
        if type == "ARTIST" {
            row["artistId"] = id
        } else {
            row["playlistId"] = id
            row["artist"] = artist.json
            if type == "ALBUM" { row["albumId"] = id }
        }
        return row
    }
}

struct AudioCandidate: Equatable {
    /// Never leaves the native side.
    var url: String
    var itag: Int
    var bitrate: Int
    var contentLength: Int?
    /// False for dubbed tracks.
    var original: Bool
}

struct ResolvedAudio {
    var duration: Int?
    /// AAC in M4A only: the iPhone does not play WebM.
    var candidates: [AudioCandidate]
    /// Every audio offered, to explain a missing format.
    var offered: Int

    /// The original track first, then itag 140, then the best of the others.
    func best() throws -> AudioCandidate {
        let sorted = candidates.sorted {
            ($0.original ? 1 : 0, $0.itag == 140 ? 1 : 0, $0.bitrate) > ($1.original ? 1 : 0, $1.itag == 140 ? 1 : 0, $1.bitrate)
        }
        if let first = sorted.first { return first }
        throw OnlineError(offered == 0 ? .extractorOutdated : .unsupportedFormat, detail: "no m4a audio")
    }
}

/// Reads YouTube Music's public pages, without an account, cookies or a way around its limits.
public final class YouTube {
    /// The app for visionOS gets plain audio addresses. The other fields follow NewPipeExtractor's published constants.
    static let userAgent = "com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; GB)"
    private static let music = "https://music.youtube.com"

    private enum Filter: String {
        case songs = "Eg-KAQwIARAAGAAgACgAMABqChAEEAUQAxAKEAk%3D"
        case albums = "Eg-KAQwIABAAGAEgACgAMABqChAEEAUQAxAKEAk%3D"
        case playlists = "Eg-KAQwIABAAGAAgACgBMABqChAEEAUQAxAKEAk%3D"
        case artists = "Eg-KAQwIABAAGAAgASgAMABqChAEEAUQAxAKEAk%3D"
    }

    private let http: HTTP
    private let lock = NSLock()
    /// An anonymous id YouTube gives out; kept in memory only.
    private var visitor: (id: String, at: Date)?

    public init(http: HTTP) { self.http = http }

    // MARK: Requests

    private func post(_ address: String, _ body: JSON, _ headers: [String: String]) async throws -> JSON {
        var request = URLRequest(url: URL(string: address)!)
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        headers.forEach { request.setValue($1, forHTTPHeaderField: $0) }
        let response: HTTPURLResponse
        let data: Data
        do { (response, data) = try await http.send(request) } catch { throw OnlineError.from(error) }
        let status = response.statusCode
        switch status {
        case 200: break
        case 429: throw OnlineError(.rateLimited, ErrorData(httpStatus: status))
        case 404: throw OnlineError(.unavailable, ErrorData(httpStatus: status))
        case 500...: throw OnlineError(.interrupted, ErrorData(detail: "server error", httpStatus: status))
        default: throw OnlineError(.extractorOutdated, ErrorData(detail: "unexpected status", httpStatus: status))
        }
        guard let value = try? JSONSerialization.jsonObject(with: data) as? JSON else {
            throw OnlineError(.extractorOutdated, detail: "not JSON")
        }
        return value
    }

    private func browse(_ endpoint: String, _ body: JSON) async throws -> JSON {
        // English on purpose, as on Android: what is read below depends on the wording.
        let client: JSON = ["clientName": "WEB_REMIX", "clientVersion": "1.20260804.16.00", "hl": "en-GB", "gl": "BR"]
        return try await post("\(Self.music)/youtubei/v1/\(endpoint)?prettyPrint=false",
                              body.merging(["context": ["client": client]]) { first, _ in first },
                              ["Origin": Self.music, "Referer": "\(Self.music)/"])
    }

    private func appContext(_ visitor: String?) -> JSON {
        var client: JSON = [
            "clientName": "VISIONOS", "clientVersion": "1.04", "clientScreen": "WATCH", "platform": "MOBILE",
            "deviceMake": "Apple", "deviceModel": "RealityDevice17,1", "osName": "visionOS",
            "osVersion": "26.6.0.23O770", "hl": "en-GB", "gl": "BR", "utcOffsetMinutes": 0,
        ]
        client["visitorData"] = visitor
        return ["client": client, "request": ["internalExperimentFlags": [String](), "useSsl": true] as JSON,
                "user": ["lockedSafetyMode": false]]
    }

    private static let appHeaders = ["User-Agent": userAgent, "X-Goog-Api-Format-Version": "2"]

    private func visitorId() async throws -> String {
        let known = lock.withLock { visitor }
        if let known, Date().timeIntervalSince(known.at) < 3600 { return known.id }
        let answer = try await post("https://www.youtube.com/youtubei/v1/visitor_id?prettyPrint=false",
                                    ["context": appContext(nil)], Self.appHeaders)
        guard let id = (answer["responseContext"] as? JSON)?["visitorData"] as? String, !id.isEmpty else {
            throw OnlineError(.extractorOutdated, detail: "no visitor id")
        }
        lock.withLock { visitor = (id, Date()) }
        return id
    }

    private static func nonce(_ length: Int) -> String {
        let letters = Array("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")
        return String((0..<length).map { _ in letters.randomElement()! })
    }

    // MARK: Audio

    func resolveAudio(_ videoId: String) async throws -> ResolvedAudio {
        let address = "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&t=\(Self.nonce(12))&id=\(videoId)"
        let answer = try await post(address, [
            "context": appContext(try await visitorId()), "videoId": videoId, "cpn": Self.nonce(16),
            "contentCheckOk": true, "racyCheckOk": true,
        ], Self.appHeaders)
        return try Self.audio(in: answer, videoId: videoId)
    }

    static func audio(in answer: JSON, videoId: String) throws -> ResolvedAudio {
        let status = answer["playabilityStatus"] as? JSON
        guard let name = status?["status"] as? String else { throw OnlineError(.extractorOutdated, detail: "no status") }
        if name != "OK" {
            let reason = (status?["reason"] as? String ?? "").lowercased()
            throw OnlineError(reason.contains("a bot") ? .rateLimited : .unavailable, detail: name)
        }
        let details = answer["videoDetails"] as? JSON
        guard details?["videoId"] as? String == videoId else {
            throw OnlineError(.extractorOutdated, detail: "another video")
        }
        if details?["isLive"] as? Bool == true { throw OnlineError(.unavailable, detail: "live") }
        let formats = ((answer["streamingData"] as? JSON)?["adaptiveFormats"] as? [JSON] ?? [])
            .filter { ($0["mimeType"] as? String ?? "").hasPrefix("audio/") }
        let candidates = formats.compactMap { format -> AudioCandidate? in
            guard (format["mimeType"] as? String ?? "").hasPrefix("audio/mp4"), let url = format["url"] as? String,
                  let itag = format["itag"] as? Int, format["drmFamilies"] == nil, format["isDrc"] as? Bool != true else { return nil }
            let track = format["audioTrack"] as? JSON
            let original = track == nil || track?["audioIsDefault"] as? Bool == true ||
                (track?["displayName"] as? String ?? "").lowercased().contains("original")
            return AudioCandidate(url: url, itag: itag, bitrate: format["bitrate"] as? Int ?? 0,
                                  contentLength: (format["contentLength"] as? String).flatMap(Int.init), original: original)
        }
        return ResolvedAudio(duration: (details?["lengthSeconds"] as? String).flatMap(Int.init).flatMap { $0 > 0 ? $0 : nil },
                             candidates: candidates, offered: formats.count)
    }

    // MARK: Search

    /// The four sections at once. Fails only if all of them do.
    public func search(_ query: Any?) async throws -> JSON {
        let query = try Validation.query(query)
        async let songs = attempt { try await self.songs(query) }
        async let artists = attempt { try await self.listings(query, .artists) }
        async let albums = attempt { try await self.listings(query, .albums) }
        async let playlists = attempt { try await self.listings(query, .playlists) }
        let (first, second, third, fourth) = await (songs, artists, albums, playlists)
        var failed: [String] = []
        var problem: Error?
        func section<T>(_ name: String, _ result: Result<[T], Error>) -> [T] {
            switch result {
            case .success(let items): return items
            case .failure(let error):
                failed.append(name)
                problem = problem ?? error
                return []
            }
        }
        let answer: JSON = [
            "songs": section("songs", first).map(\.json), "artists": section("artists", second).map(\.json),
            "albums": section("albums", third).map(\.json), "playlists": section("playlists", fourth).map(\.json),
        ]
        if failed.count == 4, let problem { throw problem }
        return answer.merging(["failed": failed]) { first, _ in first }
    }

    /// Who the artist is, and the songs and albums of a search for the name that belong to them.
    public func artist(_ artistId: Any?) async throws -> JSON {
        let id = try Validation.artistId(artistId)
        let page = try await browse("browse", ["browseId": id])
        guard let header = Page.first(page["header"], ["musicImmersiveHeaderRenderer", "musicVisualHeaderRenderer", "musicHeaderRenderer"]),
              let name = Page.text(header["title"]) else {
            throw OnlineError(page["header"] == nil ? .unavailable : .extractorOutdated, detail: "no artist header")
        }
        async let songs = attempt { try await self.songs(name) }
        async let albums = attempt { try await self.listings(name, .albums) }
        let (first, second) = await (songs, albums)
        if case .failure(let error) = first, case .failure = second { throw error }
        return [
            "artistId": id, "name": name, "thumbnails": Page.thumbnails(header).map(\.json),
            "songs": ((try? first.get()) ?? []).filter { $0.artist.id == id }.map(\.json),
            "albums": ((try? second.get()) ?? []).filter { $0.artist.id == id }.map(\.json),
        ]
    }

    private func attempt<T>(_ work: () async throws -> T) async -> Result<T, Error> {
        do { return .success(try await work()) } catch { return .failure(error) }
    }

    private func results(_ query: String, _ filter: Filter) async throws -> [JSON] {
        let page = try await browse("search", ["query": query, "params": filter.rawValue])
        guard page["contents"] != nil else { throw OnlineError(.extractorOutdated, detail: "no search results") }
        return Page.all(page["contents"], "musicResponsiveListItemRenderer")
    }

    /// Rows that no longer read are a change in YouTube, not an empty search.
    private func check<T>(_ items: [T], from rows: [JSON]) throws -> [T] {
        if items.isEmpty && !rows.isEmpty { throw OnlineError(.extractorOutdated, detail: "unreadable results") }
        return items
    }

    private func songs(_ query: String) async throws -> [Song] {
        let rows = try await results(query, .songs)
        return try check(rows.compactMap(Page.song), from: rows)
    }

    private func listings(_ query: String, _ filter: Filter) async throws -> [Listing] {
        let rows = try await results(query, filter)
        let type = filter == .albums ? "ALBUM" : filter == .artists ? "ARTIST" : "PLAYLIST"
        let items = rows.compactMap { Page.listing($0, type: type) }
        // Mixes and YouTube's own lists are left out on purpose.
        return filter == .playlists ? items : try check(items, from: rows)
    }

    /// The album cover of the song, or nil when no result is surely the same one.
    func songCover(title: String, artist: String) async -> String? {
        let query = SongCover.query(title, artist)
        // The same search does not always bring the song. An error ends it: a limit is not insisted on.
        for _ in 0..<3 {
            guard !Task.isCancelled, let found = try? await songs(query) else { return nil }
            if let cover = SongCover.find(title: title, artist: artist, in: found) { return cover }
        }
        return nil
    }

    // MARK: Albums and playlists

    public func collection(_ playlistId: Any?, limit: Int = Validation.maxItems) async throws -> JSON {
        let id = try Validation.playlistId(playlistId)
        let first = try await browse("browse", ["browseId": "VL\(id)"])
        guard let shelf = Page.first(first["contents"], ["musicPlaylistShelfRenderer", "musicShelfRenderer"]) else {
            throw OnlineError(.unavailable, detail: "no list")
        }
        var tracks: [Song] = []
        var seen = Set<String>()
        var skipped = 0
        var truncated = false
        var albumNames: [String: Int] = [:]
        func add(_ rows: [JSON]) {
            for row in rows {
                guard let song = Page.song(row), !seen.contains(song.videoId) else { skipped += 1; continue }
                guard tracks.count < limit else { truncated = true; return }
                seen.insert(song.videoId)
                tracks.append(song)
                if let name = Page.album(row) { albumNames[name, default: 0] += 1 }
            }
        }
        add(Page.all(shelf["contents"], "musicResponsiveListItemRenderer"))
        var token = Page.continuation(shelf)
        var pages = 1
        while let next = token, !truncated {
            if pages >= 200 { truncated = true; break }
            try Task.checkCancellation()
            let page = try await browse("browse", ["continuation": next])
            let rows = Page.all(page, "musicResponsiveListItemRenderer")
            if rows.isEmpty { break }
            add(rows)
            token = Page.continuation(page)
            pages += 1
        }
        guard !tracks.isEmpty else { throw OnlineError(.unavailable, detail: "empty list") }

        let album = id.hasPrefix("OLAK5uy_")
        let header = Page.first(first["contents"], ["musicResponsiveHeaderRenderer"])
            ?? Page.first(first["header"], ["musicDetailHeaderRenderer", "musicEditablePlaylistDetailHeaderRenderer"])
        var name = Page.text(header?["title"]) ?? ""
        var artist = ArtistRef(id: nil, name: "")
        if album {
            // An album page here has no title of its own: it is what its songs say.
            name = albumNames.max { $0.value < $1.value }?.key ?? name
            artist = Dictionary(grouping: tracks, by: \.artist.name).max { $0.value.count < $1.value.count }?.value[0].artist ?? artist
        } else if let owner = Page.first(header, ["avatarStackViewModel"]) {
            artist = ArtistRef(id: Page.find(owner, "browseId") as? String, name: (owner["text"] as? JSON)?["content"] as? String ?? "")
        } else if let run = Page.runs(header?["straplineTextOne"] ?? header?["subtitle"]).first(where: { $0.id != nil }) {
            artist = ArtistRef(id: run.id, name: run.text)
        }
        if let owner = artist.id, !Validation.matches(owner, "UC[A-Za-z0-9_-]{22}") { artist.id = nil }
        var thumbnails = Page.thumbnails(header)
        if thumbnails.isEmpty { thumbnails = tracks[0].thumbnails }
        return ["type": album ? "ALBUM" : "PLAYLIST", "playlistId": id, "name": name, "artist": artist.json,
                "thumbnails": thumbnails.map(\.json), "tracks": tracks.map(\.json), "skipped": skipped, "truncated": truncated]
    }
}

/// Reads the pieces of YouTube Music's pages, wherever they are nested.
enum Page {
    struct Run { var text: String; var id: String? }

    static func find(_ value: Any?, _ key: String) -> Any? {
        if let row = value as? JSON {
            if let found = row[key] { return found }
            // Sorted, so that the answer does not change from one run to the next.
            for name in row.keys.sorted() { if let found = find(row[name], key) { return found } }
        } else if let list = value as? [Any] {
            for item in list { if let found = find(item, key) { return found } }
        }
        return nil
    }

    static func first(_ value: Any?, _ keys: [String]) -> JSON? {
        for key in keys { if let found = find(value, key) as? JSON { return found } }
        return nil
    }

    static func all(_ value: Any?, _ key: String) -> [JSON] {
        if let row = value as? JSON {
            if let found = row[key] as? JSON { return [found] }
            return row.keys.sorted().flatMap { all(row[$0], key) }
        }
        return (value as? [Any])?.flatMap { all($0, key) } ?? []
    }

    static func runs(_ value: Any?) -> [Run] {
        ((value as? JSON)?["runs"] as? [JSON] ?? []).map {
            let endpoint = ($0["navigationEndpoint"] as? JSON)?["browseEndpoint"] as? JSON
            return Run(text: $0["text"] as? String ?? "", id: endpoint?["browseId"] as? String)
        }
    }

    static func text(_ value: Any?) -> String? {
        let text = runs(value).map(\.text).joined()
        return text.isEmpty ? nil : text
    }

    static func thumbnails(_ value: Any?) -> [Thumbnail] {
        let list = (first(value, ["musicThumbnailRenderer"])?["thumbnail"] as? JSON)?["thumbnails"] as? [JSON] ?? []
        return list.compactMap { row in
            guard let url = row["url"] as? String, Validation.isImageUrl(url) else { return nil }
            return Thumbnail(url: url, width: row["width"] as? Int ?? 0, height: row["height"] as? Int ?? 0)
        }.sorted { $0.width * $0.height < $1.width * $1.height }
    }

    static func continuation(_ value: Any?) -> String? {
        first(value, ["continuationItemRenderer"]).flatMap { find($0, "token") as? String }
            ?? first(value, ["nextContinuationData"])?["continuation"] as? String
    }

    private static func columns(_ row: JSON, _ name: String, _ inner: String) -> [[Run]] {
        (row[name] as? [JSON] ?? []).map { runs(($0[inner] as? JSON)?["text"]) }
    }

    private static func flex(_ row: JSON) -> [[Run]] {
        columns(row, "flexColumns", "musicResponsiveListItemFlexColumnRenderer")
    }

    /// "3:37" or "1:02:03" in seconds.
    static func seconds(_ text: String) -> Int? {
        let parts = text.split(separator: ":", omittingEmptySubsequences: false)
        guard (2...3).contains(parts.count), parts.allSatisfy({ (1...2).contains($0.count) && $0.allSatisfy(\.isASCII) }) else { return nil }
        let numbers = parts.compactMap { Int($0) }
        guard numbers.count == parts.count else { return nil }
        let total = numbers.reduce(0) { $0 * 60 + $1 }
        return total > 0 ? total : nil
    }

    static func artist(_ runs: [Run]) -> ArtistRef {
        let named = runs.filter { $0.id?.hasPrefix("UC") == true }
        if let first = named.first { return ArtistRef(id: first.id, name: named.map(\.text).joined(separator: ", ")) }
        // Without a link, the name is what comes before the first separator.
        let kinds: Set<String> = ["Song", "Album", "Single", "EP", "Playlist", "Video", "Artist"]
        let loose = runs.map(\.text).first { !kinds.contains($0) && !$0.trimmingCharacters(in: .whitespaces).isEmpty && $0 != " • " }
        return ArtistRef(id: nil, name: loose ?? "")
    }

    static func song(_ row: JSON) -> Song? {
        let columns = flex(row)
        let id = (row["playlistItemData"] as? JSON)?["videoId"] as? String
        // Greyed out: removed, private or not for sale here.
        if row["musicItemRendererDisplayPolicy"] as? String == "MUSIC_ITEM_RENDERER_DISPLAY_POLICY_GREY_OUT" { return nil }
        guard let id, let videoId = try? Validation.videoId(id), columns.count >= 2,
              let name = columns[0].first?.text, !name.isEmpty else { return nil }
        let fixed = self.columns(row, "fixedColumns", "musicResponsiveListItemFixedColumnRenderer")
        let times = (fixed + [columns[1]]).flatMap { $0 }.map(\.text)
        return Song(videoId: videoId, name: name, artist: artist(columns[1]),
                    duration: times.lazy.compactMap(seconds).first, thumbnails: thumbnails(row))
    }

    /// The album named by a song of a list.
    static func album(_ row: JSON) -> String? {
        flex(row).dropFirst().flatMap { $0 }.first { $0.id?.hasPrefix("MPRE") == true }?.text
    }

    static func listing(_ row: JSON, type: String) -> Listing? {
        let columns = flex(row)
        guard columns.count >= 2, let name = columns[0].first?.text, !name.isEmpty else { return nil }
        let target = ((row["navigationEndpoint"] as? JSON)?["browseEndpoint"] as? JSON)?["browseId"] as? String
        let id: String?
        switch type {
        case "ARTIST": id = target.flatMap { try? Validation.artistId($0) }
        case "ALBUM": id = (first(row["overlay"], ["watchPlaylistEndpoint"])?["playlistId"] as? String).flatMap { Validation.isPlaylistId($0) ? $0 : nil }
        default: id = target.flatMap { $0.hasPrefix("VL") ? String($0.dropFirst(2)) : nil }.flatMap { Validation.isPlaylistId($0) ? $0 : nil }
        }
        guard let id else { return nil }
        return Listing(type: type, id: id, name: name, artist: artist(columns[1]), thumbnails: thumbnails(row))
    }
}
