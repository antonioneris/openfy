import XCTest
@testable import OpenFyCore

final class DownloaderTests: TemporaryTests {
    private let id = "5qZQEq_C3vc"
    private let file = Data((0..<2500).map { UInt8($0 % 251) })

    private func download(_ http: HTTP, resolve: @escaping () async throws -> ResolvedAudio = { audio() }, free: Int = .max) async throws -> DownloadedAudio {
        var downloader = AudioDownloader(http: http, store: AudioStore(directory), chunk: 1000)
        downloader.freeSpace = { _ in free }
        return try await downloader.download(id, resolve: resolve) { _, _ in }
    }

    private func assertNothingLeft() { XCTAssertEqual(Disk.contents(directory), []) }

    func testInPieces() async throws {
        let http = FakeHTTP { FakeHTTP.range($0, of: self.file) }
        let done = try await download(http)
        XCTAssertEqual(try Data(contentsOf: path("\(id).m4a")), file)
        XCTAssertEqual(done.file.sizeBytes, 2500)
        XCTAssertEqual(http.requests.map { $0.value(forHTTPHeaderField: "Range") }, ["bytes=0-999", "bytes=1000-1999", "bytes=2000-2499"])
    }

    func testARefusedAddressIsAskedAgainAndContinues() async throws {
        var asked = 0
        let http = FakeHTTP { request in
            if request.url!.path == "/1" && request.value(forHTTPHeaderField: "Range") != "bytes=0-999" { return (403, [:], Data()) }
            return FakeHTTP.range(request, of: self.file)
        }
        _ = try await download(http) { asked += 1; return audio("https://r.googlevideo.com/\(asked)") }
        XCTAssertEqual(try Data(contentsOf: path("\(id).m4a")), file)
        XCTAssertEqual(http.requests.last?.value(forHTTPHeaderField: "Range"), "bytes=2000-2499")
        XCTAssertEqual(asked, 2)
    }

    func testRefusedForGood() async {
        var asked = 0
        let http = FakeHTTP { _ in (403, [:], Data()) }
        await assertCode(.extractorOutdated) { try await self.download(http) { asked += 1; return audio() } }
        XCTAssertEqual(asked, 3)
        assertNothingLeft()
    }

    func testRefusedAfterTheStartIsARateLimit() async {
        var asked = 0
        let http = FakeHTTP { request in
            if request.value(forHTTPHeaderField: "Range") != "bytes=0-999" { return (403, [:], Data()) }
            return FakeHTTP.range(request, of: self.file)
        }
        do {
            _ = try await download(http) { asked += 1; return audio() }
            XCTFail("did not fail")
        } catch {
            let failure = error as? OnlineError
            XCTAssertEqual(failure?.code, .rateLimited, "\(error)")
            XCTAssertEqual(failure?.data.httpStatus, 403)
            XCTAssertEqual(failure?.data.bytes, 1000)
            XCTAssertEqual(failure?.data.totalBytes, 2500)
            XCTAssertEqual(failure?.data.attempts, 2)
        }
        XCTAssertEqual(asked, 2)
        assertNothingLeft()
    }

    func testProgressBetweenRefusalsContinues() async throws {
        var asked = 0
        let http = FakeHTTP { request in
            let range = request.value(forHTTPHeaderField: "Range")!
            if request.url!.path == "/1" && range != "bytes=0-999" { return (403, [:], Data()) }
            if request.url!.path == "/2" && range != "bytes=1000-1999" { return (403, [:], Data()) }
            return FakeHTTP.range(request, of: self.file)
        }
        _ = try await download(http) { asked += 1; return audio("https://r.googlevideo.com/\(asked)") }
        XCTAssertEqual(try Data(contentsOf: path("\(id).m4a")), file)
        XCTAssertEqual(asked, 3)
    }

