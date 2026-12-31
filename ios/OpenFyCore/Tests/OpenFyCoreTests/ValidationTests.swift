import XCTest
@testable import OpenFyCore

final class ValidationTests: XCTestCase {
    func testIds() throws {
        XCTAssertEqual(try Validation.videoId("5qZQEq_C3vc"), "5qZQEq_C3vc")
        for bad in ["", String(repeating: "a", count: 49), "5qZQEq_C3vc\n", "../../etc/pw", "5qZQEq_C3v/"] {
            assertCode(.invalidInput) { try Validation.videoId(bad) }
        }
        assertCode(.invalidInput) { try Validation.videoId(12) }
        XCTAssertNoThrow(try Validation.playlistId("PL" + String(repeating: "a", count: 32)))
        XCTAssertNoThrow(try Validation.artistId(String(repeating: "b", count: 80)))
        for bad in ["", String(repeating: "a", count: 81), "PL/../x", "a.b"] {
            assertCode(.invalidInput) { try Validation.playlistId(bad) }
            assertCode(.invalidInput) { try Validation.artistId(bad) }
        }
        XCTAssertNoThrow(try Validation.url("https://music.example.com/list?id=1"))
        for bad in ["http://example.com/a", "file:///etc/passwd", "https://example.com/\u{1}", "https://example.com/" + String(repeating: "a", count: 2048), ""] {
            assertCode(.invalidInput) { try Validation.url(bad) }
        }
    }

    func testAudioNamesCannotLeaveTheFolder() throws {
        let hash = String(repeating: "a", count: 64)
        for good in ["5qZQEq_C3vc.m4a", "5qZQEq_C3vc.webm", "song.mp3", "\(hash).mp3", "\(hash).flac"] { XCTAssertEqual(try Validation.audioFile(good), good) }
        for bad in ["../5qZQEq_C3vc.m4a", "5qZQEq_C3vc.exe", "\(hash).lrc", "\(hash).mp3\n", "/etc/passwd", ""] {
            assertCode(.invalidInput) { try Validation.audioFile(bad) }
        }
    }

    func testOnlyKnownHosts() {
        let hosts = ["*.media.example.com", "api.example.com"]
        XCTAssertTrue(PluginNet.allowed("https://rr3---sn-x.media.example.com/videoplayback?a=1", hosts))
        XCTAssertTrue(PluginNet.allowed("https://api.example.com:443/a", hosts))
        for bad in ["http://r.media.example.com/a", "https://media.example.com/a", "https://media.example.com.evil.com/a",
                    "https://evilmedia.example.com/a", "https://u:p@r.media.example.com/a", "https://r.media.example.com:8443/a",
                    "https://x.api.example.com/a", "file:///etc/passwd", ""] {
            XCTAssertFalse(PluginNet.allowed(bad, hosts), bad)
        }
        XCTAssertTrue(Validation.isImageUrl("https://lh3.googleusercontent.com/x=w120"))
        XCTAssertTrue(Validation.isImageUrl("https://example.com/x.jpg"))
        for bad in ["http://example.com/x.jpg", "https://127.0.0.1/x", "https://[::1]/x", "https://localhost/x", "https://nas.local/x",
                    "https://db.internal/x", "https://u@example.com/x", "https://example.com:81/x",
                    "https://example.com/" + String(repeating: "a", count: 2048)] {
            XCTAssertFalse(Validation.isImageUrl(bad), bad)
        }
        XCTAssertFalse(Validation.isLyricsUrl("https://x.lrclib.net/api"))
    }

    func testDownloadRequest() throws {
        let row: JSON = ["videoId": "5qZQEq_C3vc", "title": "A\u{0}B", "artist": "x", "album": "y",
                         "coverUrl": "https://127.0.0.1/a.jpg", "duration": NSNull(), "allowWebm": true]
        let clean = try Validation.downloadRequests([row])[0]
        XCTAssertEqual(clean.title, "AB")
        XCTAssertEqual(clean.coverUrl, "")
        XCTAssertNil(clean.duration)
        assertCode(.invalidInput) { try Validation.downloadRequests([row.merging(["title": " "]) { $1 }]) }
        assertCode(.invalidInput) { try Validation.downloadRequests([row.merging(["allowWebm": 1]) { $1 }]) }
    }

    func testPlayerOptions() throws {
        let options = try Validation.options(["volume": 0.5, "repeat": "all", "shuffle": true, "sleep": "end", "verse": true,
                                              "equalizer": [0, 1, 2, 3, -12, 12, 0, 0]])
        XCTAssertEqual(options.volume, 0.5)
        XCTAssertEqual(options.repeats, .all)
        XCTAssertEqual(options.sleep, .end)
        XCTAssertEqual(options.verse, true)
        XCTAssertEqual(try Validation.options(["sleep": NSNull()]).sleep, .off)
        XCTAssertNil(try Validation.options([:]).sleep)
        for bad in [["volume": 2], ["equalizer": [1]], ["equalizer": [0, 0, 0, 0, 0, 0, 0, 13]], ["repeat": "x"], ["sleep": 1.5], ["verse": 1]] as [JSON] {
            assertCode(.invalidInput) { try Validation.options(bad) }
        }
    }

    func testQueue() throws {
        let row: JSON = ["itemId": "a", "trackId": "t", "audioFile": "5qZQEq_C3vc.m4a", "title": "", "artist": "", "album": "", "duration": 0]
        XCTAssertEqual(try Validation.items([row]).count, 1)
        assertCode(.invalidInput) { try Validation.items([row, row]) }
        XCTAssertEqual(try Validation.index(["index": -1], size: 0), -1)
        assertCode(.invalidInput) { try Validation.index(["index": 1], size: 1) }
        assertCode(.invalidInput) { try Validation.index(["index": -1], size: 1) }
    }

    func testErrorsNeverCarryAddresses() {
        let error = NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut,
                            userInfo: [NSLocalizedDescriptionKey: "https://r.googlevideo.com/?ip=1.2.3.4", NSURLErrorFailingURLStringErrorKey: "https://x"])
        let known = OnlineError.from(error)
        XCTAssertEqual(known.code, .interrupted)
        XCTAssertEqual(known.data.detail, "NSURLErrorDomain -1001")
        XCTAssertEqual(OnlineError.from(URLError(.notConnectedToInternet)).code, .offline)
        XCTAssertEqual(OnlineError.from(NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))).code, .noSpace)
    }
}
