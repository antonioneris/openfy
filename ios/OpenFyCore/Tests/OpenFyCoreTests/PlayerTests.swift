import AVFoundation
import XCTest
@testable import OpenFyCore

private final class FakeOutput: AudioOutput {
    var loadedFile: String?
    var playing = false
    var loads = 0
    var length = 200.0
    var position = 0.0
    var volume = 1.0
    var equalizer = [Double](repeating: 0, count: 8)
    var pitch = 0
    var loop: ClosedRange<Double>?
    var onLoop: () -> Void = {}
    var onEnd: () -> Void = {}
    var onStopped: (Bool) -> Void = { _ in }
    var onResumable: () -> Void = {}

    func load(_ file: URL, at position: Double) throws -> Double {
        loads += 1
        playing = false
        loadedFile = file.lastPathComponent
        self.position = position
        return length
    }
    func play() throws { playing = true }
    func pause() { playing = false }
    func unload() { playing = false; loadedFile = nil; position = 0 }
}

private final class FakeScreen: NowPlaying {
    var info: NowPlayingInfo?
    var onCommand: (NowPlayingCommand) -> Bool = { _ in false }
    func show(_ info: NowPlayingInfo?) { self.info = info }
}

final class PlayerTests: TemporaryTests {
    private var output: FakeOutput!
    private var screen: FakeScreen!
    private var library: LibraryCopy!
    private var log: ListeningLog!
    private var player: NativePlayer!
    private var now = 1000.0
    private var events: [(String, JSON)] = []

    override func setUpWithError() throws {
        try super.setUpWithError()
        for id in 1...4 { try write("x", "audio/\(videoId(id)).m4a") }
        library = LibraryCopy(path("library"))
        log = ListeningLog(path("listening"))
        open()
    }

    /// As when the app starts.
    private func open() {
        output = FakeOutput()
        screen = FakeScreen()
        player = NativePlayer(output: output, screen: screen, store: AudioStore(path("audio")), library: library, listening: log,
                              directory: path("player"), clock: { self.now }, shuffled: { $0.reversed() })
        player.onEvent = { self.events.append(($0, $1)) }
    }

    private func item(_ number: Int, _ suffix: String = "") -> QueueItem {
        QueueItem(itemId: "i\(number)\(suffix)", trackId: "t\(number)", audioFile: "\(videoId(number)).m4a", title: "Song \(number)", artist: "Band", album: "", duration: 200)
    }

    private func start(_ count: Int = 3, at index: Int = 0) { player.replace((1...count).map { item($0) }, index: index, position: 0, play: true) }
    private var track: String? { player.state()["trackId"] as? String }
    private var playing: Bool { player.state()["playing"] as! Bool }
    private func command(_ action: String, _ extra: JSON = [:]) throws { try player.command(extra.merging(["action": action]) { $1 }) }
    private func set(_ row: JSON) throws { player.set(try Validation.options(row)) }

    func testGoesThroughTheQueueAndStops() throws {
        start()
        XCTAssertTrue(output.playing)
        output.onEnd()
        XCTAssertEqual(track, "t2")
        output.onEnd()
        output.onEnd()
        XCTAssertEqual(track, "t3")
        XCTAssertFalse(playing)
        // Playing again starts the last song over.
        try command("play")
        XCTAssertEqual(output.position, 0)
        XCTAssertTrue(output.playing)
    }

    func testRepeat() throws {
        start(2)
        try set(["repeat": "one"])
        output.position = 200
        output.onEnd()
        XCTAssertEqual(track, "t1")
        XCTAssertEqual(output.position, 0)
        XCTAssertTrue(output.playing)
        try set(["repeat": "all"])
        output.onEnd()
        output.onEnd()
        XCTAssertEqual(track, "t1")
        try set(["shuffle": true])
        try command("next")
        try command("next")
        XCTAssertEqual(player.items.map(\.trackId), ["t2", "t1"])
        XCTAssertEqual(track, "t2")
    }

    func testPrevious() throws {
        start(at: 1)
        output.position = 10
        try command("previous")
        XCTAssertEqual(track, "t2")
        XCTAssertEqual(output.position, 0)
        try command("previous")
        XCTAssertEqual(track, "t1")
    }

    func testReplacingAroundTheSongDoesNotInterrupt() {
        start()
        output.position = 50
        let revision = player.state()["revision"] as! Int
        player.replace([item(3), item(1)], index: 1, position: 0, play: false)
        XCTAssertEqual(output.loads, 1)
        XCTAssertEqual(output.position, 50)
        XCTAssertTrue(playing)
        XCTAssertEqual(player.state()["revision"] as! Int, revision + 1)
    }

