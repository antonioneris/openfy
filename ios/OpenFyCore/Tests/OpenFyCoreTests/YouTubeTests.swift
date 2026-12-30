import XCTest
@testable import OpenFyCore

/// Rows shaped like YouTube Music's, with made-up names.
enum Rows {
    static let artist = "UC" + String(repeating: "a", count: 22)
    static let album = "OLAK5uy_" + String(repeating: "b", count: 33)
    static let playlist = "PL" + String(repeating: "c", count: 32)

    static func run(_ text: String, _ id: String? = nil) -> JSON {
        id.map { ["text": text, "navigationEndpoint": ["browseEndpoint": ["browseId": $0]]] } ?? ["text": text]
    }

    static func row(_ columns: [[JSON]], fixed: String? = nil, extra: JSON = [:]) -> JSON {
        var row: JSON = [
            "flexColumns": columns.map { ["musicResponsiveListItemFlexColumnRenderer": ["text": ["runs": $0]]] },
            "thumbnail": ["musicThumbnailRenderer": ["thumbnail": ["thumbnails": [
                ["url": "https://lh3.googleusercontent.com/big", "width": 120, "height": 120],
                ["url": "https://lh3.googleusercontent.com/small", "width": 60, "height": 60],
                ["url": "https://evil.com/x", "width": 1, "height": 1],
            ]]]],
        ]
        if let fixed { row["fixedColumns"] = [["musicResponsiveListItemFixedColumnRenderer": ["text": ["runs": [run(fixed)]]]]] }
        return ["musicResponsiveListItemRenderer": row.merging(extra) { $1 }]
    }

    static func song(_ id: String, _ name: String = "Song", fixed: String? = nil) -> JSON {
        let last = fixed == nil ? [run(" • "), run("3:37")] : []
        return row([[run(name)], [run("Band", artist), run(" • "), run("Record", "MPREb_x")] + last], fixed: fixed,
                   extra: ["playlistItemData": ["videoId": id]])
    }

    static func collection(_ id: String, _ kind: String) -> JSON {
        row([[run("Record")], kind == "Album" ? [run("Album"), run(" • "), run("Band", artist), run(" • "), run("2003")]
                : [run("Someone", artist), run(" • "), run("1M views")]],
            extra: ["overlay": ["musicPlayButtonRenderer": ["playNavigationEndpoint": ["watchPlaylistEndpoint": ["playlistId": id]]]],
                    "navigationEndpoint": ["browseEndpoint": ["browseId": kind == "Album" ? "MPREb_x" : "VL\(id)"]]])
    }

    static func artistRow() -> JSON {
        row([[run("Band")], [run("Artist"), run(" • "), run("1M monthly audience")]], extra: ["navigationEndpoint": ["browseEndpoint": ["browseId": artist]]])
    }

    static func results(_ rows: [JSON]) -> JSON { ["contents": ["tabs": [["musicShelfRenderer": ["contents": rows]]]]] }
}

final class YouTubeTests: XCTestCase {
    private func body(_ request: URLRequest) -> JSON { try! JSONSerialization.jsonObject(with: request.httpBody!) as! JSON }

    private func player(_ formats: [JSON], status: JSON = ["status": "OK"], id: String = "5qZQEq_C3vc") -> JSON {
        ["playabilityStatus": status, "videoDetails": ["videoId": id, "lengthSeconds": "187"], "streamingData": ["adaptiveFormats": formats]]
    }

    private let m4a: JSON = ["itag": 140, "mimeType": "audio/mp4; codecs=\"mp4a.40.2\"", "url": "https://r.googlevideo.com/a",
                             "bitrate": 130_000, "contentLength": "3000000"]

