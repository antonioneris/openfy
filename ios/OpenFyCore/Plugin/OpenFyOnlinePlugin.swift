import Capacitor
import UIKit
import UniformTypeIdentifiers
import WidgetKit

/// Everything that outlives the page. One for the whole app.
private final class Online {
    static let shared = Online()

    let plugins: Plugins
    let store: AudioStore
    let folder: MusicFolder
    let copies: AudioCopies
    let engine: DownloadEngine
    let library: LibraryCopy
    let listening: ListeningLog
    let player: NativePlayer
    private var background = UIBackgroundTaskIdentifier.invalid
    private var shown: (WidgetSnapshot, Data?)?

    private init() {
        let files = FileManager.default
        var root = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("openfy")
        let cache = files.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        try? files.createDirectory(at: root, withIntermediateDirectories: true)
        // Songs can be downloaded again, and would fill the iCloud backup.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? root.setResourceValues(values)

        let http = SystemHTTP()
        plugins = Plugins(root.appendingPathComponent("plugins"),
                          runtime: Bundle.main.bundleURL.appendingPathComponent("public/plugin-runtime.js"), http: http)
        folder = MusicFolder(index: root.appendingPathComponent("folder.json"), cache: cache.appendingPathComponent("import"))
        store = AudioStore(root.appendingPathComponent("audio"), folder: folder)
        copies = AudioCopies(store)
        let saved = UserDefaults.standard.integer(forKey: "downloads")
        let queue = DownloadQueue(root.appendingPathComponent("downloads.jsonl"), parallel: saved > 0 ? saved : DownloadQueue.defaultParallel)
        engine = DownloadEngine(queue: queue, plugins: plugins, store: store, covers: root.appendingPathComponent("covers"), http: http)
        library = LibraryCopy(root.appendingPathComponent("library")) { queue.snapshot.jobs }
        listening = ListeningLog(root.appendingPathComponent("listening.json"))
        player = NativePlayer(store: store, library: library, listening: listening, directory: root.appendingPathComponent("player"))
        library.onChange = { [weak self] in DispatchQueue.main.async { self?.player.libraryChanged() } }
        player.onChange = { [weak self] in self?.updateWidgets() }
        updateWidgets()
        engine.onActive = { [weak self] active in DispatchQueue.main.async { self?.keepAwake(active) } }
    }

    /// Only when something they show changed: the system limits how often they are drawn.
    private func updateWidgets() {
        let next = (player.widget, player.cover)
        if let shown, shown == next { return }
        guard let folder = WidgetSnapshot.folder, (try? next.0.write(folder, cover: next.1)) != nil else { return }
        shown = next
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// The system gives an app that was left a little time. With music playing it goes on for as long as it plays.
    private func keepAwake(_ active: Bool) {
        if !active || background != .invalid {
            if !active { letGo() }
            return
        }
        background = UIApplication.shared.beginBackgroundTask(withName: "downloads") { [weak self] in
            guard let self else { return }
            // Without music, the songs go back in line until the app is opened again.
            if self.player.state()["playing"] as? Bool != true { self.engine.pause() }
            self.letGo()
        }
    }

    private func letGo() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }
}

/// The buttons of the widgets, also with the page never opened. Main thread only.
public enum OpenFyWidgets {
    public static func perform(_ action: String) {
        if let action = WidgetAction(action) { Online.shared.player.perform(action) }
    }
}

