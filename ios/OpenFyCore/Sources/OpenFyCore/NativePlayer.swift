import Foundation

/// What the lock screen, the headphones and the car show and ask for.
protocol NowPlaying: AnyObject {
    func show(_ info: NowPlayingInfo?)
    var onCommand: (NowPlayingCommand) -> Bool { get set }
}

struct NowPlayingInfo: Equatable {
    var title: String
    /// The artist, or the verse being sung.
    var artist: String
    var album: String
    var duration: Double
    var position: Double
    var playing: Bool
    var cover: Data?
}

enum NowPlayingCommand: Equatable { case play, pause, toggle, next, previous, seek(Double) }

/// Owns the queue, so it goes on with the page asleep. Main thread only.
public final class NativePlayer {
    private struct SavedPlace: Codable {
        var itemId: String
        var position: Double
        var shuffle: Bool
        var repeats: Repeat
    }

    private struct Settings: Codable {
        var volume = 1.0
        var equalizer = [Double](repeating: 0, count: 8)
        var verse = false
        // Optional: files saved by older versions do not have them.
        var guitar: Bool?
        var pitch: Int?
    }

    /// A part of one song to repeat, in seconds; without its end until it is marked.
    struct Loop: Equatable {
        /// Shorter than this is a mistake of the finger.
        static let shortest = 0.5
        var itemId: String
        var a: Double
        var b: Double?
    }

    private let output: AudioOutput
    private let screen: NowPlaying
    private let store: AudioStore
    private let library: LibraryCopy
    private let listeningLog: ListeningLog
    private let directory: URL
    private let clock: () -> Double
    private let shuffled: ([QueueItem]) -> [QueueItem]

    private(set) var items: [QueueItem] = []
    private var index = -1
    private var revision = 0
    private var playing = false
    /// Whether the output holds the current song. Nothing is read before a play.
    private var loaded = false
    private var place = 0.0
    private var length: Double?
    private var ended = false
    private var resumes = false
    private var shuffle = false
    private var repeats = Repeat.none
    private var upNext: [QueueItem] = []
    private var recent: [String] = []
    private var sleep = Sleep.off
    private var settings: Settings
    private var marks: Loop?
    private var covers: [String: Data] = [:]
    private var verses: [Verse] = []
    private var line: String?
    private var listening: Listening!
    private var pulse: Timer?
    private var verseTimer: Timer?
    private var savedRevision = -1
    private var savedAt = 0.0
    private var lastItem: String?

    /// "playerChanged" and "playerError" of the contract.
    public var onEvent: (String, JSON) -> Void = { _, _ in }
    /// The same, for the widgets.
    public var onChange: () -> Void = {}

    public convenience init(store: AudioStore, library: LibraryCopy, listening: ListeningLog, directory: URL) {
        self.init(output: EngineOutput(), screen: SystemNowPlaying(), store: store, library: library,
                  listening: listening, directory: directory)
    }

    init(output: AudioOutput, screen: NowPlaying, store: AudioStore, library: LibraryCopy, listening log: ListeningLog,
         directory: URL, clock: @escaping () -> Double = { Date().timeIntervalSince1970 },
         shuffled: @escaping ([QueueItem]) -> [QueueItem] = { $0.shuffled() }) {
        self.output = output
        self.screen = screen
        self.store = store
        self.library = library
        self.directory = directory
        self.clock = clock
        self.shuffled = shuffled
        listeningLog = log
        settings = Disk.load(Settings.self, from: directory.appendingPathComponent("player.json")) ?? Settings()
        listening = Listening { track, seconds, play in log.record(track, seconds: seconds, play: play, at: clock() * 1000) }
        output.volume = settings.volume
        output.equalizer = settings.equalizer
        output.pitch = pitch
        output.onEnd = { [weak self] in self?.finished() }
        output.onLoop = { [weak self] in self?.changed() }
        output.onStopped = { [weak self] canResume in self?.stopped(canResume) }
        output.onResumable = { [weak self] in
            guard let self, self.resumes else { return }
            self.play()
        }
        screen.onCommand = { [weak self] in self?.handle($0) ?? false }
        restore()
    }

    // MARK: State

    var current: QueueItem? { items.indices.contains(index) ? items[index] : nil }
    private var position: Double { loaded ? output.position : place }
    private var guitar: Bool { settings.guitar ?? false }
    private var pitch: Int { guitar ? settings.pitch ?? 0 : 0 }
    /// Only of the current song.
    private var loop: Loop? { marks?.itemId == current?.itemId ? marks : nil }
    private var range: ClosedRange<Double>? { loop.flatMap { loop in loop.b.map { loop.a...$0 } } }
    private var duration: Double { length ?? current?.duration ?? 0 }

