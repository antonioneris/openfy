import XCTest
@testable import OpenFyCore

private let runtime = (1...5).reduce(URL(fileURLWithPath: #filePath)) { url, _ in url.deletingLastPathComponent() }
    .appendingPathComponent("public/plugin-runtime.js")

private let songs = """
  async search(args, ctx) {
    const [a, b] = await Promise.all(['a', 'b'].map(name => ctx.fetch('https://api.example.com/' + name)));
    return { songs: [{ id: 's1', title: a.text + b.text, artist: 'x' }], artists: [], albums: [], playlists: [] };
  },
"""

final class PluginTests: TemporaryTests {
    private func package(_ handlers: String, id: String = "test.plugin", version: String = "1.0.0",
                         capabilities: [String] = ["search"], hosts: [String] = ["api.example.com"]) -> String {
        let manifest: JSON = [
            "id": id, "name": "Test", "version": version, "apiVersion": 1, "capabilities": capabilities, "hosts": hosts,
            "updateUrl": "https://updates.example.org/p",
            "settings": [["key": "token", "label": "Token", "secret": true], ["key": "region", "label": "Region"]],
        ]
        let value: JSON = ["manifest": manifest, "code": "openfy.plugin({\(handlers)});"]
        return String(decoding: try! JSONSerialization.data(withJSONObject: value, options: .sortedKeys), as: UTF8.self)
    }

    private func plugins(_ http: HTTP = FakeHTTP { _ in (200, [:], Data("ok".utf8)) }, timeout: TimeInterval = 20) -> Plugins {
        Plugins(path("plugins"), runtime: runtime, http: http, timeout: timeout)
    }

    @discardableResult
    private func install(_ plugins: Plugins, _ text: String) async throws -> JSON {
        let preview = try await plugins.preview(["data": text])["preview"] as! JSON
        return try plugins.install(preview["token"])
    }

    private func rows(_ list: JSON) -> [JSON] { list["plugins"] as! [JSON] }

    private func title(_ found: JSON) -> String? { (found["songs"] as? [JSON])?.first?["name"] as? String }

    /// A search plugin whose song title is what `expression` gives.
    private func probe(_ expression: String) -> String {
        package("""
          async search(args, ctx) {
            let title;
            try { title = String(await (async () => \(expression))()); } catch (e) { title = e.code + ' ' + e.message; }
            return { songs: [{ id: 's1', title }] };
          }
        """)
    }

    func testSearchAsksTwiceAtOnce() async throws {
        let both = NSLock()
        var waiting = 0
        let http = FakeHTTP { request in
            both.withLock { waiting += 1 }
            // Neither is answered until the other one arrived.
            for _ in 0..<500 where both.withLock({ waiting }) < 2 { try await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertEqual(both.withLock { waiting }, 2)
            return (200, [:], Data(request.url!.lastPathComponent.utf8))
        }
        let plugins = plugins(http)
        try await install(plugins, package(songs))
        let found = try await plugins.search("x")
        XCTAssertEqual(title(found), "ab")
        XCTAssertEqual(http.requests.count, 2)
    }

    func testServersOutsideTheListAreNotReached() async throws {
        let http = FakeHTTP { _ in (200, [:], Data()) }
        let plugins = plugins(http)
        try await install(plugins, probe("(await ctx.fetch('https://evil.com/a')).text"))
        let found = try await plugins.search("x")
        XCTAssertEqual(title(found), "INVALID_INPUT host not allowed: evil.com")
        XCTAssertEqual(http.requests, [])
    }

    func testARedirectOutsideTheListIsRefused() async throws {
        let http = FakeHTTP { _ in (302, ["Location": "https://evil.com/a"], Data()) }
        let plugins = plugins(http)
        try await install(plugins, probe("(await ctx.fetch('https://api.example.com/a')).text"))
        let found = try await plugins.search("x")
        XCTAssertEqual(title(found), "INVALID_INPUT host not allowed: evil.com")
        XCTAssertEqual(http.requests.map { $0.url!.host }, ["api.example.com"])
    }

    func testForbiddenHeadersAreDropped() async throws {
        let http = FakeHTTP { _ in (200, ["Set-Cookie": "a=1", "X-Kind": "k"], Data()) }
        let plugins = plugins(http)
        try await install(plugins, probe("""
        Object.keys((await ctx.fetch({ url: 'https://api.example.com/a', body: 'b', headers: {
          Cookie: 'c', Host: 'h', 'Proxy-A': 'p', 'Sec-B': 's', 'Origin-Trial': 't', 'X-Line': 'a\\r\\nb', 'bad name': 'n', 'X-Ok': 'yes' } })).headers).sort()
        """))
        let found = try await plugins.search("x")
        XCTAssertFalse(title(found)!.contains("set-cookie"))
        XCTAssertTrue(title(found)!.contains("x-kind"))
        let sent = http.requests[0]
        XCTAssertEqual(sent.httpMethod, "POST")
        XCTAssertEqual(sent.value(forHTTPHeaderField: "X-Ok"), "yes")
        for name in ["Cookie", "Host", "Proxy-A", "Sec-B", "Origin-Trial", "X-Line", "bad name"] {
            XCTAssertNil(sent.value(forHTTPHeaderField: name), name)
        }
    }

    func testThePluginSaysWhatWentWrong() async throws {
        let plugins = plugins()
        try await install(plugins, package("async search() { throw openfy.error('RATE_LIMITED', 'slow down'); }"))
        do {
            _ = try await plugins.search("x")
            XCTFail("did not fail")
        } catch {
            XCTAssertEqual((error as? OnlineError)?.code, .rateLimited, "\(error)")
            XCTAssertEqual((error as? OnlineError)?.data.detail, "slow down")
        }
    }

    func testAnEndlessLoopFailsAndTheNextCallWorks() async throws {
        let plugins = plugins(timeout: 1)
        try await install(plugins, package("""
          async search(args) { if (args.query === 'loop') for (;;) {} return { songs: [{ id: 's1', title: 'fine' }] }; }
        """))
        await assertCode(.interrupted) { try await plugins.search("loop") }
        let found = try await plugins.search("x")
        XCTAssertEqual(title(found), "fine")
    }

    func testThePluginSeesNoNetworkOfItsOwn() async throws {
        let plugins = plugins()
        try await install(plugins, probe("[typeof fetch, typeof XMLHttpRequest, typeof WebSocket]"))
        let found = try await plugins.search("x")
        XCTAssertEqual(title(found), "undefined,undefined,undefined")
    }

    func testPreviewInstallAndUpdate() async throws {
        var published = package(songs, version: "1.0.0")
        let http = FakeHTTP { _ in (200, [:], Data(published.utf8)) }
        let plugins = plugins(http)
        var changes = 0
        plugins.onChange = { changes += 1 }

        let first = try await plugins.preview(["url": "https://updates.example.org/p"])["preview"] as! JSON
        XCTAssertTrue(first["installedVersion"] is NSNull)
        XCTAssertEqual(first["newHosts"] as? [String], [])
        assertCode(.invalidInput) { try plugins.install("other") }
        var list = try plugins.install(first["token"])
        assertCode(.invalidInput) { try plugins.install(first["token"]) }
        XCTAssertEqual(rows(list)[0]["enabled"] as? Bool, true)

        list = try plugins.setSettings("test.plugin", ["token": "secret-value", "region": "BR"])
        XCTAssertEqual(rows(list)[0]["values"] as? [String: String], ["token": "", "region": "BR"])
        XCTAssertEqual(rows(list)[0]["filled"] as? [String], ["token", "region"])
        XCTAssertFalse(String(decoding: try JSONSerialization.data(withJSONObject: list), as: UTF8.self).contains("secret-value"))
        assertCode(.invalidInput) { try plugins.setSettings("test.plugin", ["unknown": "x"]) }
        assertCode(.invalidInput) { try plugins.setSettings("test.plugin", ["region": String(repeating: "a", count: 501)]) }
        _ = try plugins.setEnabled("test.plugin", false)

        let same = try await plugins.preview(["updateOf": "test.plugin"])
        XCTAssertTrue(same["preview"] is NSNull)
        published = package(songs, id: "other.plugin", version: "2.0.0")
        await assertCode(.invalidInput) { try await plugins.preview(["updateOf": "test.plugin"]) }
        published = package(songs, version: "1.0.1", hosts: ["api.example.com", "cdn.example.com"])
        let update = try await plugins.preview(["updateOf": "test.plugin"])["preview"] as! JSON
        XCTAssertEqual(update["installedVersion"] as? String, "1.0.0")
        XCTAssertEqual(update["newHosts"] as? [String], ["cdn.example.com"])
        list = try plugins.install(update["token"])
        XCTAssertEqual(rows(list)[0]["version"] as? String, "1.0.1")
        XCTAssertEqual(rows(list)[0]["enabled"] as? Bool, false)
        XCTAssertEqual(rows(list)[0]["filled"] as? [String], ["token", "region"])
        XCTAssertEqual(changes, 4)

        XCTAssertEqual(rows(self.plugins().list()).map { $0["version"] as? String }, ["1.0.1"])
        XCTAssertEqual(rows(try plugins.remove("test.plugin")).count, 0)
        XCTAssertEqual(rows(self.plugins().list()).count, 0)
    }

    func testBadPackages() async {
        let plugins = plugins(timeout: 1)
        for text in ["nope", package("async suggest() {}"), package("async search() {}", capabilities: ["search", "audio"]),
                     package("async search( {}"), String(repeating: " ", count: 2 << 20)] {
            await assertCode(.invalidInput) { try await plugins.preview(["data": text]) }
        }
        await assertCode(.invalidInput) { try await plugins.preview(["url": "https://127.0.0.1/p"]) }
    }

    func testWithoutAPluginTheQueueWaits() async throws {
        let http = FakeHTTP { request in
            if request.url!.host == "lrclib.net" { return (404, [:], Data()) }
            return FakeHTTP.range(request, of: Data("music".utf8))
        }
        let plugins = plugins(http)
        await assertCode(.noPlugin) { try await plugins.search("x") }
        let queue = DownloadQueue(path("queue"))
        let engine = DownloadEngine(queue: queue, plugins: plugins, store: AudioStore(path("audio")), covers: path("covers"), http: http)
        try queue.enqueue([request("song-1")])
        engine.start()
        XCTAssertEqual(queue.snapshot.jobs.map(\.state), [.queued])
        XCTAssertEqual(http.requests, [])

        let done = expectation(description: "done")
        done.assertForOverFulfill = false
        engine.onActive = { if !$0 && !queue.hasQueued { done.fulfill() } }
        try await install(plugins, package("""
          async audio(args) { return { url: 'https://cdn.example.com/' + args.id, format: 'mp3', version: 7,
            headers: { 'User-Agent': 'TestAgent', Cookie: 'c', Range: 'bytes=9-' } }; }
        """, capabilities: ["audio"], hosts: ["*.example.com"]))
        await fulfillment(of: [done], timeout: 10)
        let job = queue.snapshot.jobs[0]
        XCTAssertEqual(job.state, .done, "\(String(describing: job.error))")
        XCTAssertEqual(job.result?.file, AudioFile(audioFile: "song-1.mp3", mimeType: "audio/mpeg", sizeBytes: 5))
        XCTAssertEqual(job.result?.itag, 7)
        let sent = http.requests.first { $0.url!.host == "cdn.example.com" }!
        XCTAssertEqual(sent.value(forHTTPHeaderField: "User-Agent"), "TestAgent")
        XCTAssertEqual(sent.value(forHTTPHeaderField: "Range"), "bytes=0-1048575")
        XCTAssertNil(sent.value(forHTTPHeaderField: "Cookie"))
    }

    func testTurningThePluginOffKeepsTheJob() throws {
        let queue = DownloadQueue(path("queue"))
        try queue.enqueue([request("song-1")])
        let run = queue.next()!
        queue.fail(run, OnlineError(.noPlugin))
        queue.release(run)
        XCTAssertEqual(queue.snapshot.jobs.map(\.state), [.queued])
        XCTAssertEqual(queue.snapshot.jobs[0].attempts, 0)
    }

    func testThePluginCannotAnswerTheHostsOwnCodes() async throws {
        let plugins = plugins()
        try await install(plugins, package("async search() { throw openfy.error('NO_PLUGIN', 'x'); }"))
        await assertCode(.extractorOutdated) { try await plugins.search("x") }
    }

    func testAnUpdateDropsAValueWhoseSecrecyChanged() async throws {
        let plugins = plugins()
        try await install(plugins, package(songs))
        _ = try plugins.setSettings("test.plugin", ["token": "secret-value", "region": "BR"])
        let update = package(songs, version: "2.0.0").replacingOccurrences(of: "\"secret\":true", with: "\"secret\":false")
        let list = try await install(plugins, update)
        XCTAssertEqual(rows(list)[0]["values"] as? [String: String], ["token": "", "region": "BR"])
        XCTAssertEqual(rows(list)[0]["filled"] as? [String], ["region"])
    }

    func testNewHostsAreTheOnesTheInstalledVersionCannotReach() async throws {
        let plugins = plugins()
        try await install(plugins, package(songs, hosts: ["*.a.com", "b.com"]))
        let hosts = ["*.a.com", "a.com", "x.a.com", "*.x.a.com", "b.com", "*.b.com"]
        let preview = try await plugins.preview(["data": package(songs, version: "2.0.0", hosts: hosts)])["preview"] as! JSON
        XCTAssertEqual(preview["newHosts"] as? [String], ["a.com", "*.b.com"])
    }

    func testALateCallDoesNotBringAPluginBack() async throws {
        let plugins = plugins()
        try await install(plugins, package(songs))
        let old = plugins.store.current!
        _ = try plugins.sandbox(for: old.package, turn: old.turn)
        try await install(plugins, package(songs, id: "other.plugin"))
        assertCode(.noPlugin) { try plugins.sandbox(for: old.package, turn: old.turn) }
    }

    private func audioPlugin(_ body: String, version: String = "1.0.0") -> String {
        package("async audio(args, ctx) { \(body) }", version: version, capabilities: ["audio"], hosts: ["*.example.com"])
    }

    func testTurningThePluginOffDuringACallSpendsNoAttempt() async throws {
        var plugins: Plugins!
        let http = FakeHTTP { _ in
            _ = try plugins.setEnabled("test.plugin", false)
            return (200, [:], Data())
        }
        plugins = self.plugins(http)
        try await install(plugins, audioPlugin("await ctx.fetch('https://api.example.com/a'); return { url: 'https://cdn.example.com/a', format: 'm4a' };"))
        let queue = DownloadQueue(path("queue"))
        let engine = DownloadEngine(queue: queue, plugins: plugins, store: AudioStore(path("audio")), covers: path("covers"), http: http)
        let stopped = expectation(description: "stopped")
        stopped.assertForOverFulfill = false
        engine.onActive = { if !$0 { stopped.fulfill() } }
        try queue.enqueue([request("song-1")])
        engine.start()
        await fulfillment(of: [stopped], timeout: 10)
        XCTAssertEqual(queue.snapshot.jobs.map(\.state), [.queued], "\(String(describing: queue.snapshot.jobs[0].error))")
        XCTAssertEqual(queue.snapshot.jobs[0].attempts, 0)
        XCTAssertEqual(http.requests.map { $0.url!.host }, ["api.example.com"])
    }

    func testAnUpdateDuringADownloadStartsItOver() async throws {
        let music = Data((0..<(1 << 20) + 100).map { UInt8($0 % 251) })
        let update = audioPlugin("return { url: 'https://cdn.example.com/new', format: 'm4a' };", version: "2.0.0")
        var plugins: Plugins!
        var updated = false
        let http = FakeHTTP { request in
            if request.url!.host == "lrclib.net" { return (404, [:], Data()) }
            if !updated {
                updated = true
                let preview = try await plugins.preview(["data": update])["preview"] as! JSON
                _ = try plugins.install(preview["token"])
            }
            return FakeHTTP.range(request, of: music)
        }
        plugins = self.plugins(http)
        try await install(plugins, audioPlugin("return { url: 'https://cdn.example.com/old', format: 'm4a' };"))
        let queue = DownloadQueue(path("queue"))
        let engine = DownloadEngine(queue: queue, plugins: plugins, store: AudioStore(path("audio")), covers: path("covers"), http: http)
        let done = expectation(description: "done")
        done.assertForOverFulfill = false
        engine.onActive = { if !$0 && !queue.hasQueued { done.fulfill() } }
        try queue.enqueue([request("song-1")])
        engine.start()
        await fulfillment(of: [done], timeout: 10)
        XCTAssertEqual(queue.snapshot.jobs[0].state, .done)
        XCTAssertEqual(queue.snapshot.jobs[0].attempts, 0)
        let sent = http.requests.filter { $0.url!.host == "cdn.example.com" }
        XCTAssertEqual(sent.map { "\($0.url!.lastPathComponent) \($0.value(forHTTPHeaderField: "Range")!)" },
                       ["old bytes=0-1048575", "new bytes=0-1048575", "new bytes=1048576-1048675"])
        XCTAssertEqual(try Data(contentsOf: path("audio/song-1.m4a")), music)
    }

    func testNothingStartsAfterTheDeadline() async {
        let http = FakeHTTP { _ in
            try await Task.sleep(nanoseconds: 5_000_000_000)
            return (200, [:], Data())
        }
        let requests: [JSON] = (1...20).map { ["id": $0, "url": "https://api.example.com/a", "method": "GET"] }
        _ = await PluginNet.answer(requests, http, hosts: ["api.example.com"], deadline: Date().addingTimeInterval(-1))
        XCTAssertEqual(http.requests.count, 0)
        _ = await PluginNet.answer(requests, http, hosts: ["api.example.com"], deadline: Date().addingTimeInterval(0.3))
        XCTAssertEqual(http.requests.count, PluginNet.maxParallel)
    }

    func testSystemHTTPStopsAtTheLimit() async throws {
        let http = SystemHTTP()
        http.protocols = [TenBytes.self]
        let request = URLRequest(url: URL(string: "https://api.example.com/a")!)
        let (response, data) = try await http.send(request, limit: 10)
        XCTAssertEqual(response.statusCode, 200)
        XCTAssertEqual(data, Data("0123456789".utf8))
        await assertCode(.interrupted) { try await http.send(request, limit: 9) }
    }
}

/// Ten bytes, without saying how many beforehand.
private final class TenBytes: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [:])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("0123456789".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
