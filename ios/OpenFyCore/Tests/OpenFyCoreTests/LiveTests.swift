import AVFoundation
import XCTest
@testable import OpenFyCore

/// Against the real YouTube. Only when asked: OPENFY_LIVE=1 swift test --filter LiveTests
final class LiveTests: TemporaryTests {
    override func setUpWithError() throws {
        try super.setUpWithError()
        try XCTSkipUnless(ProcessInfo.processInfo.environment["OPENFY_LIVE"] == "1", "needs the internet")
    }

    func testSearchOpenAndDownload() async throws {
        let http = SystemHTTP()
        let youtube = YouTube(http: http)
        let found = try await youtube.search("linkin park hybrid theory")
        XCTAssertEqual(found["failed"] as? [String], [])
        for section in ["songs", "artists", "albums", "playlists"] {
            let rows = found[section] as! [JSON]
            XCTAssertFalse(rows.isEmpty, section)
            print(section, rows.count, rows.first?["name"] ?? "")
        }
        for section in ["albums", "playlists"] {
            let page = try await youtube.collection((found[section] as! [JSON]).first?["playlistId"])
            let tracks = page["tracks"] as! [JSON]
            print(page["type"]!, page["name"]!, (page["artist"] as! JSON)["name"]!, tracks.count, page["skipped"]!, page["truncated"]!)
            XCTAssertTrue(tracks.allSatisfy { $0["duration"] is Int && ($0["artist"] as! JSON)["name"] as! String != "" })
            XCTAssertNotEqual(page["name"] as? String, "")
        }
        let artist = try await youtube.artist((found["artists"] as! [JSON]).first?["artistId"])
        print(artist["name"]!, (artist["songs"] as! [JSON]).count, (artist["albums"] as! [JSON]).count)
        XCTAssertFalse((artist["songs"] as! [JSON]).isEmpty)

        let store = AudioStore(path("audio"))
        for song in (found["songs"] as! [JSON]).prefix(2) {
            let id = song["videoId"] as! String
            let done = try await AudioDownloader(http: http, store: store)
                .download(id, resolve: { try await youtube.resolveAudio(id) }, progress: { _, _ in })
            let file = try AVAudioFile(forReading: try store.locate(done.file.audioFile))
            let seconds = Double(file.length) / file.processingFormat.sampleRate
            print(id, done.file.sizeBytes, seconds)
            XCTAssertEqual(seconds, Double(done.duration!), accuracy: 2)
        }
        let song = (found["songs"] as! [JSON])[0]
        let words = await LyricsClient(http: http).fetch(title: song["name"] as! String, artist: (song["artist"] as! JSON)["name"] as! String,
                                                         album: "", duration: song["duration"] as? Int)
        print("lyrics", words?.synced?.count ?? 0)
    }
}