    func testSearchReadsTheFourSections() async throws {
        let http = FakeHTTP { [self] in
            let params = body($0)["params"] as! String
            if params.contains("RAAGAAg") { return FakeHTTP.json(Rows.results([Rows.song("5qZQEq_C3vc")])) }
            if params.contains("BAAGAEg") { return FakeHTTP.json(Rows.results([Rows.collection(Rows.album, "Album")])) }
            if params.contains("ACgB") { return FakeHTTP.json(Rows.results([Rows.collection(Rows.playlist, "Playlist"), Rows.collection("RDCLAK5uy_mix", "Playlist")])) }
            return FakeHTTP.json(Rows.results([Rows.artistRow()]))
        }
        let answer = try await YouTube(http: http).search(" band ")
        let song = (answer["songs"] as! [JSON])[0]
        XCTAssertEqual(song["name"] as? String, "Song")
        XCTAssertEqual(song["duration"] as? Int, 217)
        XCTAssertEqual((song["artist"] as! JSON)["artistId"] as? String, Rows.artist)
        XCTAssertEqual((song["thumbnails"] as! [JSON]).map { $0["width"] as! Int }, [60, 120])
        let album = (answer["albums"] as! [JSON])[0]
        XCTAssertEqual(album["playlistId"] as? String, Rows.album)
        XCTAssertEqual((album["artist"] as! JSON)["name"] as? String, "Band")
        XCTAssertEqual((answer["playlists"] as! [JSON]).map { $0["playlistId"] as! String }, [Rows.playlist])
        XCTAssertEqual((answer["artists"] as! [JSON])[0]["artistId"] as? String, Rows.artist)
        XCTAssertEqual(answer["failed"] as? [String], [])
        XCTAssertTrue(http.requests.allSatisfy { $0.value(forHTTPHeaderField: "Cookie") == nil && $0.url!.host == "music.youtube.com" })
    }

    func testOneSectionMayFail() async throws {
        let http = FakeHTTP { [self] in
            if (body($0)["params"] as! String).contains("RAAGAAg") { return FakeHTTP.json(Rows.results([Rows.song("5qZQEq_C3vc")])) }
            return (429, [:], Data())
        }
        let answer = try await YouTube(http: http).search("x")
        XCTAssertEqual(answer["failed"] as? [String], ["artists", "albums", "playlists"])
        http.answer = { _ in (429, [:], Data()) }
        await assertCode(.rateLimited) { try await YouTube(http: http).search("x") }
        // Rows that cannot be read are a change on their side, not an empty answer.
        http.answer = { _ in FakeHTTP.json(Rows.results([Rows.row([[Rows.run("x")]])])) }
        let changed = try await YouTube(http: http).search("x")
        XCTAssertEqual(changed["failed"] as? [String], ["songs", "artists", "albums"])
    }

    func testAlbumTakesItsNameFromTheSongs() async throws {
        let rows = [Rows.song("aaaaaaaaaaa", "One", fixed: "3:00"), Rows.song("bbbbbbbbbbb", "Two", fixed: "1:02:03"), Rows.song("aaaaaaaaaaa", fixed: "3:00")]
        let http = FakeHTTP { _ in FakeHTTP.json(["contents": ["musicPlaylistShelfRenderer": ["contents": rows]]]) }
        let page = try await YouTube(http: http).collection(Rows.album)
        XCTAssertEqual(page["type"] as? String, "ALBUM")
        XCTAssertEqual(page["name"] as? String, "Record")
        XCTAssertEqual((page["artist"] as! JSON)["name"] as? String, "Band")
        XCTAssertEqual((page["tracks"] as! [JSON]).map { $0["duration"] as! Int }, [180, 3723])
        XCTAssertEqual(page["skipped"] as? Int, 1)
    }

    func testPlaylistReadsEveryPage() async throws {
        let http = FakeHTTP { [self] request in
            if body(request)["continuation"] as? String == "more" {
                return FakeHTTP.json(["continuationContents": ["musicPlaylistShelfContinuation": ["contents": [Rows.song("bbbbbbbbbbb", fixed: "3:00")]]]])
            }
            return FakeHTTP.json(["contents": [
                "header": ["musicResponsiveHeaderRenderer": ["title": ["runs": [Rows.run("Mine")]], "straplineTextOne": ["runs": [Rows.run("Someone", Rows.artist)]]]],
                "musicPlaylistShelfRenderer": ["contents": [Rows.song("aaaaaaaaaaa", fixed: "3:00")], "continuations": [["nextContinuationData": ["continuation": "more"]]]],
            ] as JSON])
        }
        let page = try await YouTube(http: http).collection(Rows.playlist)
        XCTAssertEqual(page["name"] as? String, "Mine")
        XCTAssertEqual((page["artist"] as! JSON)["name"] as? String, "Someone")
        XCTAssertEqual((page["tracks"] as! [JSON]).count, 2)
        let short = try await YouTube(http: http).collection(Rows.playlist, limit: 1)
        XCTAssertEqual(short["truncated"] as? Bool, true)
    }