    func testUpNextThenSuggestions() throws {
        start(1)
        player.setUpNext([item(2)])
        output.onEnd()
        XCTAssertEqual(track, "t2")
        let rows = [3, 4].map { ["trackId": "t\($0)", "audioFile": "\(videoId($0)).m4a", "title": "", "artist": "Band", "album": "", "duration": 1,
                                 "favorite": $0 == 4, "playCount": 0, "coverKey": "", "lyricsKey": ""] as JSON }
        _ = try library.save(["tracks": rows, "autoplay": true])
        output.onEnd()
        XCTAssertEqual(track, "t4")
        XCTAssertTrue(output.playing)
    }

    func testAMissingFileIsReported() {
        Disk.remove(path("audio/\(videoId(1)).m4a"))
        start(1)
        XCTAssertFalse(playing)
        XCTAssertEqual(events.last?.0, "playerError")
        XCTAssertEqual(events.last?.1["code"] as? String, "NOT_FOUND")
    }

    func testComesBackPausedWhereItWas() throws {
        start(at: 1)
        try set(["repeat": "all", "volume": 0.4, "equalizer": [1, 0, 0, 0, 0, 0, 0, 0], "verse": true])
        output.position = 42
        try command("pause")
        open()
        XCTAssertEqual(track, "t2")
        XCTAssertFalse(playing)
        XCTAssertEqual(player.state()["position"] as? Double, 42)
        XCTAssertEqual(player.state()["repeat"] as? String, "all")
        XCTAssertEqual(player.state()["verse"] as? Bool, true)
        XCTAssertEqual(output.equalizer[0], 1)
        XCTAssertNil(output.loadedFile)
        try command("play")
        XCTAssertEqual(output.position, 42)
        XCTAssertEqual(output.volume, 0.4)
        player.stop()
        open()
        XCTAssertNil(track)
        XCTAssertNil(screen.info)
    }

    func testSleepTimerFadesAndStops() throws {
        start()
        try set(["volume": 0.8, "sleep": Int((now + 10) * 1000)])
        now += 7.5
        player.tick()
        XCTAssertEqual(output.volume, 0.4, accuracy: 0.001)
        now += 2.5
        player.tick()
        XCTAssertFalse(playing)
        XCTAssertEqual(output.volume, 0.8)
        XCTAssertTrue(player.state()["sleep"] is NSNull)
        try command("play")
        try set(["sleep": "end"])
        output.position = 200
        output.onEnd()
        XCTAssertEqual(track, "t1")
        XCTAssertFalse(playing)
    }

    func testCallsAndHeadphones() {
        start()
        output.onStopped(true)
        XCTAssertFalse(playing)
        output.onResumable()
        XCTAssertTrue(playing)
        output.onStopped(false)
        output.onResumable()
        XCTAssertFalse(playing)
        // Paused by the user during the call: it stays paused.
        XCTAssertTrue(screen.onCommand(.play))
        output.onStopped(true)
        XCTAssertTrue(screen.onCommand(.pause))
        output.onResumable()
        XCTAssertFalse(playing)
    }

    func testLockScreenCommands() {
        XCTAssertFalse(screen.onCommand(.play))
        start()
        XCTAssertEqual(screen.info?.title, "Song 1")
        XCTAssertTrue(screen.onCommand(.next))
        XCTAssertEqual(screen.info?.title, "Song 2")
        XCTAssertTrue(screen.onCommand(.seek(500)))
        XCTAssertEqual(output.position, 200)
        XCTAssertTrue(screen.onCommand(.toggle))
        XCTAssertEqual(screen.info?.playing, false)
    }

    func testListening() throws {
        start()
        now += 9
        try command("pause")
        now += 100
        try command("play")
        now += 5
        output.onEnd()
        XCTAssertEqual(log.json.map { $0["seconds"] as! Double }, [9, 5])
        XCTAssertEqual(log.json.map { $0["plays"] as! Int }, [0, 1])
        let again = ListeningLog(path("listening"))
        try again.acknowledge([again.json[0]["entryId"] as! String])
        XCTAssertEqual(ListeningLog(path("listening")).json.count, 1)
    }