    public func state(includeItems: Bool = false) -> JSON {
        let item = current
        var state: JSON = [
            "revision": revision, "index": item == nil ? -1 : index, "itemId": orNull(item?.itemId),
            "trackId": orNull(item?.trackId), "playing": playing, "position": item == nil ? 0 : position,
            "at": (clock() * 1000).rounded(), "duration": duration, "repeat": repeats.rawValue,
            "shuffle": shuffle, "sleep": sleep.json, "verse": settings.verse, "guitar": guitar, "pitch": pitch,
            "loop": orNull(loop.map { ["a": $0.a, "b": orNull($0.b)] as JSON }),
        ]
        if includeItems { state["items"] = items.map(\.json) }
        return state
    }

    /// After anything the page or the lock screen can see.
    private func changed() {
        let item = current
        listening.update(now: clock(), playing: playing, next: item?.trackId, restart: lastItem != item?.itemId)
        if lastItem != item?.itemId, let item {
            recent = (recent + [item.trackId]).suffix(10)
        }
        lastItem = item?.itemId
        if loop == nil { marks = nil }
        store.folder?.pin(item?.audioFile)
        follow()
        schedule()
        save()
        show()
        onEvent("playerChanged", state())
        onChange()
    }

    private func show() {
        screen.show(current.map {
            NowPlayingInfo(title: $0.title, artist: line ?? $0.artist, album: $0.album, duration: duration, position: position,
                           playing: playing, cover: covers[$0.trackId] ?? library.cover($0.trackId))
        })
    }

    // MARK: Keeping

    private func restore() {
        guard let queue = Disk.load([QueueItem].self, from: directory.appendingPathComponent("queue.json")),
              let place = Disk.load(SavedPlace.self, from: directory.appendingPathComponent("place.json")),
              let index = queue.firstIndex(where: { $0.itemId == place.itemId }) else { return }
        items = queue
        self.index = index
        self.place = place.position
        shuffle = place.shuffle
        repeats = place.repeats
        revision = 1
        savedRevision = revision
        lastItem = current?.itemId
        readLyrics()
        show()
    }

    /// The queue when it changes, and the place at every change and ten seconds.
    private func save(onlyIfOld: Bool = false) {
        let now = clock()
        if onlyIfOld && now - savedAt < 10 { return }
        savedAt = now
        let queueFile = directory.appendingPathComponent("queue.json"), placeFile = directory.appendingPathComponent("place.json")
        guard let current else {
            Disk.remove(queueFile)
            Disk.remove(placeFile)
            savedRevision = revision
            return
        }
        if savedRevision != revision, (try? Disk.save(items, to: queueFile)) != nil {
            savedRevision = revision
        }
        try? Disk.save(SavedPlace(itemId: current.itemId, position: position, shuffle: shuffle, repeats: repeats), to: placeFile)
    }

    // MARK: Playing

    private func play() {
        resumes = false
        guard let item = current else { return }
        if ended {
            place = 0
            unload()
        }
        ended = false
        do {
            if !loaded {
                length = try output.load(try store.locate(item.audioFile), at: place)
                loaded = true
            }
            output.volume = settings.volume
            output.loop = range
            try output.play()
            playing = true
        } catch {
            place = position
            playing = false
            unload()
            var code = OnlineError.from(error).code
            if code == .unknown { code = .unsupportedFormat }
            changed()
            onEvent("playerError", ["itemId": item.itemId, "trackId": item.trackId, "code": code.rawValue])
            return
        }
        changed()
    }

    private func pause() {
        resumes = false
        guard playing else { return }
        output.pause()
        place = output.position
        playing = false
        changed()
    }

    private func stopped(_ canResume: Bool) {
        guard playing else { return }
        place = output.position
        playing = false
        resumes = canResume
        changed()
    }

    private func unload() {
        if loaded { output.unload() }
        loaded = false
    }

    /// Goes to a song and a place in it, keeping it playing or stopped.
    private func go(to next: Int, at position: Double = 0) {
        let same = next == index && loaded
        let resume = playing
        if !same {
            unload()
            length = nil
        }
        index = next
        place = position
        ended = false
        if same, let item = current, let file = try? store.locate(item.audioFile), let read = try? output.load(file, at: position) {
            length = read
        } else if same {
            unload()
        }
        readLyrics()
        if resume { play() } else { changed() }
    }

    private func finished() {
        guard playing else { return }
        // The same song again must count as another play.
        if sleep == .end { return expire() }
        if repeats == .one {
            lastItem = nil
            return go(to: index)
        }
        if index + 1 < items.count { return go(to: index + 1) }
        if repeats == .all {
            if shuffle { return restartShuffled() }
            lastItem = nil
            return go(to: 0)
        }
        if !advance() {
            playing = false
            ended = true
            place = duration
            unload()
            changed()
        }
    }