    func testArtistKeepsOnlyTheirOwnMusic() async throws {
        let http = FakeHTTP { [self] request in
            guard let params = body(request)["params"] as? String else {
                return FakeHTTP.json(["header": ["musicImmersiveHeaderRenderer": ["title": ["runs": [Rows.run("Band")]]]]])
            }
            if params.contains("RAAGAAg") {
                let other = Rows.row([[Rows.run("Cover")], [Rows.run("Other", "UC" + String(repeating: "z", count: 22))]], extra: ["playlistItemData": ["videoId": "ccccccccccc"]])
                return FakeHTTP.json(Rows.results([Rows.song("5qZQEq_C3vc"), other]))
            }
            return FakeHTTP.json(Rows.results([Rows.collection(Rows.album, "Album")]))
        }
        let page = try await YouTube(http: http).artist(Rows.artist)
        XCTAssertEqual(page["name"] as? String, "Band")
        XCTAssertEqual((page["songs"] as! [JSON]).count, 1)
        XCTAssertEqual((page["albums"] as! [JSON]).count, 1)
    }

    func testAudio() throws {
        let webm: JSON = ["itag": 251, "mimeType": "audio/webm; codecs=\"opus\"", "url": "https://r.googlevideo.com/b", "bitrate": 160_000]
        let dubbed = m4a.merging(["url": "https://r.googlevideo.com/dub", "audioTrack": ["displayName": "Spanish", "audioIsDefault": false]]) { $1 }
        let found = try YouTube.audio(in: player([webm, dubbed, m4a]), videoId: "5qZQEq_C3vc")
        XCTAssertEqual(try found.best().url, "https://r.googlevideo.com/a")
        XCTAssertEqual(found.duration, 187)
        assertCode(.unsupportedFormat) { try YouTube.audio(in: self.player([webm]), videoId: "5qZQEq_C3vc").best() }
        assertCode(.extractorOutdated) { try YouTube.audio(in: self.player([]), videoId: "5qZQEq_C3vc").best() }
        assertCode(.extractorOutdated) { try YouTube.audio(in: self.player([self.m4a], id: "other"), videoId: "5qZQEq_C3vc") }
        assertCode(.unavailable) { try YouTube.audio(in: self.player([], status: ["status": "UNPLAYABLE"]), videoId: "5qZQEq_C3vc") }
        // Never worked around: it waits like any other limit.
        assertCode(.rateLimited) {
            try YouTube.audio(in: self.player([], status: ["status": "LOGIN_REQUIRED", "reason": "Sign in to confirm you’re not a bot"]), videoId: "5qZQEq_C3vc")
        }
        // Protected audio is never used.
        assertCode(.unsupportedFormat) { try YouTube.audio(in: self.player([self.m4a.merging(["drmFamilies": ["FAIRPLAY"]]) { $1 }]), videoId: "5qZQEq_C3vc").best() }
    }

    func testTheVisitorIdIsAskedOnce() async throws {
        let http = FakeHTTP { [self] in
            $0.url!.path.hasSuffix("visitor_id") ? FakeHTTP.json(["responseContext": ["visitorData": "anon"]]) : FakeHTTP.json(player([m4a]))
        }
        let youtube = YouTube(http: http)
        _ = try await youtube.resolveAudio("5qZQEq_C3vc")
        _ = try await youtube.resolveAudio("5qZQEq_C3vc")
        XCTAssertEqual(http.requests.filter { $0.url!.path.hasSuffix("visitor_id") }.count, 1)
        let client = (body(http.requests.last!)["context"] as! JSON)["client"] as! JSON
        XCTAssertEqual(client["visitorData"] as? String, "anon")
    }
}
