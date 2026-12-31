import Foundation

/// Runs the plugin that is on, as docs/plugins/hospedeiro.md says.
public final class Plugins {
    private static let maxRequests = 400
    private static let maxPackage = 3 << 19

    let store: PluginStore
    private let runtime: URL
    private let http: HTTP
    private let timeout: TimeInterval
    private let lock = NSLock()
    private var trusted: Sandbox?
    private var plugin: (turn: Int, sandbox: Sandbox)?
    private var calls = 0
    /// Told when the installed plugins or their settings change.
    public var onChange: () -> Void = {}
    /// For the download queue, which waits for a plugin.
    var onAudio: () -> Void = {}

    public init(_ folder: URL, runtime: URL, http: HTTP, timeout: TimeInterval = 180) {
        store = PluginStore(folder)
        self.runtime = runtime
        self.http = http
        self.timeout = timeout
    }

    // MARK: Calls

    public func search(_ query: Any?) async throws -> JSON { try await call("search", ["query": try Validation.query(query)]) }
    public func suggest(_ query: Any?) async throws -> JSON { try await call("suggest", ["query": try Validation.query(query)]) }
    public func artist(_ id: Any?) async throws -> JSON { try await call("artist", ["id": try Validation.artistId(id)]) }
    public func collection(_ id: Any?) async throws -> JSON { try await call("collection", ["id": try Validation.playlistId(id)]) }
    public func link(_ url: Any?) async throws -> JSON { try await call("link", ["url": try Validation.url(url)]) }

    public var hasAudio: Bool { store.active?.manifest.capabilities.contains("audio") == true }

    func resolveAudio(_ request: DownloadRequest) async throws -> ResolvedAudio {
        let (value, hosts, turn) = try await run("audio", [
            "id": request.videoId, "title": request.title, "artist": request.artist, "album": request.album,
            "duration": orNull(request.duration), "formats": ResolvedAudio.formats,
        ])
        guard let url = value["url"] as? String, let format = value["format"] as? String,
              ResolvedAudio.formats.contains(format) else { throw OnlineError(.extractorOutdated, detail: "no address") }
        return ResolvedAudio(url: url, format: format, headers: PluginNet.headers(value["headers"]), size: value["size"] as? Int,
                             version: value["version"] as? Int ?? 0, duration: value["duration"] as? Int, hosts: hosts,
                             current: { [store] in store.turn == turn })
    }

    func call(_ kind: String, _ args: JSON) async throws -> JSON { try await run(kind, args).0 }

    private static let changedPlugin = OnlineError(.noPlugin, detail: "plugin changed")

    /// The cleaned answer, the servers of the plugin that gave it, and which turn of it that was.
    private func run(_ kind: String, _ args: JSON) async throws -> (JSON, [String], Int) {
        guard let (package, turn) = store.current, package.manifest.capabilities.contains(kind) else { throw OnlineError(.noPlugin) }
        let sandbox = try sandbox(for: package, turn: turn)
        let key = lock.withLock { () -> Int in
            calls += 1
            return calls
        }
        let hosts = package.manifest.hosts
        let deadline = Date().addingTimeInterval(timeout)
        func expired() -> OnlineError { sandbox.close(OnlineError(.interrupted, detail: "plugin timeout")) }
        _ = try await sandbox.run("start", [try Self.text(["call": key, "kind": kind, "args": args, "settings": package.settings])],
                                  deadline: deadline)
        var made = 0
        while true {
            try Task.checkCancellation()
            if Date() >= deadline { throw expired() }
            let step = try Self.object(try await sandbox.run("take", [key], deadline: deadline))
            if let result = step["result"] as? JSON {
                if let error = result["error"] as? JSON { throw Self.error(error) }
                let input = try Self.text(["kind": kind, "value": result["value"] ?? NSNull(), "input": args])
                let cleaned = try await checked("clean", input)
                guard store.turn == turn else { throw Self.changedPlugin }
                return (cleaned, hosts, turn)
            }
            let requests = step["requests"] as? [JSON] ?? []
            if requests.isEmpty {
                try await Task.sleep(nanoseconds: 50_000_000)
                continue
            }
            made += requests.count
            if made > Self.maxRequests { throw expired() }
            let answers = await PluginNet.answer(requests, http, hosts: hosts, deadline: deadline)
            if Date() >= deadline { throw expired() }
            _ = try await sandbox.run("deliver", [try Self.text(["call": key, "answers": answers])], deadline: deadline)
        }
    }

    /// Never makes a context for a plugin that is no longer the one that is on.
    func sandbox(for package: PluginPackage, turn: Int) throws -> Sandbox {
        let script = try source()
        return try lock.withLock {
            guard store.turn == turn else { throw Self.changedPlugin }
            if let plugin, plugin.turn == turn, !plugin.sandbox.isClosed { return plugin.sandbox }
            plugin?.sandbox.close(Self.changedPlugin)
            let sandbox = Sandbox([script, package.code])
            plugin = (turn, sandbox)
            return sandbox
        }
    }

    private func source() throws -> String {
        do { return try String(contentsOf: runtime, encoding: .utf8) } catch {
            throw OnlineError(.unknown, detail: "no plugin runtime")
        }
    }