    func testBadAnswers() async {
        let cases: [(ErrorCode, FakeHTTP.Answer)] = [
            (.rateLimited, (429, [:], Data())), (.interrupted, (503, [:], Data())), (.extractorOutdated, (418, [:], Data())),
            (.interrupted, (206, ["Content-Range": "bytes 5-9/2500"], Data(count: 5))),
            (.interrupted, (206, ["Content-Range": "bytes 0-999/2500"], Data(count: 3))),
            (.extractorOutdated, (302, ["Location": "https://evil.com/a"], Data())),
        ]
        for (code, answer) in cases {
            await assertCode(code) { try await self.download(FakeHTTP { _ in answer }) }
            assertNothingLeft()
        }
    }

    func testOffline() async {
        await assertCode(.offline) { try await self.download(FakeHTTP { _ in throw URLError(.notConnectedToInternet) }) }
        let http = FakeHTTP { request in
            if request.value(forHTTPHeaderField: "Range") != "bytes=0-999" { throw URLError(.networkConnectionLost) }
            return FakeHTTP.range(request, of: self.file)
        }
        await assertCode(.interrupted) { try await self.download(http) }
        assertNothingLeft()
    }

    func testNoSpaceAndWrongHost() async {
        let http = FakeHTTP { FakeHTTP.range($0, of: self.file) }
        await assertCode(.noSpace) { try await self.download(http, free: 3000) }
        await assertCode(.extractorOutdated) { try await self.download(http) { audio("https://evil.com/a") } }
        await assertCode(.interrupted) { try await self.download(http) { audio(size: 99) } }
        assertNothingLeft()
    }

    func testCoversComeLarge() async throws {
        let http = FakeHTTP { _ in (200, ["Content-Type": "image/jpeg; x"], Data([1])) }
        let covers = CoverStore(directory: path("covers"), http: http)
        let name = await covers.fetch(id, "https://yt3.googleusercontent.com/abc=w120-h120-l90-rj")
        XCTAssertEqual(name, "\(id).jpg")
        XCTAssertEqual(http.requests[0].url!.absoluteString, "https://yt3.googleusercontent.com/abc=w544-h544-l90-rj")
        XCTAssertEqual(CoverStore.large("https://i.ytimg.com/vi/x/hqdefault.jpg"), "https://i.ytimg.com/vi/x/hqdefault.jpg")
        http.answer = { _ in (200, ["Content-Type": "text/html"], Data([1])) }
        let page = await covers.fetch(id, "https://yt3.googleusercontent.com/abc")
        XCTAssertNil(page)
    }

    func testLyrics() async {
        let http = FakeHTTP { _ in FakeHTTP.json(["trackName": "Song", "artistName": "The Band", "duration": 201, "syncedLyrics": "[00:01]a", "plainLyrics": ""]) }
        let client = LyricsClient(http: http)
        let found = await client.fetch(title: "Song (Official Video)", artist: "Band", album: "A+B", duration: 200)
        XCTAssertEqual(found, Lyrics(synced: "[00:01]a", plain: nil))
        XCTAssertTrue(http.requests[0].url!.absoluteString.contains("track_name=Song&artist_name=Band&album_name=A%2BB&duration=200"))
        let wrong = await client.fetch(title: "Song", artist: "Band", album: "", duration: 300)
        XCTAssertNil(wrong)
        let other = await client.fetch(title: "Another", artist: "Band", album: "", duration: 200)
        XCTAssertNil(other)
    }
}

final class QueueTests: TemporaryTests {
    // The engine reads the clock from several threads.
    private let clockLock = NSLock()
    private var time = 1_000_000.0
    private var now: Double {
        get { clockLock.withLock { time } }
        set { clockLock.withLock { time = newValue } }
    }
    private func queue(_ parallel: Int = 4) -> DownloadQueue {
        DownloadQueue(path("queue"), parallel: parallel, clock: { self.now }, jitter: { 0 })
    }
    private func states(_ queue: DownloadQueue) -> [String] { queue.snapshot.jobs.map { "\($0.request.videoId.suffix(1))\($0.state.rawValue)" } }
    private let result = DownloadResult(file: AudioFile(audioFile: "x", mimeType: "audio/mp4", sizeBytes: 5), itag: 140, duration: 1, cover: nil, lyrics: nil)