    /// Puts in what follows the queue; false when there is nothing.
    private func advance() -> Bool {
        guard !shuffle, repeats == .none else { return false }
        let next = upNext.isEmpty ? library.suggest(after: current, recent: recent) : upNext
        guard !next.isEmpty else { return false }
        replace(next, index: 0, position: 0, play: playing)
        return true
    }

    private func restartShuffled() {
        var order = shuffled(items)
        if order == items && order.count > 1 { order.append(order.removeFirst()) }
        lastItem = nil
        replace(order, index: 0, position: 0, play: playing, force: true)
    }

    // MARK: From the page

    /// If the current song stays the same, the sound is not interrupted, and
    /// `position` and `play` do not count.
    public func replace(_ next: [QueueItem], index: Int, position: Double, play: Bool, force: Bool = false) {
        upNext = []
        if next != items || force { revision += 1 }
        let keep = !force && current != nil && next.indices.contains(index) && current?.itemId == next[index].itemId
        let sameFile = keep && current?.audioFile == next[index].audioFile
        items = next
        self.index = index
        if keep && (sameFile || playing) {
            readLyrics()
            return changed()
        }
        unload()
        length = nil
        ended = false
        place = position
        readLyrics()
        if play && !next.isEmpty {
            self.play()
        } else {
            playing = false
            changed()
        }
    }

    public func setUpNext(_ items: [QueueItem]) { upNext = items }

    public func command(_ row: JSON) throws {
        switch row["action"] as? String {
        case "play": play()
        case "pause": pause()
        case "next": skip()
        case "previous": back()
        case "seek":
            let position = try Validation.position(row)
            if current != nil { seek(position) }
        case "select":
            let id = try Validation.id(row, "itemId")
            guard let index = items.firstIndex(where: { $0.itemId == id }) else { throw OnlineError.invalid("itemId") }
            playing = true
            go(to: index)
        case "markLoop": mark()
        case "setLoop":
            guard guitar, let item = current else { return }
            let a = try Validation.number(row, "a", max: Validation.maxDuration)
            let b = Validation.has(row, "b") ? min(try Validation.number(row, "b", max: Validation.maxDuration), duration) : nil
            if let b, b < a + Loop.shortest { throw OnlineError.invalid("b") }
            repeatPart(Loop(itemId: item.itemId, a: a, b: b))
        case "clearLoop": repeatPart(nil)
        default: throw OnlineError.invalid("action")
        }
    }

    // MARK: Practising

    /// One button: marks the start, marks the end, and turns it off.
    public func mark() {
        guard guitar, let item = current else { return }
        let now = position
        guard let loop else { return repeatPart(Loop(itemId: item.itemId, a: now)) }
        if loop.b != nil { return repeatPart(nil) }
        // Before the start, or right after it: the start moves here.
        repeatPart(now < loop.a + Loop.shortest ? Loop(itemId: item.itemId, a: now)
            : Loop(itemId: item.itemId, a: loop.a, b: now))
    }

    private func repeatPart(_ next: Loop?) {
        marks = next
        if loaded { output.loop = range }
        changed()
    }

    private func seek(_ position: Double) { go(to: index, at: duration > 0 ? min(position, duration) : position) }

    private func skip() {
        guard current != nil else { return }
        if index + 1 < items.count { go(to: index + 1) }
        else if repeats == .all { shuffle ? restartShuffled() : go(to: 0) }
        else { _ = advance() }
    }

    private func back() {
        guard current != nil else { return }
        if position > 3 { go(to: index) }
        else if index > 0 { go(to: index - 1) }
        else { go(to: repeats == .all ? items.count - 1 : 0) }
    }

    private func handle(_ command: NowPlayingCommand) -> Bool {
        guard current != nil else { return false }
        switch command {
        case .play: play()
        case .pause: pause()
        case .toggle: playing ? pause() : play()
        case .next: skip()
        case .previous: back()
        case .seek(let position): seek(max(0, position))
        }
        return true
    }

    public func set(_ options: PlayerOptions) {
        if let volume = options.volume { settings.volume = volume }
        if let gains = options.equalizer {
            settings.equalizer = gains
            output.equalizer = gains
        }
        if let verse = options.verse { settings.verse = verse }
        if let guitar = options.guitar {
            settings.guitar = guitar
            if !guitar {
                marks = nil
                if loaded { output.loop = nil }
            }
        }
        if let pitch = options.pitch { settings.pitch = pitch }
        output.pitch = pitch
        if options.volume != nil || options.equalizer != nil || options.verse != nil || options.guitar != nil || options.pitch != nil {
            saveSettings()
        }
        if let shuffle = options.shuffle { self.shuffle = shuffle }
        if let repeats = options.repeats { self.repeats = repeats }
        if let sleep = options.sleep { self.sleep = sleep }
        output.volume = settings.volume
        changed()
    }