/// Bridge for the contract in src/services/online/nativePlugin.ts.
public final class OpenFyOnlinePlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    public let identifier = "OpenFyOnlinePlugin"
    public let jsName = "OpenFyOnline"
    public let pluginMethods: [CAPPluginMethod] = [
        "search", "getArtist", "getCollection", "enqueueDownloads", "getDownloadLimit", "setDownloadLimit", "listDownloads",
        "cancelDownloads", "acknowledgeDownloads", "acknowledgeCollections", "getAudioFile", "deleteAudioFile", "pickFolder",
        "getMusicFolder", "moveDownloads", "readBackup", "writeBackup", "setQueue", "setUpNext", "playerCommand",
        "setPlayerOptions", "getPlayerState", "setTrackCover", "stopPlayback", "listListening", "acknowledgeListening",
        "saveCarLibrary", "saveCarCover", "saveCarLyrics", "listLibraryChanges", "acknowledgeLibraryChanges", "beginAudioCopy",
        "appendAudioCopy", "finishAudioCopy", "minimizeApp", "readPickedFile", "releaseFolder", "listPlugins", "previewPlugin",
        "installPlugin", "setPluginEnabled", "setPluginSettings", "removePlugin", "resolveLink", "suggest",
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private var online: Online { .shared }
    private let worker = DispatchQueue(label: "openfy.files", qos: .userInitiated)
    private var picking: CAPPluginCall?

    override public func load() {
        let online = online
        online.engine.queue.onChange = { [weak self] job in self?.notifyListeners("downloadChanged", data: Self.json(job)) }
        online.plugins.onChange = { [weak self] in self?.notifyListeners("pluginsChanged", data: online.plugins.list()) }
        online.player.onEvent = { [weak self] event, data in self?.notifyListeners(event, data: data) }
        NotificationCenter.default.addObserver(self, selector: #selector(resume), name: UIApplication.didBecomeActiveNotification, object: nil)
        resume()
    }

    @objc private func resume() { worker.async { Online.shared.engine.start() } }

    private static func json(_ job: Job) -> JSON {
        job.json(audioUri: { ((try? Online.shared.store.locate($0)) ?? URL(fileURLWithPath: "/")).absoluteString },
                 coverUri: { Online.shared.engine.cover($0).absoluteString })
    }

    // MARK: Answering

    private func reject(_ call: CAPPluginCall, _ error: Error) {
        let known = OnlineError.from(error)
        call.reject(known.code.message, known.code.rawValue, nil, known.data.json)
    }

    private func data(_ call: CAPPluginCall) -> JSON { call.options as? JSON ?? [:] }

    /// Off the main thread, in order.
    private func answer(_ call: CAPPluginCall, _ block: @escaping (Online, JSON) throws -> JSON) {
        let data = data(call)
        worker.async { [self] in
            do { call.resolve(try block(online, data)) } catch { reject(call, error) }
        }
    }

    private func fetch(_ call: CAPPluginCall, _ block: @escaping (Online, JSON) async throws -> JSON) {
        let data = data(call)
        Task { [self] in
            do { call.resolve(try await block(online, data)) } catch { reject(call, error) }
        }
    }

    private func withPlayer(_ call: CAPPluginCall, _ block: @escaping (NativePlayer, JSON) throws -> JSON) {
        let data = data(call)
        DispatchQueue.main.async { [self] in
            do { call.resolve(try block(online.player, data)) } catch { reject(call, error) }
        }
    }

    private static func json(_ file: AudioFile) throws -> JSON {
        ["audioFile": file.audioFile, "uri": try Online.shared.store.locate(file.audioFile).absoluteString,
         "mimeType": file.mimeType, "sizeBytes": file.sizeBytes]
    }

    private static func cover(_ row: JSON) throws -> Data {
        let data = try Validation.base64(row["cover"], "cover", limit: 150_000)
        if data.isEmpty { return data }
        guard data.starts(with: [0xFF, 0xD8, 0xFF]), let image = UIImage(data: data),
              image.size.width <= 320, image.size.height <= 320 else { throw OnlineError(.invalidInput, detail: "cover") }
        return data
    }

    // MARK: Search and downloads

    @objc func search(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.search($1["query"]) } }
    @objc func getArtist(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.artist($1["artistId"]) } }
    @objc func getCollection(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.collection($1["playlistId"]) } }
    @objc func suggest(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.suggest($1["query"]) } }
    @objc func resolveLink(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.link($1["url"]) } }

    // MARK: Plugins

    @objc func listPlugins(_ call: CAPPluginCall) { answer(call) { online, _ in online.plugins.list() } }
    @objc func previewPlugin(_ call: CAPPluginCall) { fetch(call) { try await $0.plugins.preview($1) } }
    @objc func installPlugin(_ call: CAPPluginCall) { answer(call) { try $0.plugins.install($1["token"]) } }
    @objc func setPluginEnabled(_ call: CAPPluginCall) {
        answer(call) { try $0.plugins.setEnabled($1["id"], try Validation.flag($1, "enabled")) }
    }
    @objc func setPluginSettings(_ call: CAPPluginCall) { answer(call) { try $0.plugins.setSettings($1["id"], $1["values"]) } }
    @objc func removePlugin(_ call: CAPPluginCall) { answer(call) { try $0.plugins.remove($1["id"]) } }

    @objc func enqueueDownloads(_ call: CAPPluginCall) {
        answer(call) { online, data in
            let collection = data["collection"].flatMap { $0 is NSNull ? nil : $0 }
            try online.engine.queue.enqueue(try Validation.downloadRequests(data["requests"]), try collection.map(Validation.collection))
            online.engine.start()
            return [:]
        }
    }

    @objc func getDownloadLimit(_ call: CAPPluginCall) { answer(call) { online, _ in ["limit": online.engine.queue.parallel] } }

    @objc func setDownloadLimit(_ call: CAPPluginCall) {
        answer(call) { online, data in
            let limit = try Validation.integer(data, "limit", max: Double(DownloadQueue.maxParallel))
            guard limit >= 1 else { throw OnlineError(.invalidInput, detail: "limit") }
            UserDefaults.standard.set(limit, forKey: "downloads")
            online.engine.limit(limit)
            return ["limit": limit]
        }
    }

    @objc func listDownloads(_ call: CAPPluginCall) {
        answer(call) { online, _ in
            let (jobs, collections) = online.engine.queue.snapshot
            return ["jobs": jobs.map(Self.json), "collections": collections.map(\.json)]
        }
    }

    @objc func cancelDownloads(_ call: CAPPluginCall) {
        answer(call) { try $0.engine.cancel(try Validation.videoIds($1["videoIds"])); return [:] }
    }

    @objc func acknowledgeDownloads(_ call: CAPPluginCall) {
        answer(call) { try $0.engine.acknowledge(try Validation.videoIds($1["videoIds"])); return [:] }
    }

    @objc func acknowledgeCollections(_ call: CAPPluginCall) {
        answer(call) { try $0.engine.queue.acknowledgeCollections(try Validation.collectionIds($1["collectionIds"])); return [:] }
    }

    // MARK: Files

    @objc func getAudioFile(_ call: CAPPluginCall) {
        answer(call) { try Self.json(try $0.store.get(try Validation.audioFile($1["audioFile"]))) }
    }

    @objc func deleteAudioFile(_ call: CAPPluginCall) {
        answer(call) { ["freedBytes": try $0.store.delete(try Validation.audioFile($1["audioFile"]))] }
    }

    @objc func beginAudioCopy(_ call: CAPPluginCall) {
        answer(call) {
            try $0.copies.begin(try Validation.id($1, "trackId"), name: $1["fileName"],
                                size: try Validation.integer($1, "sizeBytes", max: AudioCopies.maxSize))
            return [:]
        }
    }

    @objc func appendAudioCopy(_ call: CAPPluginCall) {
        answer(call) {
            try $0.copies.append(try Validation.id($1, "trackId"), offset: try Validation.integer($1, "offset", max: AudioCopies.maxSize),
                                 data: try Validation.base64($1["data"], "data", limit: AudioCopies.maxChunk))
            return [:]
        }
    }

    @objc func finishAudioCopy(_ call: CAPPluginCall) {
        answer(call) { try Self.json(try $0.copies.finish(try Validation.id($1, "trackId"), sha256: $1["sha256"])) }
    }

    // MARK: Music folder

    @objc func pickFolder(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            // The one before was left open: it counts as cancelled.
            picking?.resolve(["folder": NSNull()])
            picking = call
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
            picker.delegate = self
            picker.presentationController?.delegate = self
            guard let screen = bridge?.viewController else { return picked(nil) }
            screen.present(picker, animated: true)
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { picked(urls.first) }
    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { picked(nil) }
    public func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { picked(nil) }

    private func picked(_ url: URL?) {
        guard let call = picking else { return }
        picking = nil
        guard let url else { return call.resolve(["folder": NSNull()]) }
        answer(call) { online, _ in try online.folder.select(url) }
    }

    @objc func getMusicFolder(_ call: CAPPluginCall) { answer(call) { online, _ in online.folder.status() } }

    @objc func moveDownloads(_ call: CAPPluginCall) {
        answer(call) { try Validation.moveItems($1["items"]).forEach($0.store.move); return [:] }
    }

    @objc func readBackup(_ call: CAPPluginCall) { answer(call) { online, _ in online.folder.readBackup() } }

    @objc func writeBackup(_ call: CAPPluginCall) {
        answer(call) { ["revision": try $0.folder.writeBackup($1["backup"], revision: $1["revision"])] }
    }

    @objc func readPickedFile(_ call: CAPPluginCall) {
        answer(call) {
            let (file, type) = try $0.folder.read(try Validation.fileId($1["fileId"]))
            return ["uri": file.absoluteString, "mimeType": type]
        }
    }

    @objc func releaseFolder(_ call: CAPPluginCall) { answer(call) { online, _ in online.folder.release(); return [:] } }

    // MARK: Player

    @objc func setQueue(_ call: CAPPluginCall) {
        withPlayer(call) { player, data in
            let items = try Validation.items(data["items"])
            player.replace(items, index: try Validation.index(data, size: items.count), position: try Validation.position(data),
                           play: try Validation.flag(data, "play"))
            return player.state()
        }
    }

    @objc func setUpNext(_ call: CAPPluginCall) { withPlayer(call) { $0.setUpNext(try Validation.items($1["items"])); return [:] } }
    @objc func playerCommand(_ call: CAPPluginCall) { withPlayer(call) { try $0.command($1); return $0.state() } }
    @objc func setPlayerOptions(_ call: CAPPluginCall) { withPlayer(call) { $0.set(try Validation.options($1)); return [:] } }
    @objc func getPlayerState(_ call: CAPPluginCall) { withPlayer(call) { player, _ in player.state(includeItems: true) } }
    @objc func stopPlayback(_ call: CAPPluginCall) { withPlayer(call) { player, _ in player.stop(); return [:] } }

    @objc func setTrackCover(_ call: CAPPluginCall) {
        withPlayer(call) { $0.setCover(try Validation.id($1, "trackId"), try Self.cover($1)); return [:] }
    }

    @objc func listListening(_ call: CAPPluginCall) { answer(call) { online, _ in ["entries": online.listening.json] } }

    @objc func acknowledgeListening(_ call: CAPPluginCall) {
        answer(call) { try $0.listening.acknowledge(try Validation.entryIds($1["entryIds"])); return [:] }
    }

    // MARK: Copy of the library

    @objc func saveCarLibrary(_ call: CAPPluginCall) { answer(call) { try $0.library.save($1["library"]) } }
    @objc func saveCarLyrics(_ call: CAPPluginCall) { answer(call) { try $0.library.saveLyrics($1["lyrics"]); return [:] } }

    @objc func saveCarCover(_ call: CAPPluginCall) {
        answer(call) { try $0.library.saveCover($1["coverKey"], try Self.cover($1)); return [:] }
    }

    // Only a car screen of its own could like a song, and the iPhone has none.
    @objc func listLibraryChanges(_ call: CAPPluginCall) { call.resolve(["changes": [JSON]()]) }
    @objc func acknowledgeLibraryChanges(_ call: CAPPluginCall) { call.resolve() }
    // An iPhone app cannot leave the screen by itself.
    @objc func minimizeApp(_ call: CAPPluginCall) { call.resolve() }
}