    func testSurvivesClosing() throws {
        let first = queue()
        let collection = DownloadCollection(collectionId: Rows.playlist, type: "PLAYLIST", name: "L", artist: "", coverUrl: "", videoIds: [videoId(1)])
        try first.enqueue((1...3).map { request(videoId($0)) }, collection)
        let run = first.next()!
        XCTAssertTrue(first.complete(run, result))
        _ = first.next()
        let second = queue()
        XCTAssertEqual(states(second), ["1done", "2queued", "3queued"])
        XCTAssertEqual(second.snapshot.collections, [collection])
        XCTAssertEqual(try second.acknowledge([videoId(1), videoId(2)]), [videoId(1)])
        try second.acknowledgeCollections([Rows.playlist, "other"])
        XCTAssertEqual(states(queue()), ["2queued", "3queued"])
        XCTAssertEqual(queue().snapshot.collections, [])
    }

    func testAHalfWrittenLineIsIgnored() throws {
        let first = queue()
        try first.enqueue([request(videoId(1))])
        try first.enqueue([request(videoId(2))])
        let handle = try FileHandle(forWritingTo: path("queue"))
        try handle.seekToEnd()
        try handle.write(contentsOf: Data("{\"put\":[{\"requ".utf8))
        try handle.close()
        let second = queue()
        XCTAssertEqual(states(second), ["1queued", "2queued"])
        try second.enqueue([request(videoId(3))])
        XCTAssertEqual(states(queue()).count, 3)
    }

    func testParallelLimit() throws {
        let queue = queue(2)
        try queue.enqueue((1...4).map { request(videoId($0)) })
        let run = queue.next()!
        XCTAssertNotNil(queue.next())
        XCTAssertNil(queue.next())
        queue.parallel = 3
        XCTAssertNotNil(queue.next())
        queue.release(run)
        XCTAssertNotNil(queue.next())
        queue.parallel = 99
        XCTAssertEqual(queue.parallel, 8)
    }

    func testInterruptedWaitsLongerEachTime() throws {
        let queue = queue()
        try queue.enqueue([request(videoId(1))])
        for wait in [5_000.0, 30_000, 120_000] {
            let run = queue.next()!
            queue.fail(run, OnlineError(.interrupted))
            queue.release(run)
            XCTAssertEqual(queue.readyIn(), wait)
            XCTAssertNil(queue.next())
            now += wait
        }
        queue.fail(queue.next()!, OnlineError(.interrupted))
        XCTAssertEqual(states(queue), ["1failed"])
        try queue.enqueue([request(videoId(1))])
        XCTAssertEqual(queue.snapshot.jobs[0].attempts, 0)
    }

    func testARateLimitHoldsEverything() throws {
        let queue = queue(2)
        try queue.enqueue((1...3).map { request(videoId($0)) })
        let runs = [queue.next()!, queue.next()!]
        runs.forEach { queue.fail($0, OnlineError(.rateLimited)); queue.release($0) }
        XCTAssertNil(queue.next())
        XCTAssertEqual(queue.readyIn(), 60_000)
        // Asking again does not get around it.
        try queue.enqueue([request(videoId(1))])
        XCTAssertNil(queue.next())
        for wait in [60_000.0, 300_000, 900_000] {
            now += wait
            let run = queue.next()!
            queue.fail(run, OnlineError(.rateLimited))
            queue.release(run)
        }
        XCTAssertEqual(states(queue), ["1failed", "2failed", "3failed"])
    }

    func testOfflineAndNoSpace() throws {
        let queue = queue()
        try queue.enqueue((1...2).map { request(videoId($0)) })
        let run = queue.next()!
        queue.fail(run, OnlineError(.offline))
        queue.release(run)
        XCTAssertNil(queue.next())
        // Asking again is worth a try without waiting.
        try queue.enqueue([request(videoId(1))])
        queue.fail(queue.next()!, OnlineError(.noSpace))
        XCTAssertEqual(states(queue), ["1failed", "2failed"])
    }

