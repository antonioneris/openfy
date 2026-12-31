import XCTest
@testable import OpenFyCore

final class StorageTests: TemporaryTests {
    private var root: URL { path("Músicas") }

    private func setUp(picking: Bool) throws -> (MusicFolder, AudioStore) {
        let folder = MusicFolder(index: path("folder.json"), cache: path("cache"))
        try Disk.makeFolder(root)
        if picking { _ = try folder.select(root) }
        return (folder, AudioStore(path("audio"), folder: folder))
    }

    private func item(_ name: String, title: String = "Song", artist: String = "Band") -> MoveItem {
        MoveItem(audioFile: name, title: title, artist: artist, album: "Record")
    }

    func testCopiesAreCheckedAndSharedByContent() throws {
        let store = AudioStore(path("audio"))
        let copies = AudioCopies(store)
        let data = Data("some audio".utf8)
        for id in ["a", "b"] {
            try copies.begin(id, name: "x.\(id == "a" ? "mp3" : "m4a")", size: data.count)
            try copies.append(id, offset: 0, data: data.prefix(4))
            assertCode(.invalidInput) { try copies.append(id, offset: 9, data: data) }
            try copies.append(id, offset: 4, data: data.dropFirst(4))
            assertCode(.invalidInput) { try copies.finish(id, sha256: "00") }
            XCTAssertEqual(try copies.finish(id, sha256: Disk.sha256(data)).audioFile, "\(Disk.sha256(data)).mp3")
        }
        XCTAssertEqual(Disk.contents(store.imports).count, 1)
        for bad in ["../x.mp3", "x.exe", "a/b.mp3", ".mp3"] { assertCode(.invalidInput) { try copies.begin("c", name: bad, size: 1) } }
        assertCode(.invalidInput) { try copies.append("unknown", offset: 0, data: data) }
    }

    func testDownloadsMoveToTheFolder() throws {
        let (folder, store) = try setUp(picking: true)
        for (number, name) in ["aaaaaaaaaaa.m4a", "bbbbbbbbbbb.m4a"].enumerated() {
            try write("audio \(number)", "audio/\(name)")
            store.move(item(name, artist: "AC/DC"))
            XCTAssertNil(Disk.size(path("audio/\(name)")))
        }
        XCTAssertEqual(try store.locate("aaaaaaaaaaa.m4a").path.hasSuffix("AC DC/Record/Song.m4a"), true)
        XCTAssertEqual(try store.locate("bbbbbbbbbbb.m4a").lastPathComponent, "Song (2).m4a")
        // A new start finds them again through the bookmark.
        let again = MusicFolder(index: path("folder.json"), cache: path("cache"))
        XCTAssertNotNil(again.locate("aaaaaaaaaaa.m4a"))
        XCTAssertEqual((again.status()["folder"] as! JSON)["available"] as? Bool, true)
        XCTAssertGreaterThan(try store.delete("aaaaaaaaaaa.m4a"), 0)
        assertCode(.notFound) { try store.locate("aaaaaaaaaaa.m4a") }
        _ = folder
    }

    func testAChangedFileIsNotDeleted() throws {
        let (_, store) = try setUp(picking: true)
        try write("audio", "audio/aaaaaaaaaaa.m4a")
        store.move(item("aaaaaaaaaaa.m4a"))
        let file = try store.locate("aaaaaaaaaaa.m4a")
        try Data("edited by another app".utf8).write(to: file)
        XCTAssertNoThrow(try store.locate("aaaaaaaaaaa.m4a"))
        _ = try store.delete("aaaaaaaaaaa.m4a")
        XCTAssertNotNil(Disk.size(file))
    }

    func testThePlayingSongStays() throws {
        let (folder, store) = try setUp(picking: true)
        try write("audio", "audio/aaaaaaaaaaa.m4a")
        folder.pin("aaaaaaaaaaa.m4a")
        store.move(item("aaaaaaaaaaa.m4a"))
        XCTAssertNotNil(Disk.size(path("audio/aaaaaaaaaaa.m4a")))
    }

    func testPickedFiles() throws {
        let (folder, _) = try setUp(picking: false)
        try write("1", "Músicas/b.mp3")
        try write("22", "Músicas/Sub/a.lrc")
        try write("x", "Músicas/notes.txt")
        try write("x", "Músicas/.hidden/z.mp3")
        let answer = try folder.select(root)["folder"] as! JSON
        let files = answer["files"] as! [JSON]
        XCTAssertEqual(files.map { "\($0["folder"]!)/\($0["name"]!)" }, ["/b.mp3", "Sub/a.lrc"])
        let (copy, type) = try folder.read(files[1]["fileId"] as! String)
        XCTAssertEqual(try String(contentsOf: copy, encoding: .utf8), "22")
        XCTAssertEqual(type, "text/plain")
        assertCode(.invalidInput) { try folder.read("../x") }
        folder.release()
        assertCode(.notFound) { try folder.read(files[1]["fileId"] as! String) }
    }

    private let backup: JSON = [
        "version": 1,
        "tracks": [["id": "t1", "favorite": true, "playCount": 3, "lastPlayed": 5, "audioFile": "aaaaaaaaaaa.m4a", "videoId": "aaaaaaaaaaa",
                    "title": "Song", "artist": "Band", "album": "Record", "duration": 10.5],
                   ["id": "t2", "favorite": false, "playCount": 0, "lastPlayed": 0, "path": "Sub/b.mp3"]] as [JSON],
        "playlists": [["id": "p", "name": "Mix", "trackIds": ["t1", "gone"]]] as [JSON],
    ]

