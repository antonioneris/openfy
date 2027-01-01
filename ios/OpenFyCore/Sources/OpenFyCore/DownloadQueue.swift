import Foundation

/// One attempt at a job. A cancelled or replaced run can no longer change the queue.
final class Run {
    let request: DownloadRequest
    private let lock = NSLock()
    private var aborted = false
    private var work: Task<Void, Never>?
    fileprivate var lastProgress = 0.0

    init(_ request: DownloadRequest) { self.request = request }

    var isAborted: Bool { lock.withLock { aborted } }

    func attach(_ task: Task<Void, Never>) {
        let late = lock.withLock { () -> Bool in
            work = task
            return aborted
        }
        if late { task.cancel() }
    }

    func cancel() {
        lock.withLock { () -> Task<Void, Never>? in
            aborted = true
            return work
        }?.cancel()
    }
}

/// The download queue and the collections being downloaded, kept on disk as one JSON
/// change per line, so that a change does not cost the whole queue. Failures are
/// retried here: lost connections with a growing wait, a rate limit by holding
/// everything. `onChange` is called with the lock held and must not call back.
public final class DownloadQueue {
    public static let maxParallel = 8
    public static let defaultParallel = 4
    static let maxAttempts = 4
    private static let interruptedDelays = [5_000.0, 30_000, 120_000]
    private static let offlineDelays = [10_000.0, 60_000, 180_000]
    private static let rateDelays = [60_000.0, 300_000, 900_000]

    private struct Hold: Codable {
        /// Nothing starts before this, in epoch milliseconds.
        var until = 0.0
        var code: ErrorCode?
        var strikes = 0
    }

    private struct Change: Codable {
        /// Everything before this line no longer counts.
        var whole: Bool?
        var put: [Job]?
        var remove: [String]?
        var collections: [DownloadCollection]?
        var removeCollections: [String]?
        var hold: Hold?
    }

    private struct State {
        var order: [String] = []
        var jobs: [String: Job] = [:]
        var collections: [DownloadCollection] = []
        var hold = Hold()

        var list: [Job] { order.compactMap { jobs[$0] } }

        mutating func put(_ job: Job) {
            if jobs.updateValue(job, forKey: job.request.videoId) == nil { order.append(job.request.videoId) }
        }

        mutating func remove(_ ids: [String]) {
            guard !ids.isEmpty else { return }
            let gone = Set(ids)
            order.removeAll(where: gone.contains)
            gone.forEach { jobs[$0] = nil }
        }

        mutating func apply(_ change: Change) {
            if change.whole == true { self = State() }
            change.put?.forEach { put($0) }
            remove(change.remove ?? [])
            change.collections?.forEach { row in
                if let index = collections.firstIndex(where: { $0.collectionId == row.collectionId }) { collections[index] = row }
                else { collections.append(row) }
            }
            if let gone = change.removeCollections { collections.removeAll { gone.contains($0.collectionId) } }
            if let hold = change.hold { self.hold = hold }
        }
    }

    private let file: URL
    private let clock: () -> Double
    private let jitter: () -> Double
    private let lock = NSRecursiveLock()
    private var state = State()
    /// Runs not yet released, cancelled ones included: their files may still be in use.
    private var running: [String: Run] = [:]
    private var lines = 0
    private var broken = true
    private var limit: Int
    public var onChange: (Job) -> Void = { _ in }

    public init(_ file: URL, parallel: Int = defaultParallel,
                clock: @escaping () -> Double = { Date().timeIntervalSince1970 * 1000 },
                jitter: @escaping () -> Double = { .random(in: 0..<1) }) {
        self.file = file
        self.clock = clock
        self.jitter = jitter
        limit = min(max(parallel, 1), Self.maxParallel)
        load()
    }

    /// How many jobs run at once; lowering it lets the running ones finish.
    public var parallel: Int {
        get { lock.withLock { limit } }
        set { lock.withLock { limit = min(max(newValue, 1), Self.maxParallel) } }
    }

    public var snapshot: (jobs: [Job], collections: [DownloadCollection]) {
        lock.withLock { (state.list, state.collections) }
    }

    public var hasQueued: Bool { lock.withLock { state.jobs.values.contains { $0.state == .queued } } }
    var isRunning: Bool { lock.withLock { !running.isEmpty } }
    var runningIds: Set<String> { lock.withLock { Set(running.keys) } }

    /// Whether the job is still going to use files of this video.
    func isWaiting(_ videoId: String) -> Bool {
        lock.withLock { [.queued, .done].contains(state.jobs[videoId]?.state) }
    }

    /// Milliseconds until a queued job may start; nil when none is queued.
    func readyIn() -> Double? {
        lock.withLock {
            guard let earliest = state.jobs.values.filter({ $0.state == .queued }).map({ $0.retryAt ?? 0 }).min() else { return nil }
            return max(0, max(earliest, state.hold.until) - clock())
        }
    }

