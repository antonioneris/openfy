import XCTest
@testable import OpenFyCore

/// Answers requests from a closure and remembers them.
final class FakeHTTP: HTTP, @unchecked Sendable {
    typealias Answer = (status: Int, headers: [String: String], body: Data)
    private let lock = NSLock()
    private var seen: [URLRequest] = []
    var requests: [URLRequest] { lock.withLock { seen } }
    var answer: (URLRequest) async throws -> Answer

    init(_ answer: @escaping (URLRequest) async throws -> Answer) { self.answer = answer }

    func send(_ request: URLRequest) async throws -> (HTTPURLResponse, Data) {
        lock.withLock { seen.append(request) }
        let (status, headers, body) = try await answer(request)
        var all = headers
        all["Content-Length"] = "\(body.count)"
        return (HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: all)!, body)
    }

    static func json(_ value: Any) -> Answer { (200, [:], try! JSONSerialization.data(withJSONObject: value)) }

    /// The piece of `file` the request asks for.
    static func range(_ request: URLRequest, of file: Data) -> Answer {
        let ends = request.value(forHTTPHeaderField: "Range")!.dropFirst(6).split(separator: "-").map { Int($0)! }
        let last = min(ends[1], file.count - 1)
        return (206, ["Content-Range": "bytes \(ends[0])-\(last)/\(file.count)"], file[ends[0]...last])
    }
}

class TemporaryTests: XCTestCase {
    var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("openfy-\(UUID().uuidString)")
        try Disk.makeFolder(directory)
    }

    override func tearDown() { Disk.remove(directory) }

    func path(_ name: String) -> URL { directory.appendingPathComponent(name) }

    @discardableResult
    func write(_ text: String, _ name: String) throws -> URL {
        try Disk.makeFolder(path(name).deletingLastPathComponent())
        try Data(text.utf8).write(to: path(name))
        return path(name)
    }
}

func assertCode<T>(_ code: ErrorCode, file: StaticString = #filePath, line: UInt = #line, _ work: () throws -> T) {
    XCTAssertThrowsError(try work(), file: file, line: line) { XCTAssertEqual(($0 as? OnlineError)?.code, code, "\($0)", file: file, line: line) }
}

func assertCode<T>(_ code: ErrorCode, file: StaticString = #filePath, line: UInt = #line, _ work: () async throws -> T) async {
    do {
        _ = try await work()
        XCTFail("did not fail", file: file, line: line)
    } catch { XCTAssertEqual((error as? OnlineError)?.code, code, "\(error)", file: file, line: line) }
}

func videoId(_ number: Int) -> String { String(format: "video%06d", number) }

func request(_ id: String, title: String = "Song") -> DownloadRequest {
    DownloadRequest(videoId: id, title: title, artist: "Band", album: "Album", albumArtist: "", coverUrl: "", duration: 200, allowWebm: true)
}

func audio(_ url: String = "https://r1.googlevideo.com/a", size: Int? = nil, itag: Int = 140) -> ResolvedAudio {
    ResolvedAudio(duration: 200, candidates: [AudioCandidate(url: url, itag: itag, bitrate: 128, contentLength: size, original: true)], offered: 1)
}