    /// `check` or `clean`, in the context that never sees plugin code.
    private func checked(_ method: String, _ input: String) async throws -> JSON {
        let script = try source()
        let sandbox = lock.withLock { () -> Sandbox in
            if let trusted, !trusted.isClosed { return trusted }
            let made = Sandbox([script])
            trusted = made
            return made
        }
        let answer = try Self.object(try await sandbox.run(method, [input], deadline: Date().addingTimeInterval(30)))
        if let error = answer["error"] as? JSON { throw Self.error(error) }
        guard let value = answer["value"] as? JSON else { throw OnlineError(.extractorOutdated, detail: "no value") }
        return value
    }

    /// The codes JavaScript may answer; the others are the app's to give.
    private static let codes: Set<ErrorCode> = [.offline, .unavailable, .rateLimited, .extractorOutdated,
                                                .interrupted, .invalidInput, .unsupportedFormat]

    private static func error(_ row: JSON) -> OnlineError {
        OnlineError((row["code"] as? String).flatMap(ErrorCode.init).flatMap { codes.contains($0) ? $0 : nil } ?? .extractorOutdated,
                    detail: String((row["detail"] as? String ?? "").prefix(300)))
    }

    private static func text(_ value: JSON) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: value), as: UTF8.self)
    }

    private static func object(_ text: String) throws -> JSON {
        guard let value = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? JSON else {
            throw OnlineError(.extractorOutdated, detail: "not JSON")
        }
        return value
    }

    // MARK: Installed plugins

    public func list() -> JSON { store.list }

    /// `{data}`, `{url}` or `{updateOf}`; the preview is null when there is nothing newer.
    public func preview(_ source: JSON) async throws -> JSON {
        store.forgetPreview()
        let text: String
        var update: PluginManifest?
        if let data = source["data"] as? String {
            text = data
        } else if let url = source["url"] {
            text = try await fetch(try Validation.url(url))
        } else if let id = source["updateOf"] as? String, let old = store.package(id)?.manifest, !old.updateUrl.isEmpty {
            update = old
            text = try await fetch(old.updateUrl)
        } else {
            throw OnlineError.invalid("source")
        }
        guard text.utf8.count <= Self.maxPackage else { throw OnlineError.invalid("Este plugin é grande demais.") }
        let value = try await checked("check", text)
        guard let raw = value["manifest"] as? JSON, let code = value["code"] as? String,
              let manifest = try? JSONDecoder().decode(PluginManifest.self, from: JSONSerialization.data(withJSONObject: raw))
        else { throw OnlineError.invalid("manifest") }
        if let update {
            guard manifest.id == update.id else { throw OnlineError.invalid("A atualização é de outro plugin.") }
            guard Self.newer(manifest.version, than: update.version) else { return ["preview": NSNull()] }
        }
        // A throwaway context: the code must load and do what the manifest says.
        let trial = Sandbox([try self.source(), code])
        let ready: [Substring]
        do {
            ready = try await trial.run("ready", deadline: Date().addingTimeInterval(min(timeout, 10))).split(separator: ",")
        } catch {
            throw OnlineError.invalid("O código do plugin não carrega: \(OnlineError.from(error).data.detail ?? "")")
        }
        guard manifest.capabilities.allSatisfy({ ready.contains(Substring($0)) }) else {
            throw OnlineError.invalid("O plugin não faz tudo o que declara em \"capabilities\".")
        }
        return ["preview": store.preview(PluginPackage(manifest: manifest, code: code, sha256: Disk.sha256(Data(text.utf8))))]
    }

    public func install(_ token: Any?) throws -> JSON {
        guard let token = token as? String else { throw OnlineError.invalid("token") }
        try store.install(token)
        return changed()
    }

    public func setEnabled(_ id: Any?, _ enabled: Bool) throws -> JSON {
        guard let id = id as? String else { throw OnlineError.invalid("id") }
        try store.setEnabled(id, enabled)
        return changed()
    }

    public func setSettings(_ id: Any?, _ values: Any?) throws -> JSON {
        guard let id = id as? String else { throw OnlineError.invalid("id") }
        guard let values = values as? [String: String] else { throw OnlineError.invalid("values") }
        try store.setSettings(id, values)
        return changed()
    }

    public func remove(_ id: Any?) throws -> JSON {
        guard let id = id as? String else { throw OnlineError.invalid("id") }
        try store.remove(id)
        return changed()
    }

    private func changed() -> JSON {
        lock.withLock {
            if let plugin, plugin.turn != store.turn {
                plugin.sandbox.close(Self.changedPlugin)
                self.plugin = nil
            }
        }
        onChange()
        onAudio()
        return store.list
    }

    /// A package from any public server.
    private func fetch(_ address: String) async throws -> String {
        let response: HTTPURLResponse
        let data: Data
        do {
            (response, data, _) = try await PluginNet.send(http, address, headers: ["User-Agent": "OpenFy"], limit: Self.maxPackage,
                                                           deadline: Date().addingTimeInterval(30), allowed: Validation.isPublicUrl)
        } catch { throw OnlineError.from(error) }
        guard response.statusCode == 200 else {
            throw OnlineError(.unavailable, ErrorData(detail: "download", httpStatus: response.statusCode))
        }
        guard let text = String(data: data, encoding: .utf8) else { throw OnlineError.invalid("Este arquivo não é um plugin do OpenFy.") }
        return text
    }

    private static func newer(_ version: String, than other: String) -> Bool {
        let numbers = { (text: String) in text.split(separator: ".").map { Int($0) ?? 0 } }
        return numbers(other).lexicographicallyPrecedes(numbers(version))
    }
}