    func testTheVerseTakesTheArtistsPlace() throws {
        let key = String(repeating: "a", count: 40)
        _ = try library.save(["tracks": [["trackId": "t1", "audioFile": "\(videoId(1)).m4a", "title": "", "artist": "Band", "album": "", "duration": 1,
                                          "favorite": false, "playCount": 0, "coverKey": "", "lyricsKey": key]], "autoplay": true])
        try library.saveLyrics([["lyricsKey": key, "text": "[00:10.00]first\n[00:20.00]second\n[00:30.00]"]])
        start()
        output.position = 12
        try set([:])
        XCTAssertEqual(screen.info?.artist, "Band")
        try set(["verse": true])
        XCTAssertEqual(screen.info?.artist, "first")
        try command("seek", ["position": 25])
        XCTAssertEqual(screen.info?.artist, "second")
        try command("seek", ["position": 35])
        XCTAssertEqual(screen.info?.artist, "Band")
        // By itself, when the time comes.
        try command("seek", ["position": 19.8])
        XCTAssertEqual(screen.info?.artist, "first")
        output.position = 20.01
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        XCTAssertEqual(screen.info?.artist, "second")
        try command("next")
        XCTAssertEqual(screen.info?.artist, "Band")
    }

    private func loop() -> JSON? { player.state()["loop"] as? JSON }

    func testOneButtonMarksTheLoop() throws {
        start()
        output.position = 10
        // Off until the guitar mode is on.
        try command("markLoop")
        XCTAssertNil(loop())
        try set(["guitar": true])
        try command("markLoop")
        XCTAssertEqual(loop()?["a"] as? Double, 10)
        XCTAssertTrue(loop()?["b"] is NSNull)
        XCTAssertNil(output.loop)
        output.position = 25
        try command("markLoop")
        XCTAssertEqual(loop()?["b"] as? Double, 25)
        XCTAssertEqual(output.loop, 10...25)
        // Kept by a seek and a pause.
        try command("seek", ["position": 12])
        try command("pause")
        try command("play")
        XCTAssertEqual(output.loop, 10...25)
        try command("markLoop")
        XCTAssertNil(loop())
        XCTAssertNil(output.loop)
    }

    func testTheLoopIsAdjustedAndEndsWithTheSong() throws {
        start()
        try set(["guitar": true])
        try command("setLoop", ["a": 30, "b": 40.5])
        XCTAssertEqual(output.loop, 30...40.5)
        XCTAssertThrowsError(try command("setLoop", ["a": 30, "b": 30.1]))
        XCTAssertThrowsError(try command("setLoop", ["a": -1]))
        XCTAssertThrowsError(try command("setLoop", ["a": "x"]))
        XCTAssertEqual(output.loop, 30...40.5)
        try command("next")
        XCTAssertNil(loop())
        XCTAssertNil(output.loop)
        // Not back with the song either.
        try command("previous")
        XCTAssertNil(loop())
        try command("setLoop", ["a": 1, "b": 2])
        try set(["guitar": false])
        XCTAssertNil(loop())
        XCTAssertNil(output.loop)
    }

    func testThePitchIsKeptAndFollowsTheGuitarMode() throws {
        start()
        try set(["pitch": 3])
        XCTAssertEqual(output.pitch, 0)
        try set(["guitar": true])
        XCTAssertEqual(output.pitch, 3)
        for wrong in [13, -13, 1.5, "3", true] as [Any] { XCTAssertThrowsError(try set(["pitch": wrong])) }
        open()
        XCTAssertEqual(output.pitch, 3)
        XCTAssertEqual(player.state()["pitch"] as? Int, 3)
        try set(["guitar": false])
        XCTAssertEqual(output.pitch, 0)
        try set(["guitar": true])
        XCTAssertEqual(output.pitch, 3)
    }

    private func fill() throws {
        func track(_ id: Int, _ favorite: Bool) -> JSON {
            ["trackId": "t\(id)", "audioFile": "\(videoId(id)).m4a", "title": "Song \(id)", "artist": "Band", "album": "",
             "duration": 200, "favorite": favorite, "playCount": 0, "lastPlayed": 0, "coverKey": ""]
        }
        _ = try library.save(["tracks": [track(1, false), track(2, true), track(3, true)], "autoplay": false,
                              "playlists": [["id": "empty", "name": "Vazia", "trackIds": [String]()],
                                            ["id": "p1", "name": "Treino", "trackIds": ["t3", "t1", "gone"]]]] as JSON)
    }

