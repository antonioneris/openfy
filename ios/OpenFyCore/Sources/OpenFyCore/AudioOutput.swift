import AVFoundation

/// Plays one file at a time. Separate from the queue, so that the queue can be tested without sound.
protocol AudioOutput: AnyObject {
    /// Gets the song ready, stopped, at a place in seconds; answers with its duration.
    func load(_ file: URL, at position: Double) throws -> Double
    func play() throws
    func pause()
    func unload()
    var position: Double { get }
    var volume: Double { get set }
    /// Eight gains in dB.
    var equalizer: [Double] { get set }
    /// Semitones up or down, at the same speed.
    var pitch: Int { get set }
    /// In seconds: goes back to the start of it at its end, without a gap.
    var loop: ClosedRange<Double>? { get set }
    /// The sound went back to the start of the loop.
    var onLoop: () -> Void { get set }
    /// The song played to its end.
    var onEnd: () -> Void { get set }
    /// The sound stopped by itself, and whether it should come back.
    var onStopped: (_ canResume: Bool) -> Void { get set }
    /// The reason it stopped is over: a call ended.
    var onResumable: () -> Void { get set }
}

/// AVAudioEngine, because it has an equalizer and reads the right duration of the
/// songs downloaded: AVPlayer takes YouTube's M4A for twice as long. Main thread only.
final class EngineOutput: AudioOutput {
    static let bands: [Float] = [60, 170, 310, 600, 1000, 3000, 6000, 12000]
    private let engine: AVAudioEngine
    private let node = AVAudioPlayerNode()
    private let filter = AVAudioUnitEQ(numberOfBands: bands.count)
    private let tone = AVAudioUnitTimePitch()
    private var file: AVAudioFile?
    /// What the nodes are connected with; nil until the first song.
    private var connected: AVAudioFormat?
    /// Where it is while the node does not run.
    private var place: AVAudioFramePosition = 0
    /// What the node was given and has not finished, and the frames it played before that.
    private var pieces: [Range<AVAudioFramePosition>] = []
    private var played: AVAudioFramePosition = 0
    private var scheduled = false
    /// Grows with every schedule: the end of an older one no longer counts.
    private var turn = 0
    private var observers: [NSObjectProtocol] = []

    var onEnd: () -> Void = {}
    var onLoop: () -> Void = {}
    var onStopped: (Bool) -> Void = { _ in }
    var onResumable: () -> Void = {}