    func testCancelledRunsNoLongerCount() throws {
        let queue = queue()
        try queue.enqueue([request(videoId(1)), request(videoId(2))])
        let run = queue.next()!
        XCTAssertEqual(try queue.cancel([videoId(1)]), [videoId(1)])
        XCTAssertTrue(run.isAborted)
        XCTAssertFalse(queue.complete(run, result))
        let other = queue.next()!
        queue.requeueRunning()
        queue.fail(other, OnlineError(.unknown))
        XCTAssertEqual(states(queue), ["2queued"])
    }

    func testEngineDownloadsTheQueue() async throws {
        let http = FakeHTTP { $0.url!.host == "lrclib.net" ? (404, [:], Data()) : FakeHTTP.range($0, of: Data("music".utf8)) }
        let store = AudioStore(path("audio"))
        let queue = queue(3)
        let engine = DownloadEngine(queue: queue, resolve: { _ in audio() }, store: store, covers: path("covers"), http: http)
        let done = expectation(description: "done")
        done.assertForOverFulfill = false
        engine.onActive = { if !$0 && !queue.hasQueued { done.fulfill() } }
        try queue.enqueue((1...8).map { request(videoId($0)) })
        engine.start()
        await fulfillment(of: [done], timeout: 10)
        XCTAssertTrue(queue.snapshot.jobs.allSatisfy { $0.state == .done && $0.result?.file.sizeBytes == 5 })
        XCTAssertEqual(Disk.contents(path("audio")).count, 8)
        let row = queue.snapshot.jobs[0].json(audioUri: { "file:///\($0)" }, coverUri: { $0 })
        XCTAssertTrue(JSONSerialization.isValidJSONObject(row))
    }

    private enum Search { case found, nothing, failure }

    /// Downloads one song as the app does, with the audio already on disk, and returns the searches and pictures asked for.
    /// `answers` are for the searches in order; the last one repeats.
    private func coverRequests(_ cover: String, _ answers: [Search] = [.found]) async throws -> (searches: Int, pictures: [String]) {
        let small = "https://yt3.googleusercontent.com/c=w120-h120-l90-rj"
        let row: [String: Any] = ["musicResponsiveListItemRenderer": [
            "playlistItemData": ["videoId": videoId(2)],
            "flexColumns": ["Song", "Band"].map { ["musicResponsiveListItemFlexColumnRenderer": ["text": ["runs": [["text": $0]]]]] },
            "thumbnail": ["musicThumbnailRenderer": ["thumbnail": ["thumbnails": [["url": small, "width": 120, "height": 120]]]]],
        ] as [String: Any]]
        var left = answers
        let http = FakeHTTP { request in
            switch request.url!.host {
            case "lrclib.net": return (404, [:], Data())
            case "music.youtube.com":
                switch left.count > 1 ? left.removeFirst() : left[0] {
                case .found: return FakeHTTP.json(["contents": [row]])
                case .nothing: return FakeHTTP.json(["contents": [Any]()])
                case .failure: return (500, [:], Data())
                }
            default: return (200, ["Content-Type": "image/jpeg"], Data([1]))
            }
        }
        try write("music", "audio/\(AudioStore.name(for: videoId(1)))")
        let queue = DownloadQueue(path("queue.json"))
        let engine = DownloadEngine(queue: queue, youtube: YouTube(http: http), store: AudioStore(path("audio")),
                                    covers: path("covers"), http: http)
        let done = expectation(description: "done")
        done.assertForOverFulfill = false
        engine.onActive = { if !$0 { done.fulfill() } }
        var wanted = request(videoId(1))
        wanted.coverUrl = cover
        try queue.enqueue([wanted])
        engine.start()
        await fulfillment(of: [done], timeout: 10)
        XCTAssertEqual(queue.snapshot.jobs.first?.state, .done)
        XCTAssertEqual(queue.snapshot.jobs.first?.result?.cover, "\(videoId(1)).jpg")
        return (http.requests.filter { $0.url!.host == "music.youtube.com" }.count,
                http.requests.filter { !["lrclib.net", "music.youtube.com"].contains($0.url!.host!) }.map { $0.url!.absoluteString })
    }