    func testWidgetButtonsStartMusicWithoutThePage() throws {
        // Nothing to play, nothing happens.
        player.perform(.toggle)
        XCTAssertNil(track)
        XCTAssertFalse(player.widget.hasSongs)
        try fill()
        var changes = 0
        player.onChange = { changes += 1 }
        player.perform(.favorites)
        XCTAssertEqual(player.items.map(\.trackId), ["t2", "t3"])
        XCTAssertTrue(output.playing)
        XCTAssertGreaterThan(changes, 0)
        player.perform(.next)
        XCTAssertEqual(player.widget.title, "Song 3")
        XCTAssertTrue(player.widget.playing)
        player.perform(.toggle)
        XCTAssertFalse(player.widget.playing)
        // Only playlists with songs, and only the songs still there.
        XCTAssertEqual(player.widget.playlists, [.init(id: "p1", name: "Treino")])
        player.perform(.playlist("p1"))
        XCTAssertEqual(player.items.map(\.trackId), ["t3", "t1"])
        player.perform(.playlist("none"))
        XCTAssertEqual(track, "t3")
        player.perform(.shuffle)
        XCTAssertEqual(player.items.map(\.trackId), ["t3", "t2", "t1"])
        // The app was closed: the last queue goes on from the widget.
        player.perform(.next)
        open()
        XCTAssertFalse(playing)
        player.perform(.toggle)
        XCTAssertEqual(track, "t2")
        XCTAssertTrue(output.playing)
    }

    func testWidgetButtonsOfTheGuitarMode() throws {
        start()
        player.perform(.mark)
        player.perform(.pitchUp)
        XCTAssertEqual(player.widget.loop, .none)
        XCTAssertEqual(player.widget.pitch, 0)
        try set(["guitar": true, "pitch": 11])
        player.perform(.pitchUp)
        player.perform(.pitchUp)
        XCTAssertEqual(player.widget.pitch, 12)
        player.perform(.pitchDown)
        XCTAssertEqual(output.pitch, 11)
        player.perform(.mark)
        XCTAssertEqual(player.widget.loop, .a)
        output.position = 9
        player.perform(.mark)
        XCTAssertEqual(player.widget.loop, .ab)
        XCTAssertEqual(output.loop, 0...9)
    }

    func testTheWidgetReadsWhatTheAppWrote() throws {
        for action in [WidgetAction.toggle, .next, .previous, .mark, .pitchUp, .pitchDown, .favorites, .shuffle, .playlist("a:b")] {
            XCTAssertEqual(WidgetAction(action.text), action)
        }
        XCTAssertNil(WidgetAction("delete"))
        XCTAssertEqual(WidgetSnapshot.read(nil), WidgetSnapshot())
        var shown = WidgetSnapshot()
        shown.title = "Canção"
        shown.loop = .ab
        try Disk.makeFolder(path("widget"))
        try shown.write(path("widget"), cover: Data([1]))
        XCTAssertEqual(WidgetSnapshot.read(path("widget")), shown)
        XCTAssertEqual(WidgetSnapshot.cover(path("widget")), Data([1]))
        try shown.write(path("widget"), cover: nil)
        XCTAssertNil(WidgetSnapshot.cover(path("widget")))
    }

    func testReadsTheSettingsOfAnOlderVersion() throws {
        try write(#"{"volume":0.5,"equalizer":[1,0,0,0,0,0,0,0],"verse":true}"#, "player/player.json")
        open()
        XCTAssertEqual(output.volume, 0.5)
        XCTAssertEqual(player.state()["verse"] as? Bool, true)
        XCTAssertEqual(player.state()["guitar"] as? Bool, false)
    }

    func testLrc() {
        XCTAssertEqual(Lrc.parse("[ar:x]\n[00:12.5][01:02.345]hey\n[00:01]a"),
                       [Verse(time: 1, text: "a"), Verse(time: 12.5, text: "hey"), Verse(time: 62.345, text: "hey")])
    }

    /// A tone of 1 kHz with this many seconds, some of them louder.
    private func tone(_ name: String, _ seconds: Int, rate: Double = 44_100, loud: Range<Int> = 0..<0) throws -> URL {
        let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
        let frames = AVAudioFrameCount(rate) * AVAudioFrameCount(seconds)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames)!
        buffer.frameLength = frames
        for channel in 0..<2 {
            for frame in 0..<Int(frames) { buffer.floatChannelData![channel][frame] = (loud.contains(frame / Int(rate)) ? 0.2 : 0.1) * sinf(Float(2 * Double.pi * 1000 * Double(frame) / rate)) }
        }
        try autoreleasepool {
            var settings = format.settings
            settings[AVLinearPCMIsNonInterleaved] = false
            try AVAudioFile(forWriting: path(name), settings: settings).write(from: buffer)
        }
        return path(name)
    }