    init(engine: AVAudioEngine = AVAudioEngine()) {
        self.engine = engine
        engine.attach(node)
        engine.attach(filter)
        engine.attach(tone)
        tone.bypass = true
        for (band, frequency) in zip(filter.bands, Self.bands) {
            band.filterType = .parametric
            band.frequency = frequency
            band.bandwidth = 1.4
            band.gain = 0
            band.bypass = false
        }
        let center = NotificationCenter.default
        // Another output, such as headphones or the car, stops the engine.
        observers.append(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.rebuild()
        })
        #if os(iOS)
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            guard let self, let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt else { return }
            if raw == AVAudioSession.InterruptionType.began.rawValue {
                self.pause()
                self.onStopped(true)
            } else if let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt,
                      AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume) {
                self.onResumable()
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main) { [weak self] note in
            // Headphones pulled out must not leave the phone playing aloud.
            guard let self, let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  raw == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue else { return }
            self.pause()
            self.onStopped(false)
        })
        #endif
    }

    deinit { observers.forEach(NotificationCenter.default.removeObserver) }

    private var rate: Double { file?.processingFormat.sampleRate ?? 44_100 }

    private var frame: AVAudioFramePosition {
        guard scheduled, node.isPlaying, let time = node.lastRenderTime, time.isSampleTimeValid,
              let now = node.playerTime(forNodeTime: time) else { return place }
        // The node counts in the rate of its output format, which is the file's.
        var left = max(0, now.sampleTime - played)
        for piece in pieces {
            if left < piece.upperBound - piece.lowerBound { return piece.lowerBound + left }
            left -= piece.upperBound - piece.lowerBound
        }
        return pieces.last?.upperBound ?? place
    }

    var position: Double { Double(frame) / rate }
    var volume: Double {
        get { Double(engine.mainMixerNode.outputVolume) }
        set { engine.mainMixerNode.outputVolume = Float(newValue) }
    }
    var equalizer: [Double] {
        get { filter.bands.map { Double($0.gain) } }
        set {
            for (band, gain) in zip(filter.bands, newValue) { band.gain = Float(gain) }
        }
    }

    var pitch = 0 {
        didSet {
            tone.pitch = Float(pitch * 100)
            tone.bypass = pitch == 0
        }
    }
    var loop: ClosedRange<Double>? {
        didSet {
            guard loop != oldValue, scheduled else { return }
            place = frame
            halt()
            do { try play() } catch { onStopped(false) }
        }
    }
    private var round: Range<AVAudioFramePosition>? {
        guard let loop, let file else { return nil }
        let from = AVAudioFramePosition(loop.lowerBound * rate), to = min(AVAudioFramePosition(loop.upperBound * rate), file.length)
        return from < to ? from..<to : nil
    }

    /// The equalizer refuses a new rate on one side while the other has the old one.
    private func connect(_ format: AVAudioFormat) {
        engine.stop()
        engine.disconnectNodeOutput(node)
        engine.disconnectNodeOutput(filter)
        engine.disconnectNodeOutput(tone)
        engine.connect(node, to: filter, format: format)
        engine.connect(filter, to: tone, format: format)
        engine.connect(tone, to: engine.mainMixerNode, format: format)
        connected = format
    }

    func load(_ url: URL, at position: Double) throws -> Double {
        unload()
        let next = try AVAudioFile(forReading: url)
        guard next.length > 0 else { throw OnlineError(.unsupportedFormat, detail: "empty audio") }
        if connected != next.processingFormat { connect(next.processingFormat) }
        file = next
        place = min(max(0, AVAudioFramePosition(position * rate)), next.length)
        return Double(next.length) / rate
    }

    func play() throws {
        guard let file else { throw OnlineError(.notFound) }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default)
        try session.setActive(true)
        #endif
        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
        // Playing on a stopped engine is a crash, not an error.
        guard engine.isRunning else { throw OnlineError(.interrupted, detail: "audio engine stopped") }
        if !scheduled {
            turn += 1
            let mine = turn
            let round = round
            if let round, place >= round.upperBound { place = round.lowerBound }
            let end = round?.upperBound ?? file.length
            guard place < end else {
                DispatchQueue.main.async { [weak self] in if self?.turn == mine { self?.onEnd() } }
                return
            }
            scheduled = true
            played = 0
            give(place..<end)
            giveRounds()
        }
        node.play()
    }

    /// Two seconds ahead, so that nothing is heard between two rounds, however short or late.
    private func giveRounds() {
        guard let round else { return }
        while pieces.dropFirst().reduce(0, { $0 + $1.count }) < Int(rate * 2) { give(round) }
    }

    private func give(_ piece: Range<AVAudioFramePosition>) {
        guard let file else { return }
        let mine = turn
        pieces.append(piece)
        // Rendered to memory, as in the tests, nothing is ever played back.
        node.scheduleSegment(file, startingFrame: piece.lowerBound, frameCount: AVAudioFrameCount(piece.count), at: nil,
                             completionCallbackType: engine.isInManualRenderingMode ? .dataRendered : .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.turn == mine else { return }
                self.finished()
            }
        }
    }

    private func finished() {
        played += AVAudioFramePosition(pieces.removeFirst().count)
        if round != nil, !pieces.isEmpty {
            giveRounds()
            return onLoop()
        }
        place = file?.length ?? 0
        halt()
        onEnd()
    }

    /// Stops the node without counting it as the end of the song.
    private func halt() {
        turn += 1
        scheduled = false
        pieces = []
        node.stop()
    }

    func pause() {
        guard scheduled else { return }
        place = frame
        halt()
        engine.pause()
    }

    func unload() {
        halt()
        file = nil
        place = 0
    }

    private func rebuild() {
        guard let file else { return }
        let playing = scheduled
        // The engine already stopped, so the last place known is where it was.
        if playing { place = max(place, min(frame, file.length)) }
        halt()
        connect(file.processingFormat)
        guard playing else { return }
        do { try play() } catch { onStopped(false) }
    }
}