    private func saveSettings() { try? Disk.save(settings, to: directory.appendingPathComponent("player.json")) }

    public func setCover(_ trackId: String, _ cover: Data) {
        // Only the current and the next are ever sent.
        covers = covers.filter { $0.key == current?.trackId }
        covers[trackId] = cover.isEmpty ? nil : cover
        if current?.trackId == trackId { show() }
    }

    public func stop() {
        sleep = .off
        replace([], index: -1, position: 0, play: false)
    }

    // MARK: Widgets

    public var widget: WidgetSnapshot {
        var shown = WidgetSnapshot()
        shown.title = current?.title
        shown.artist = current?.artist ?? ""
        shown.playing = playing
        shown.guitar = guitar
        shown.pitch = pitch
        shown.loop = loop.map { $0.b == nil ? .a : .ab } ?? .none
        shown.playlists = library.playlists.prefix(4).map { WidgetSnapshot.Playlist(id: $0.id, name: $0.name) }
        shown.hasSongs = !library.songs.isEmpty
        return shown
    }

    public var cover: Data? { current.flatMap { covers[$0.trackId] ?? library.cover($0.trackId) } }

    public func perform(_ action: WidgetAction) {
        switch action {
        case .toggle:
            if current == nil { start(shuffled(library.songs)) } else if playing { pause() } else { play() }
        case .next: skip()
        case .previous: back()
        case .mark: mark()
        case .pitchUp, .pitchDown:
            guard guitar else { return }
            var options = PlayerOptions()
            let limit = Int(Validation.maxPitch)
            options.pitch = min(limit, max(-limit, pitch + (action == .pitchUp ? 1 : -1)))
            set(options)
        case .favorites: start(library.favorites)
        case .shuffle: start(shuffled(library.songs))
        case .playlist(let id): start(library.playlist(id))
        }
    }

    private func start(_ songs: [QueueItem]) {
        guard !songs.isEmpty else { return }
        replace(songs, index: 0, position: 0, play: true, force: true)
    }

    // MARK: The verse

    /// The library changed: the lyrics or the cover may only be known now.
    public func libraryChanged() {
        readLyrics()
        follow()
        show()
        onChange()
    }

    private func readLyrics() { verses = current.flatMap(library.lyrics).map(Lrc.parse) ?? [] }

    /// Finds the verse, shown in place of the artist, and comes back when the next one starts.
    private func follow() {
        verseTimer?.invalidate()
        guard settings.verse, !verses.isEmpty else { return line = nil }
        let now = position
        let (text, next) = Lrc.at(verses, now)
        line = text
        guard playing, let next else { return }
        let timer = Timer(timeInterval: max(0.02, next - now), repeats: false) { [weak self] _ in
            guard let self else { return }
            let before = self.line
            self.follow()
            if self.line != before { self.show() }
        }
        timer.tolerance = 0.02
        RunLoop.main.add(timer, forMode: .common)
        verseTimer = timer
    }

    // MARK: Time

    private var remaining: Double {
        switch sleep {
        case .off: return .infinity
        case .at(let time): return time / 1000 - clock()
        // A song in a loop has no end.
        case .end: return duration > 0 && range == nil ? duration - position : .infinity
        }
    }

    private func schedule() {
        var timed = false
        if case .at = sleep { timed = true }
        let wanted = playing || timed ? (remaining <= 5.1 ? 0.05 : 0.5) : 0
        if wanted == 0 {
            pulse?.invalidate()
            pulse = nil
        } else if pulse?.timeInterval != wanted {
            pulse?.invalidate()
            let timer = Timer(timeInterval: wanted, repeats: true) { [weak self] _ in self?.tick() }
            RunLoop.main.add(timer, forMode: .common)
            pulse = timer
        }
    }

    func tick() {
        listening.update(now: clock(), playing: playing, next: current?.trackId)
        let left = remaining
        // At the end of the song the output tells it.
        if left <= 0 && sleep != .end { return expire() }
        if playing {
            // The last five seconds fade out.
            output.volume = settings.volume * min(1, max(0, left / 5))
            save(onlyIfOld: true)
        }
        schedule()
    }

    private func expire() {
        sleep = .off
        let wasPlaying = playing
        output.pause()
        place = min(output.position, duration)
        if wasPlaying && place >= duration - 0.05 {
            ended = true
            unload()
        }
        playing = false
        output.volume = settings.volume
        changed()
    }
}