    /// The real engine with real files, rendered to memory instead of a speaker.
    func testTheEngineSounds() throws {
        let engine = AVAudioEngine()
        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 4410)
        let output = EngineOutput(engine: engine)
        /// Renders this long and answers with the loudest sample of the last tenth.
        func render(_ seconds: Double) throws -> Float {
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 4410)!
            for _ in 0..<Int(seconds * 10) {
                XCTAssertEqual(try engine.renderOffline(4410, to: buffer), .success)
            }
            return (0..<Int(buffer.frameLength)).map { abs(buffer.floatChannelData![0][$0]) }.max() ?? 0
        }

        XCTAssertEqual(try output.load(try tone("a.wav", 3), at: 0.5), 3, accuracy: 0.001)
        XCTAssertEqual(output.position, 0.5, accuracy: 0.001)
        try output.play()
        XCTAssertEqual(try render(1), 0.1, accuracy: 0.01)
        XCTAssertEqual(output.position, 1.5, accuracy: 0.11)
        output.equalizer = [0, 0, 0, 0, 12, 0, 0, 0]
        XCTAssertEqual(try render(0.5), 0.4, accuracy: 0.04)
        output.volume = 0.5
        XCTAssertEqual(try render(0.2), 0.2, accuracy: 0.03)
        output.pause()
        let paused = output.position
        XCTAssertEqual(paused, 2.2, accuracy: 0.15)
        try output.play()
        _ = try render(0.2)
        XCTAssertEqual(output.position, paused + 0.2, accuracy: 0.11)

        // Another rate, as in songs from another place, and the end of it.
        output.equalizer = [Double](repeating: 0, count: 8)
        output.volume = 1
        let ended = expectation(description: "end")
        output.onEnd = { ended.fulfill() }
        XCTAssertEqual(try output.load(try tone("b.wav", 1, rate: 48_000), at: 0), 1, accuracy: 0.001)
        try output.play()
        XCTAssertEqual(try render(0.5), 0.1, accuracy: 0.01)
        XCTAssertEqual(output.position, 0.4, accuracy: 0.11)
        _ = try render(3)
        wait(for: [ended], timeout: 5)
        XCTAssertEqual(output.position, 1, accuracy: 0.001)
        XCTAssertThrowsError(try output.load(path("none.m4a"), at: 0))
    }

    func testTheEngineLoopsWithoutAGapAndChangesThePitch() throws {
        let engine = AVAudioEngine()
        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 2)!
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: 441)
        let output = EngineOutput(engine: engine)
        func render(_ seconds: Double) throws -> [Float] {
            let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 441)!
            var all: [Float] = []
            for _ in 0..<Int(seconds * 100) {
                XCTAssertEqual(try engine.renderOffline(441, to: buffer), .success)
                all += UnsafeBufferPointer(start: buffer.floatChannelData![0], count: 441)
                RunLoop.main.run(until: Date().addingTimeInterval(0.0005))
            }
            return all
        }
        func hertz(_ sound: [Float]) -> Double {
            Double(zip(sound, sound.dropFirst()).filter { $0 < 0 && $1 >= 0 }.count) / (Double(sound.count) / 44_100)
        }

        var loops = 0
        output.onLoop = { loops += 1 }
        output.onEnd = { XCTFail("a loop has no end") }
        _ = try output.load(try tone("c.wav", 4, loud: 1..<2), at: 0.5)
        output.loop = 1...1.5
        try output.play()
        // The way to the loop, and then only the loud part of the file, without a silence.
        XCTAssertEqual(try render(0.45).max() ?? 0, 0.1, accuracy: 0.01)
        _ = try render(0.1)
        let looped = try render(4)
        for start in stride(from: 0, to: looped.count, by: 441) {
            XCTAssertEqual(looped[start..<start + 441].max() ?? 0, 0.2, accuracy: 0.01)
        }
        XCTAssertGreaterThanOrEqual(loops, 7)
        XCTAssertTrue((1...1.5).contains(output.position), "\(output.position)")

        // From B to D, three semitones, at the same speed.
        output.loop = nil
        _ = try output.load(try tone("d.wav", 4), at: 0)
        output.pitch = 3
        try output.play()
        _ = try render(0.5)
        XCTAssertEqual(hertz(try render(1)), 1000 * pow(2, 3.0 / 12), accuracy: 12)
        XCTAssertEqual(output.position, 1.5, accuracy: 0.15)
        output.pitch = -12
        _ = try render(0.5)
        XCTAssertEqual(hertz(try render(1)), 500, accuracy: 8)
        output.pitch = 0
        _ = try render(0.3)
        XCTAssertEqual(hertz(try render(0.5)), 1000, accuracy: 6)
    }
}