    /// Adds everything in one write. A running or finished job is left alone, a failed
    /// one starts over and one waiting to retry runs now. If it cannot be stored,
    /// nothing is added.
    public func enqueue(_ requests: [DownloadRequest], _ collection: DownloadCollection? = nil) throws {
        try lock.withLock {
            let before = state
            var changed: [Job] = []
            var ready: [Job] = []
            for request in requests {
                let current = state.jobs[request.videoId]
                if current == nil || current?.state == .failed {
                    changed.append(Job(request))
                } else if var job = current, job.state == .queued, job.retryAt != nil {
                    job.retryAt = nil
                    job.attempts = 0
                    changed.append(job)
                } else if let job = current, job.state == .done {
                    // Nothing to download: say again that it is ready.
                    ready.append(job)
                }
                if let last = changed.last { state.put(last) }
            }
            // Asking again is worth a new try without a connection, never against a rate limit.
            var hold: Hold?
            if !requests.isEmpty && state.hold.code == .offline { hold = Hold(until: 0, code: nil, strikes: state.hold.strikes) }
            let change = Change(put: changed, collections: collection.map { [$0] }, hold: hold)
            state.apply(change)
            guard state.jobs.count <= 10_000, state.collections.count <= 200 else {
                state = before
                throw OnlineError.invalid("queue is full")
            }
            do { try persist(change) } catch {
                state = before
                throw OnlineError.from(error)
            }
            (changed + ready).forEach(onChange)
        }
    }

    /// Takes the first job ready to run; nil when there is none or the limit is reached.
    func next() -> Run? {
        lock.withLock {
            let now = clock()
            guard running.count < limit, now >= state.hold.until,
                  var job = state.list.first(where: {
                      $0.state == .queued && running[$0.request.videoId] == nil && ($0.retryAt ?? 0) <= now
                  }) else { return nil }
            let run = Run(job.request)
            running[job.request.videoId] = run
            // Not stored: a running job is read back as queued anyway.
            job.state = .running
            job.bytes = 0
            job.totalBytes = nil
            job.retryAt = nil
            state.put(job)
            onChange(job)
            return run
        }
    }

    /// The job of a run that still counts.
    private func current(_ run: Run) -> Job? {
        running[run.request.videoId] === run && !run.isAborted ? state.jobs[run.request.videoId] : nil
    }

    /// In memory only, and told at most about three times a second.
    func progress(_ run: Run, _ bytes: Int, _ total: Int) {
        lock.withLock {
            guard var job = current(run) else { return }
            job.bytes = bytes
            job.totalBytes = total
            state.put(job)
            let now = clock()
            if run.lastProgress == 0 || now - run.lastProgress >= 300 || bytes == total {
                run.lastProgress = now
                onChange(job)
            }
        }
    }

    /// False if the job was cancelled or requeued meanwhile.
    func complete(_ run: Run, _ result: DownloadResult) -> Bool {
        lock.withLock {
            guard var job = current(run) else { return false }
            job.state = .done
            job.bytes = result.file.sizeBytes
            job.totalBytes = result.file.sizeBytes
            job.result = result
            if state.hold.strikes > 0 && clock() >= state.hold.until { state.hold = Hold() }
            store([job])
            return true
        }
    }

    /// Requeues the job with a wait, or fails it, and at times everything behind it.
    func fail(_ run: Run, _ error: OnlineError) {
        lock.withLock {
            guard var job = current(run) else { return }
            let now = clock()
            job.attempts += 1
            func failed(_ job: Job) -> Job {
                var job = job
                job.state = .failed
                job.error = error
                job.retryAt = nil
                return job
            }
            func waiting(_ until: Double) -> Job {
                var job = job
                job.state = .queued
                job.bytes = 0
                job.totalBytes = nil
                job.retryAt = until
                return job
            }
            func delay(_ base: Double, _ spread: Double) -> Double { now + base * (1 + spread * jitter()) }
            /// This job and every queued one: trying them would only repeat the failure.
            func everything() -> [Job] { [failed(job)] + state.list.filter { $0.state == .queued }.map(failed) }
            switch error.code {
            case .rateLimited:
                if state.hold.code == .rateLimited && now < state.hold.until {
                    // Another download hit the same limit: it is counted once.
                    store([waiting(state.hold.until)])
                } else if state.hold.strikes >= Self.rateDelays.count {
                    state.hold = Hold()
                    store(everything())
                } else {
                    state.hold = Hold(until: delay(Self.rateDelays[state.hold.strikes], 0.2), code: .rateLimited,
                                      strikes: state.hold.strikes + 1)
                    store([waiting(state.hold.until)])
                }
            case .noSpace: store(everything())
            case .offline:
                if job.attempts < Self.maxAttempts {
                    let until = delay(Self.offlineDelays[job.attempts - 1], 0.5)
                    // Without a connection the others would only spend their attempts.
                    if until > state.hold.until {
                        state.hold.until = until
                        state.hold.code = .offline
                    }
                    store([waiting(until)])
                } else {
                    if state.hold.code == .offline { state.hold.until = 0 }
                    store(everything())
                }
            case .interrupted where job.attempts < Self.maxAttempts:
                store([waiting(delay(Self.interruptedDelays[job.attempts - 1], 0.5))])
            default: store([failed(job)])
            }
        }
    }