    func testBackupComesBackOnAnotherPhone() throws {
        let (folder, store) = try setUp(picking: true)
        try write("audio", "audio/aaaaaaaaaaa.m4a")
        store.move(item("aaaaaaaaaaa.m4a"))
        let revision = try folder.writeBackup(backup, revision: "")
        // An old revision never overwrites a newer copy.
        assertCode(.unknown) { try folder.writeBackup(self.backup, revision: "") }
        assertCode(.unknown) { try folder.writeBackup(["version": 1, "tracks": [JSON](), "playlists": [JSON]()], revision: revision) }

        let other = MusicFolder(index: path("other.json"), cache: path("cache2"))
        let answer = try other.select(root)
        XCTAssertEqual(answer["revision"] as? String, revision)
        let tracks = (answer["backup"] as! JSON)["tracks"] as! [JSON]
        XCTAssertNil(tracks[0]["missing"])
        XCTAssertNotNil(other.locate("aaaaaaaaaaa.m4a"))
        XCTAssertEqual((((answer["backup"] as! JSON)["playlists"] as! [JSON])[0]["trackIds"]) as? [String], ["t1"])
        // Its own songs are not offered as new files.
        XCTAssertEqual(((answer["folder"] as! JSON)["files"] as! [JSON]).count, 0)

        Disk.remove(try store.locate("aaaaaaaaaaa.m4a"))
        let third = MusicFolder(index: path("third.json"), cache: path("cache3"))
        let missing = ((try third.select(root)["backup"] as! JSON)["tracks"] as! [JSON])[0]
        XCTAssertEqual(missing["missing"] as? Bool, true)
    }

    func testBackupKeepsWhatAPlaylistMisses() throws {
        let song: JSON = ["id": "abc", "name": "Falta", "artist": "Grupo", "duration": NSNull(), "coverUrl": "https://img.example.com/a.jpg", "extra": 1]
        let list: JSON = ["id": "p", "name": "Mix", "trackIds": [String](), "ytPlaylistId": "PL1",
                          "sourceTracks": [song, ["id": "../x", "name": "Ruim", "artist": ""] as JSON]]
        let clean = try LibraryBackup.validate(["version": 1, "tracks": [JSON](), "playlists": [list]], fromDisk: false)
        let kept = try XCTUnwrap((clean["playlists"] as? [JSON])?.first?["sourceTracks"] as? [JSON])
        XCTAssertEqual(kept.count, 1)
        XCTAssertEqual(kept[0]["name"] as? String, "Falta")
        XCTAssertEqual(kept[0]["coverUrl"] as? String, "https://img.example.com/a.jpg")
        XCTAssertNil(kept[0]["extra"])
    }

    func testBrokenBackupIsNeverOverwritten() throws {
        try write("{broken", "Músicas/\(MusicFolder.backup)")
        let (folder, _) = try setUp(picking: true)
        XCTAssertEqual(folder.readBackup()["backupError"] as? Bool, true)
        assertCode(.unknown) { try folder.writeBackup(self.backup, revision: "") }
        for path in ["../x.mp3", "/x.mp3", "a//b", "a/./b", "a\\b"] {
            let bad: JSON = ["version": 1, "tracks": [["id": "t", "favorite": false, "playCount": 0, "lastPlayed": 0, "path": path]], "playlists": [JSON]()]
            assertCode(.invalidInput) { try LibraryBackup.validate(bad, fromDisk: false) }
        }
    }

    func testLibraryCopy() throws {
        let key = String(repeating: "a", count: 40), other = String(repeating: "b", count: 40)
        func track(_ id: String, _ artist: String, favorite: Bool = false, lyrics: String = "") -> JSON {
            ["trackId": id, "audioFile": "aaaaaaaaaaa.m4a", "title": id, "artist": artist, "album": "", "duration": 1, "favorite": favorite,
             "playCount": 0, "coverKey": key, "lyricsKey": lyrics]
        }
        let library = LibraryCopy(path("library"))
        let tracks = [track("1", "X", lyrics: other), track("2", "X"), track("3", "Y", favorite: true), track("4", "Beyoncé")]
        let answer = try library.save(["tracks": tracks, "autoplay": true])
        XCTAssertEqual(answer["missingCovers"] as? [String], [key])
        XCTAssertEqual(answer["missingLyrics"] as? [String], [other])
        try library.saveCover(key, Data([1]))
        try library.saveLyrics([["lyricsKey": other, "text": "[00:01.00]hi"]])
        XCTAssertEqual((try library.save(["tracks": tracks, "autoplay": true])["missingCovers"] as? [String]), [])
        let again = LibraryCopy(path("library"))
        let first = QueueItem(itemId: "q", trackId: "1", audioFile: "aaaaaaaaaaa.m4a", title: "", artist: "BEYONCE", album: "", duration: 1)
        XCTAssertEqual(again.lyrics(first), "[00:01.00]hi")
        XCTAssertEqual(again.cover("2"), Data([1]))
        XCTAssertEqual(again.suggest(after: first, recent: []).map(\.trackId).prefix(2), ["4", "3"])
        XCTAssertEqual(again.suggest(after: first, recent: ["4"]).first?.trackId, "3")
        _ = try again.save(["tracks": [JSON](), "autoplay": false])
        XCTAssertNil(Disk.size(path("library/covers/\(key).jpg")))
        assertCode(.invalidInput) { try again.saveCover("../x", Data([1])) }
    }
}
