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
    private var file: AVAudioFile?
    /// What the nodes are connected with; nil until the first song.
    private var connected: AVAudioFormat?
    /// The frame the node started from, and where it is while it does not run.
    private var start: AVAudioFramePosition = 0
    private var place: AVAudioFramePosition = 0
    private var scheduled = false
    /// Grows with every schedule: the end of an older one no longer counts.
    private var turn = 0
    private var observers: [NSObjectProtocol] = []

    var onEnd: () -> Void = {}
    var onStopped: (Bool) -> Void = { _ in }
    var onResumable: () -> Void = {}

    init(engine: AVAudioEngine = AVAudioEngine()) {
        self.engine = engine
        engine.attach(node)
        engine.attach(filter)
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
              let played = node.playerTime(forNodeTime: time) else { return place }
        // The node counts in the rate of its output format, which is the file's.
        return min(start + max(0, played.sampleTime), file?.length ?? 0)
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

    /// The equalizer refuses a new rate on one side while the other has the old one.
    private func connect(_ format: AVAudioFormat) {
        engine.stop()
        engine.disconnectNodeOutput(node)
        engine.disconnectNodeOutput(filter)
        engine.connect(node, to: filter, format: format)
        engine.connect(filter, to: engine.mainMixerNode, format: format)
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
            let left = file.length - place
            guard left > 0 else {
                DispatchQueue.main.async { [weak self] in if self?.turn == mine { self?.onEnd() } }
                return
            }
            start = place
            scheduled = true
            // Rendered to memory, as in the tests, nothing is ever played back.
            node.scheduleSegment(file, startingFrame: place, frameCount: AVAudioFrameCount(left), at: nil,
                                 completionCallbackType: engine.isInManualRenderingMode ? .dataRendered : .dataPlayedBack) { [weak self] _ in
                DispatchQueue.main.async {
                    guard let self, self.turn == mine else { return }
                    self.place = file.length
                    self.halt()
                    self.onEnd()
                }
            }
        }
        node.play()
    }

    /// Stops the node without counting it as the end of the song.
    private func halt() {
        turn += 1
        scheduled = false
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