    /// Frees the place of a run, once nothing of it touches the files.
    func release(_ run: Run) {
        lock.withLock { if running[run.request.videoId] === run { running[run.request.videoId] = nil } }
    }

    /// Forgets queued, running and failed jobs; finished ones stay. Returns the removed ids.
    func cancel(_ videoIds: [String]) throws -> [String] {
        let (removed, runs) = try lock.withLock { () -> ([String], [Run]) in
            let ids = Set(videoIds)
            let removed = state.order.filter { ids.contains($0) && state.jobs[$0]?.state != .done }
            guard !removed.isEmpty else { return ([], []) }
            let runs = removed.compactMap { running[$0] }
            let change = Change(remove: removed)
            state.apply(change)
            // In memory they are gone either way, so the runs must stop too.
            defer { runs.forEach { $0.cancel() } }
            try persist(change)
            return (removed, [])
        }
        runs.forEach { $0.cancel() }
        return removed
    }

    /// Stops the running jobs and puts them back in line, keeping their places.
    func requeueRunning() {
        lock.withLock {
            for run in running.values {
                let job = current(run)
                run.cancel()
                guard var job else { continue }
                job.state = .queued
                job.bytes = 0
                job.totalBytes = nil
                state.put(job)
                onChange(job)
            }
        }
    }

    /// Forgets finished jobs and returns their ids. Throws if that cannot be stored.
    func acknowledge(_ videoIds: [String]) throws -> [String] {
        try lock.withLock {
            let done = Set(videoIds).filter { state.jobs[$0]?.state == .done }
            guard !done.isEmpty else { return [] }
            try commit(Change(remove: Array(done)))
            return Array(done)
        }
    }

    public func acknowledgeCollections(_ ids: [String]) throws {
        try lock.withLock {
            let known = ids.filter { id in state.collections.contains { $0.collectionId == id } }
            if !known.isEmpty { try commit(Change(removeCollections: known)) }
        }
    }

    // MARK: Disk

    /// A change that must be on disk to count.
    private func commit(_ change: Change) throws {
        let before = state
        state.apply(change)
        do { try persist(change) } catch {
            state = before
            throw OnlineError.from(error)
        }
    }

    /// A change made by a download: a failed write keeps the queue working in memory,
    /// and the next one replaces the whole file.
    private func store(_ jobs: [Job]) {
        jobs.forEach { state.put($0) }
        try? persist(Change(put: jobs, hold: state.hold))
        jobs.forEach(onChange)
    }

    private func persist(_ change: Change) throws {
        if broken || lines >= max(500, state.order.count) {
            let whole = Change(whole: true, put: state.list, collections: state.collections, hold: state.hold)
            try Disk.makeFolder(file.deletingLastPathComponent())
            try line(whole).write(to: file, options: .atomic)
            broken = false
            lines = 0
            return
        }
        do {
            let handle = try FileHandle(forWritingTo: file)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: try line(change))
            try handle.synchronize()
            lines += 1
        } catch {
            broken = true
            throw error
        }
    }

    private func line(_ change: Change) throws -> Data { try JSONEncoder().encode(change) + Data("\n".utf8) }

    private func load() {
        guard let data = try? Data(contentsOf: file), !data.isEmpty else { return }
        // What follows the last newline is a write that never finished.
        var parts = data.split(separator: UInt8(ascii: "\n"), omittingEmptySubsequences: false)
        broken = parts.popLast()?.isEmpty != true
        for part in parts {
            guard let change = try? JSONDecoder().decode(Change.self, from: part) else {
                broken = true
                break
            }
            state.apply(change)
            lines += 1
        }
        if state.order.isEmpty && broken { try? Disk.move(file, to: file.appendingPathExtension("bad")) }
        // A wait this long can only come from a clock that was changed.
        let latest = clock() + 3_600_000
        if state.hold.until > latest { state.hold.until = 0 }
        for var job in state.list {
            // Whatever was running when the app closed starts again.
            if job.state == .running { job.state = .queued }
            if (job.retryAt ?? 0) > latest { job.retryAt = nil }
            state.put(job)
        }
    }
}

