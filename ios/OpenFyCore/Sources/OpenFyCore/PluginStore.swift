import Foundation

struct PluginSetting: Codable {
    var key: String
    var label: String
    var help: String
    var secret: Bool
}

struct PluginManifest: Codable {
    var id: String
    var name: String
    var version: String
    var apiVersion: Int
    var author: String
    var description: String
    var homepage: String
    var updateUrl: String
    var capabilities: [String]
    var hosts: [String]
    var settings: [PluginSetting]

    var json: JSON {
        ["id": id, "name": name, "version": version, "apiVersion": apiVersion, "author": author,
         "description": description, "homepage": homepage, "updateUrl": updateUrl, "capabilities": capabilities,
         "hosts": hosts, "settings": settings.map { ["key": $0.key, "label": $0.label, "help": $0.help, "secret": $0.secret] as JSON }]
    }
}

struct PluginPackage: Codable {
    var manifest: PluginManifest
    var code: String
    var settings: [String: String] = [:]
    /// Of the package text; also the token of its preview.
    var sha256: String
}

/// The installed plugins, one file each, and which one is on.
final class PluginStore {
    private let folder: URL
    private let lock = NSLock()
    private var packages: [String: PluginPackage] = [:]
    private var on: String?
    private var shown: PluginPackage?
    /// Changes whenever the plugin that is on changes: what began before belongs to another one.
    private var turns = 0

    init(_ folder: URL) {
        self.folder = folder
        for file in Disk.contents(folder) where file.lastPathComponent.hasSuffix(".plugin.json") {
            if let package = Disk.load(PluginPackage.self, from: file) { packages[package.manifest.id] = package }
        }
        on = (try? String(contentsOf: folder.appendingPathComponent("enabled"), encoding: .utf8)).flatMap { packages[$0] == nil ? nil : $0 }
    }

    var active: PluginPackage? { current?.package }
    var current: (package: PluginPackage, turn: Int)? {
        lock.withLock { on.flatMap { packages[$0] }.map { ($0, turns) } }
    }
    var turn: Int { lock.withLock { turns } }

    func package(_ id: String) -> PluginPackage? { lock.withLock { packages[id] } }

    var list: JSON {
        lock.withLock {
            ["plugins": packages.values.sorted { $0.manifest.id < $1.manifest.id }.map { package -> JSON in
                var values: [String: String] = [:]
                var filled: [String] = []
                for field in package.manifest.settings {
                    let value = package.settings[field.key] ?? ""
                    values[field.key] = field.secret ? "" : value
                    if !value.isEmpty { filled.append(field.key) }
                }
                return package.manifest.json.merging(["enabled": on == package.manifest.id, "values": values, "filled": filled]) { $1 }
            }]
        }
    }

    func forgetPreview() { lock.withLock { shown = nil } }

    /// Remembers the package: only this one can be installed next.
    func preview(_ package: PluginPackage) -> JSON {
        lock.withLock {
            shown = package
            let old = packages[package.manifest.id]?.manifest
            let added = old.map { old in
                package.manifest.hosts.filter { host in
                    !old.hosts.contains { $0 == host || ($0.hasPrefix("*.") && host.hasSuffix(String($0.dropFirst()))) }
                }
            } ?? []
            return ["manifest": package.manifest.json, "token": package.sha256,
                    "installedVersion": orNull(old?.version), "newHosts": added]
        }
    }

    /// A new plugin is turned on; an update keeps being on or off, and its settings.
    func install(_ token: String) throws {
        try lock.withLock {
            guard var package = shown, package.sha256 == token else { throw OnlineError.invalid("token") }
            let id = package.manifest.id
            let old = packages[id]
            // A value only stays in a field that is as secret as before.
            package.settings = (old?.settings ?? [:]).filter { key, _ in
                let now = package.manifest.settings.first { $0.key == key }?.secret
                return now != nil && now == old?.manifest.settings.first { $0.key == key }?.secret
            }
            try save(package)
            packages[id] = package
            shown = nil
            if old == nil { try turn(to: id) }
            else if on == id && old?.sha256 != package.sha256 { turns += 1 }
        }
    }

    func setEnabled(_ id: String, _ enabled: Bool) throws {
        try lock.withLock {
            guard packages[id] != nil else { throw OnlineError.invalid("id") }
            if enabled { try turn(to: id) }
            else if on == id { try turn(to: nil) }
        }
    }

    func setSettings(_ id: String, _ values: [String: String]) throws {
        try lock.withLock {
            guard var package = packages[id] else { throw OnlineError.invalid("id") }
            let keys = Set(package.manifest.settings.map(\.key))
            for (key, value) in values {
                guard keys.contains(key), value.utf16.count <= 500 else { throw OnlineError.invalid("values") }
                package.settings[key] = value.isEmpty ? nil : value
            }
            try save(package)
            packages[id] = package
        }
    }

    func remove(_ id: String) throws {
        try lock.withLock {
            guard packages[id] != nil else { throw OnlineError.invalid("id") }
            if on == id { try turn(to: nil) }
            try FileManager.default.removeItem(at: file(id))
            packages[id] = nil
        }
    }

    // The id was checked by the runtime, so it cannot leave the folder.
    private func file(_ id: String) -> URL { folder.appendingPathComponent("\(id).plugin.json") }

    private func save(_ package: PluginPackage) throws { try Disk.save(package, to: file(package.manifest.id)) }

    private func turn(to id: String?) throws {
        try Disk.makeFolder(folder)
        try Data((id ?? "").utf8).write(to: folder.appendingPathComponent("enabled"), options: .atomic)
        if on != id { turns += 1 }
        on = id
    }
}