    private let frame = "https://i.ytimg.com/vi/x/hqdefault.jpg"
    private let albumCover = "https://yt3.googleusercontent.com/c=w544-h544-l90-rj"

    func testAVideoPictureGivesWayToTheAlbumCover() async throws {
        let found = try await coverRequests(frame)
        XCTAssertEqual(found.searches, 1)
        XCTAssertEqual(found.pictures, [albumCover])
    }

    func testTheSearchIsRepeatedWhenNothingMatches() async throws {
        let found = try await coverRequests(frame, [.nothing, .found])
        XCTAssertEqual(found.searches, 2)
        XCTAssertEqual(found.pictures, [albumCover])
    }

    func testThreeSearchesWithoutAMatchKeepThePicture() async throws {
        let found = try await coverRequests(frame, [.nothing])
        XCTAssertEqual(found.searches, 3)
        XCTAssertEqual(found.pictures, [frame])
    }

    func testAnAlbumPictureIsNotSearchedFor() async throws {
        let found = try await coverRequests("https://lh3.googleusercontent.com/a")
        XCTAssertEqual(found.searches, 0)
        XCTAssertEqual(found.pictures, ["https://lh3.googleusercontent.com/a"])
    }

    func testAFailedCoverSearchKeepsThePicture() async throws {
        let found = try await coverRequests(frame, [.failure])
        XCTAssertEqual(found.searches, 1)
        XCTAssertEqual(found.pictures, [frame])
    }

    func testEngineWaitsWhenRefusedAfterTheStart() async throws {
        let music = Data(count: (1 << 20) + 100)
        let http = FakeHTTP { request in
            if request.url!.host == "lrclib.net" { return (404, [:], Data()) }
            if !request.value(forHTTPHeaderField: "Range")!.hasPrefix("bytes=0-") { return (403, [:], Data()) }
            return FakeHTTP.range(request, of: music)
        }
        let queue = queue(3)
        let engine = DownloadEngine(queue: queue, resolve: { _ in audio() }, store: AudioStore(path("audio")), covers: path("covers"), http: http)
        let held = expectation(description: "held")
        let done = expectation(description: "done")
        held.assertForOverFulfill = false
        done.assertForOverFulfill = false
        engine.onActive = { if !$0 { (queue.hasQueued ? held : done).fulfill() } }
        try queue.enqueue((1...5).map { request(videoId($0)) })
        engine.start()
        await fulfillment(of: [held], timeout: 10)
        XCTAssertEqual(states(queue), (1...5).map { "\($0)queued" })
        XCTAssertEqual(queue.readyIn(), 60_000)

        // Nothing is running, so the server can be changed.
        http.answer = { $0.url!.host == "lrclib.net" ? (404, [:], Data()) : FakeHTTP.range($0, of: music) }
        now += 60_001
        engine.start()
        await fulfillment(of: [done], timeout: 10)
        XCTAssertEqual(states(queue), (1...5).map { "\($0)done" })
    }

    func testCancelDeletesTheFiles() async throws {
        let started = expectation(description: "started")
        let http = FakeHTTP { _ in
            started.fulfill()
            try await Task.sleep(nanoseconds: 30_000_000_000)
            return (500, [:], Data())
        }
        let queue = queue()
        let engine = DownloadEngine(queue: queue, resolve: { _ in audio() }, store: AudioStore(path("audio")), covers: path("covers"), http: http)
        let stopped = expectation(description: "stopped")
        stopped.assertForOverFulfill = false
        engine.onActive = { if !$0 { stopped.fulfill() } }
        try queue.enqueue([request(videoId(1))])
        engine.start()
        await fulfillment(of: [started], timeout: 5)
        try engine.cancel([videoId(1)])
        await fulfillment(of: [stopped], timeout: 5)
        XCTAssertEqual(Disk.contents(path("audio")), [])
        XCTAssertEqual(queue.snapshot.jobs, [])
    }
}