/// Runs the queue, a few songs at a time.
public final class DownloadEngine {
    public let queue: DownloadQueue
    private let resolve: (String) async throws -> ResolvedAudio
    private let findCover: (String, String) async -> String?
    private let store: AudioStore
    private let downloader: AudioDownloader
    private let covers: CoverStore
    private let lyrics: LyricsClient
    private let lock = NSLock()
    private var paused = true
    private var cleaned = false
    private var alarm: DispatchWorkItem?
    /// Told when work starts and when nothing is running any more.
    public var onActive: (Bool) -> Void = { _ in }

    public convenience init(queue: DownloadQueue, youtube: YouTube, store: AudioStore, covers: URL, http: HTTP) {
        self.init(queue: queue, resolve: { try await youtube.resolveAudio($0) }, store: store, covers: covers, http: http,
                  findCover: { await youtube.songCover(title: $0, artist: $1) })
    }

    init(queue: DownloadQueue, resolve: @escaping (String) async throws -> ResolvedAudio,
         store: AudioStore, covers: URL, http: HTTP,
         findCover: @escaping (String, String) async -> String? = { _, _ in nil }) {
        self.queue = queue
        self.resolve = resolve
        self.findCover = findCover
        self.store = store
        downloader = AudioDownloader(http: http, store: store)
        self.covers = CoverStore(directory: covers, http: http)
        lyrics = LyricsClient(http: http)
    }

    public func cover(_ name: String) -> URL { covers.file(name) }

    public func start() {
        lock.withLock {
            paused = false
            if !cleaned { store.removeStaleParts() }
            cleaned = true
        }
        fill()
    }

    /// Puts the running songs back in line, until the next `start`.
    public func pause() {
        lock.withLock {
            paused = true
            alarm?.cancel()
        }
        queue.requeueRunning()
    }

    public func limit(_ parallel: Int) {
        queue.parallel = parallel
        fill()
    }

    public func cancel(_ videoIds: [String]) throws {
        let running = queue.runningIds
        for id in try queue.cancel(videoIds) {
            covers.delete(id)
            // A running download removes its own partial file.
            if !running.contains(id) { Disk.remove(store.part(for: id)) }
        }
    }

    public func acknowledge(_ videoIds: [String]) throws {
        try queue.acknowledge(videoIds).forEach(covers.delete)
    }

    private func fill() {
        lock.withLock {
            guard !paused else { return }
            while let run = queue.next() {
                onActive(true)
                run.attach(Task { [self] in
                    await process(run)
                    queue.release(run)
                    fill()
                    if !queue.isRunning { onActive(false) }
                })
            }
            // Someone must come back for a song that waits to be tried again.
            alarm?.cancel()
            guard !queue.isRunning, let wait = queue.readyIn() else { return }
            let next = DispatchWorkItem { [weak self] in self?.fill() }
            alarm = next
            DispatchQueue.global().asyncAfter(deadline: .now() + wait / 1000 + 0.05, execute: next)
        }
    }

    private func process(_ run: Run) async {
        let request = run.request
        let id = request.videoId
        var downloaded: String?
        do {
            let audio: DownloadedAudio
            if let file = try? store.get(AudioStore.name(for: id)) {
                audio = DownloadedAudio(file: file, itag: 140, duration: request.duration)
            } else {
                audio = try await downloader.download(id, resolve: { try await self.resolve(id) },
                                                      progress: { self.queue.progress(run, $0, $1) })
                downloaded = audio.file.audioFile
            }
            async let cover = cover(of: run)
            async let words = lyrics.fetch(title: request.title, artist: request.artist, album: request.album,
                                           duration: audio.duration ?? request.duration)
            let result = DownloadResult(file: audio.file, itag: audio.itag, duration: audio.duration,
                                        cover: await cover, lyrics: await words)
            if !run.isAborted {
                store.move(MoveItem(audioFile: audio.file.audioFile, title: request.title,
                                    artist: request.albumArtist.isEmpty ? request.artist : request.albumArtist, album: request.album))
            }
            if !queue.complete(run, result) { discard(id, downloaded) }
        } catch {
            queue.fail(run, OnlineError.from(error))
            discard(id, downloaded)
        }
    }

    /// The album cover in place of a video's picture; the original one if none is found.
    private func cover(of run: Run) async -> String? {
        let request = run.request
        var address = request.coverUrl
        if SongCover.isVideoImage(address), !run.isAborted,
           let found = await findCover(request.title, request.artist) { address = found }
        return await covers.fetch(request.videoId, address)
    }

    /// After a cancellation, removes what this run made. A requeued song keeps it.
    private func discard(_ id: String, _ downloaded: String?) {
        if queue.isWaiting(id) { return }
        covers.delete(id)
        if let downloaded { _ = try? store.delete(downloaded) }
    }
}
