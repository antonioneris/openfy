import Foundation

public enum MusicNames {
    static func clean(_ value: String, _ fallback: String) -> String {
        var name = value.replacingOccurrences(of: "[/\\\\:*?\"<>|\\p{Cc}\\p{Cf}]", with: " ", options: .regularExpression)
            .replacingOccurrences(of: "\\.{2,}", with: " ", options: .regularExpression)
        let edges = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "."))
        name = String(name.trimmingCharacters(in: edges).prefix(56)).trimmingCharacters(in: edges)
        return name.isEmpty ? fallback : name
    }

    static func unique(_ title: String, _ ext: String, taken: Set<String>) -> String {
        let base = clean(title, "Sem título")
        var name = "\(base).\(ext)"
        var number = 2
        while taken.contains(name.lowercased()) {
            name = "\(base) (\(number)).\(ext)"
            number += 1
        }
        return name
    }

    /// A path inside a folder, that cannot leave it.
    static func isRelative(_ path: String) -> Bool {
        !path.isEmpty && path.utf16.count <= 4096 && path.components(separatedBy: "/").allSatisfy {
            !$0.trimmingCharacters(in: .whitespaces).isEmpty && $0 != "." && $0 != ".." && $0.utf8.count <= 255 &&
                !$0.contains("\\") && Validation.withoutControl($0) == $0
        }
    }
}

/// The copy of playlists, likes and counts kept in the music folder. Same file as on
/// Android, so a folder taken from one phone to the other works.
enum LibraryBackup {
    static let maxBytes = 8 * 1024 * 1024
    static let maxTracks = 20_000

    static func validate(_ input: JSON, fromDisk: Bool) throws -> JSON {
        func text(_ row: JSON, _ key: String, _ limit: Int = 1000) throws -> String {
            guard let value = row[key] as? String, value.utf16.count <= limit, !value.contains("\0") else { throw OnlineError.invalid("backup") }
            return value
        }
        /// A song of the online list of a playlist.
        func online(_ song: JSON) throws -> JSON {
            let cover = song["coverUrl"] as? String ?? ""
            var clean: JSON = ["id": try Validation.videoId(song["id"]), "name": try text(song, "name"), "artist": try text(song, "artist"),
                               "duration": Validation.has(song, "duration") ? try Validation.number(song, "duration", max: Validation.maxDuration) : NSNull(),
                               "coverUrl": Validation.isImageUrl(cover) ? cover : ""]
            if Validation.has(song, "album") { clean["album"] = try text(song, "album") }
            return clean
        }
        guard try Validation.integer(input, "version", max: 1) == 1 else { throw OnlineError.invalid("backup") }
        var ids = Set<String>(), files = Set<String>(), lists = Set<String>()
        let tracks = try Validation.rows(input["tracks"], "tracks", max: maxTracks).map { row -> JSON in
            let id = try Validation.id(row, "id")
            guard ids.insert(id).inserted else { throw OnlineError.invalid("backup") }
            var clean: JSON = [
                "id": id, "favorite": try Validation.flag(row, "favorite"),
                "playCount": Int(try Validation.number(row, "playCount", max: 2_147_483_647)),
                "lastPlayed": Int(try Validation.number(row, "lastPlayed", max: 9e15)),
            ]
            guard Validation.has(row, "audioFile") else {
                let path = try text(row, "path", 4096)
                guard MusicNames.isRelative(path) else { throw OnlineError.invalid("backup") }
                clean["path"] = path
                return clean
            }
            let file = try Validation.audioFile(row["audioFile"]), video = try Validation.videoId(row["videoId"])
            guard files.insert(file).inserted, file.hasPrefix("\(video).") else { throw OnlineError.invalid("backup") }
            clean["audioFile"] = file
            clean["videoId"] = video
            for key in ["title", "artist", "album"] { clean[key] = try text(row, key) }
            clean["duration"] = try Validation.number(row, "duration", max: Validation.maxDuration)
            if Validation.has(row, "albumArtist") { clean["albumArtist"] = try text(row, "albumArtist") }
            if Validation.has(row, "lyrics") { clean["lyrics"] = try text(row, "lyrics", 16_000) }
            if fromDisk {
                let path = try text(row, "path", 4096), checksum = try text(row, "checksum")
                let size = Int(try Validation.number(row, "size", max: 9e15))
                guard MusicNames.isRelative(path), path.filter({ $0 == "/" }).count == 2, size > 0,
                      Validation.matches(checksum, "[a-f0-9]{64}") else { throw OnlineError.invalid("backup") }
                clean["path"] = path
                clean["checksum"] = checksum
                clean["size"] = size
            }
            return clean
        }
        let playlists = try Validation.rows(input["playlists"], "playlists").map { row -> JSON in
            let id = try Validation.id(row, "id")
            guard lists.insert(id).inserted else { throw OnlineError.invalid("backup") }
            var clean: JSON = ["id": id, "name": try text(row, "name"),
                               "trackIds": try Validation.strings(row["trackIds"], "trackIds", max: maxTracks).filter(ids.contains)]
            if Validation.has(row, "ytPlaylistId") { clean["ytPlaylistId"] = try Validation.playlistId(row["ytPlaylistId"]) }
            if let sources = row["sourceTracks"] as? [Any] {
                // They only say what is missing, so a bad one is left out.
                clean["sourceTracks"] = sources.prefix(Validation.maxItems).compactMap { source -> JSON? in
                    guard let song = source as? JSON else { return nil }
                    return try? online(song)
                }
            }
            return clean
        }
        return ["version": 1, "tracks": tracks, "playlists": playlists]
    }
}

/// The folder the user picked in Files. Downloads move there, as Artist/Album/Song,
/// and a copy of the library is kept at its root. Its address is a bookmark, which
/// the system honours again after the app closes.
public final class MusicFolder {
    static let backup = "openfy-backup.json"

    private struct Entry: Codable, Equatable {
        var tree: String
        var path: String
        var size: Int
        var checksum: String
    }

    private struct Saved: Codable {
        var tree: String?
        var name: String?
        /// Bookmarks by id: songs may still be in a folder picked before.
        var trees: [String: Data] = [:]
        var entries: [String: Entry] = [:]
    }

    private struct Picked { var file: URL; var name: String; var folder: String; var size: Int; var modified: Double }

    private let index: URL
    private let cache: URL
    private let lock = NSRecursiveLock()
    private var saved: Saved
    private var open: [String: URL] = [:]
    private var picked: [String: Picked] = [:]
    private var revision: String?
    private var restored = false
    /// The song playing stays where it is.
    private var pinned: String?
    /// Apart from `lock`, so that the player never waits for a folder being read.
    private let pin = NSLock()

    public init(index: URL, cache: URL) {
        self.index = index
        self.cache = cache
        saved = Disk.load(Saved.self, from: index) ?? Saved()
        clearCache()
    }

    private func save() throws { try Disk.save(saved, to: index) }

    /// The folder, if it can still be reached.
    private func root(_ id: String) -> URL? {
        if let known = open[id] { return FileManager.default.fileExists(atPath: known.path) ? known : nil }
        var stale = false
        guard let bookmark = saved.trees[id],
              let url = try? URL(resolvingBookmarkData: bookmark, bookmarkDataIsStale: &stale) else { return nil }
        _ = url.startAccessingSecurityScopedResource()
        guard FileManager.default.fileExists(atPath: url.path) else {
            url.stopAccessingSecurityScopedResource()
            return nil
        }
        if stale, let fresh = try? url.bookmarkData() {
            saved.trees[id] = fresh
            try? save()
        }
        open[id] = url
        return url
    }

    private func dropUnused() {
        for id in saved.trees.keys where id != saved.tree && !saved.entries.values.contains(where: { $0.tree == id }) {
            saved.trees[id] = nil
            open.removeValue(forKey: id)?.stopAccessingSecurityScopedResource()
        }
    }

    public func status() -> JSON {
        lock.withLock {
            guard let id = saved.tree else { return ["folder": NSNull()] }
            return ["folder": ["name": saved.name ?? "Pasta", "available": root(id) != nil] as JSON]
        }
    }

    // MARK: Picking

    /// Remembers the folder and answers with its songs and its copy of the library.
    public func select(_ url: URL) throws -> JSON {
        try lock.withLock {
            let access = url.startAccessingSecurityScopedResource()
            do {
                let files = scan(url)
                let known = saved.trees.keys.first { root($0)?.standardizedFileURL == url.standardizedFileURL }
                let id = known ?? UUID().uuidString
                let before = saved
                saved.trees[id] = try url.bookmarkData()
                saved.tree = id
                saved.name = url.lastPathComponent
                do { try save() } catch {
                    saved = before
                    throw error
                }
                if known == nil { open[id] = url } else if access { url.stopAccessingSecurityScopedResource() }
                dropUnused()
                let backup = readBackup(id, files)
                let ours = Set(saved.entries.values.filter { $0.tree == id }.map(\.path))
                let session = String(UUID().uuidString.lowercased().prefix(8))
                picked = [:]
                clearCache()
                var rows: [JSON] = []
                for (number, file) in files.enumerated() where !ours.contains(Self.path(file)) {
                    let fileId = "\(session)-\(number)"
                    picked[fileId] = file
                    rows.append(["fileId": fileId, "name": file.name, "folder": file.folder,
                                 "sizeBytes": file.size, "lastModified": file.modified])
                }
                return backup.merging(["folder": ["name": url.lastPathComponent, "files": rows] as JSON]) { $1 }
            } catch {
                if access && !open.values.contains(url) { url.stopAccessingSecurityScopedResource() }
                throw OnlineError.from(error)
            }
        }
    }

    private static func path(_ file: Picked) -> String { file.folder.isEmpty ? file.name : "\(file.folder)/\(file.name)" }

    /// Audio and .lrc files, subfolders included.
    private func scan(_ root: URL) -> [Picked] {
        var files: [Picked] = []
        var folders: [(url: URL, path: String, depth: Int)] = [(root, "", 0)]
        var seen = 0
        while !folders.isEmpty && files.count < Validation.maxFiles && seen < 5000 {
            let (folder, path, depth) = folders.removeFirst()
            seen += 1
            let keys: Set<URLResourceKey> = [.isDirectoryKey, .isSymbolicLinkKey, .fileSizeKey, .contentModificationDateKey]
            let children = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
            for child in children {
                let name = child.lastPathComponent
                guard let values = try? child.resourceValues(forKeys: keys), values.isSymbolicLink != true else { continue }
                if values.isDirectory == true {
                    if !name.hasPrefix(".") && depth < 20 { folders.append((child, path.isEmpty ? name : "\(path)/\(name)", depth + 1)) }
                } else if FileTypes.isWanted(name) && files.count < Validation.maxFiles {
                    files.append(Picked(file: child, name: name, folder: path, size: values.fileSize ?? 0,
                                        modified: ((values.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1000).rounded()))
                }
            }
        }
        return files.sorted { ($0.folder.lowercased(), $0.name.lowercased()) < ($1.folder.lowercased(), $1.name.lowercased()) }
    }

    /// Copies one file to the cache, where the page can read it, replacing the last copy.
    public func read(_ fileId: String) throws -> (URL, String) {
        try lock.withLock {
            guard let file = picked[try Validation.fileId(fileId)] else { throw OnlineError(.notFound) }
            clearCache()
            do {
                try Disk.makeFolder(cache)
                // Named by the id, never by the name in the folder.
                let target = cache.appendingPathComponent("\(fileId).\(FileTypes.ext(file.name))")
                try copy(file.file, to: target)
                return (target, FileTypes.mimeType(file.name))
            } catch {
                if !FileManager.default.fileExists(atPath: file.file.path) { throw OnlineError(.notFound) }
                throw OnlineError.from(error)
            }
        }
    }

    /// Coordinated, so that a file still in iCloud is brought down first.
    private func copy(_ source: URL, to target: URL) throws {
        var problem: NSError?
        var failure: Error?
        NSFileCoordinator().coordinate(readingItemAt: source, options: .withoutChanges, error: &problem) { url in
            do { try FileManager.default.copyItem(at: url, to: target) } catch { failure = error }
        }
        if let error = problem ?? failure { throw error }
    }

    public func release() {
        lock.withLock {
            picked = [:]
            clearCache()
        }
    }

    private func clearCache() { Disk.contents(cache).forEach(Disk.remove) }

    // MARK: Songs

    public func pin(_ name: String?) { pin.withLock { pinned = name } }

    public func locate(_ name: String) -> URL? {
        lock.withLock {
            guard let entry = saved.entries[name], let root = root(entry.tree) else { return nil }
            let file = root.appendingPathComponent(entry.path)
            // Another app may have edited the tags, which changes the size.
            return (Disk.size(file) ?? 0) > 0 ? file : nil
        }
    }

    func delete(_ name: String) throws -> Int {
        try lock.withLock {
            guard let entry = saved.entries[name] else { return 0 }
            let file = locate(name)
            let size = file.flatMap(Disk.size) ?? 0
            // A file changed by another app is no longer ours to delete.
            if let file, size == entry.size, try Disk.sha256(of: file) == entry.checksum {
                try FileManager.default.removeItem(at: file)
            }
            // One out of reach must not keep the song in the library.
            let before = saved
            saved.entries[name] = nil
            dropUnused()
            do { try save() } catch {
                saved = before
                throw error
            }
            return size
        }
    }

    func move(_ item: MoveItem, from source: URL) throws {
        try lock.withLock {
            guard let id = saved.tree, item.audioFile != pin.withLock({ pinned }), let size = Disk.size(source), size > 0 else { return }
            guard let root = root(id) else { throw OnlineError(.notFound) }
            let checksum = try Disk.sha256(of: source)
            if let old = saved.entries[item.audioFile], locate(item.audioFile) != nil {
                if old.size == size && old.checksum == checksum { Disk.remove(source) }
                return
            }
            let place = "\(MusicNames.clean(item.artist, "Artista desconhecido"))/\(MusicNames.clean(item.album, "Álbum desconhecido"))"
            let folder = root.appendingPathComponent(place)
            try Disk.makeFolder(folder)
            let taken = Set(Disk.contents(folder).map { $0.lastPathComponent.lowercased() })
            let name = MusicNames.unique(item.title, FileTypes.ext(item.audioFile), taken: taken)
            let target = folder.appendingPathComponent(name)
            let before = saved
            do {
                try FileManager.default.copyItem(at: source, to: target)
                guard try Disk.sha256(of: target) == checksum else { throw OnlineError(.unknown, detail: "copy differs") }
                saved.entries[item.audioFile] = Entry(tree: id, path: "\(place)/\(name)", size: size, checksum: checksum)
                dropUnused()
                try save()
            } catch {
                saved = before
                Disk.remove(target)
                throw error
            }
            Disk.remove(source)
        }
    }

    // MARK: Copy of the library

    public func readBackup() -> JSON {
        lock.withLock {
            guard let id = saved.tree else { return ["backup": NSNull(), "revision": ""] }
            return readBackup(id, nil)
        }
    }

    private func readBackup(_ id: String, _ files: [Picked]?) -> JSON {
        restored = false
        do {
            guard let root = root(id) else { throw OnlineError(.notFound) }
            let data = try current(root)
            revision = data.map(Disk.sha256)
            var backup: Any = NSNull()
            if let data {
                guard let raw = try JSONSerialization.jsonObject(with: data) as? JSON else { throw OnlineError.invalid("backup") }
                backup = try restore(id, try LibraryBackup.validate(raw, fromDisk: true), files ?? scan(root))
            }
            restored = true
            return ["revision": revision ?? "", "backup": backup]
        } catch {
            return ["backupError": true, "backup": NSNull(), "revision": ""]
        }
    }

    private func current(_ root: URL) throws -> Data? {
        let file = root.appendingPathComponent(Self.backup)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        guard let size = Disk.size(file), size <= LibraryBackup.maxBytes else { throw OnlineError.invalid("backup") }
        return try Data(contentsOf: file)
    }

    /// Finds the songs of the copy in the folder; the ones not there are marked missing.
    private func restore(_ id: String, _ backup: JSON, _ files: [Picked]) throws -> JSON {
        let byPath = Dictionary(files.map { (Self.path($0).precomposedStringWithCanonicalMapping, $0) }) { first, _ in first }
        var used = Set(saved.entries.values.filter { $0.tree == id }.map(\.path))
        let before = saved
        var rows = backup["tracks"] as? [JSON] ?? []
        for number in rows.indices {
            guard let name = rows[number]["audioFile"] as? String, let path = rows[number]["path"] as? String,
                  let size = rows[number]["size"] as? Int, let checksum = rows[number]["checksum"] as? String,
                  locate(name) == nil else { continue }
            let file = byPath[path.precomposedStringWithCanonicalMapping]
            let place = file.map(Self.path) ?? path
            if let file, file.size == size, !used.contains(place), (try? Disk.sha256(of: file.file)) == checksum {
                used.insert(place)
                saved.entries[name] = Entry(tree: id, path: place, size: size, checksum: checksum)
            } else {
                rows[number]["missing"] = true
            }
        }
        if saved.entries != before.entries {
            do { try save() } catch {
                saved = before
                throw error
            }
        }
        return backup.merging(["tracks": rows]) { $1 }
    }

    /// Replaces the copy, unless someone else changed it since it was last read.
    public func writeBackup(_ value: Any?, revision expected: Any?) throws -> String {
        guard let input = value as? JSON else { throw OnlineError.invalid("backup") }
        var clean = try LibraryBackup.validate(input, fromDisk: false)
        return try lock.withLock {
            guard let id = saved.tree, let root = root(id) else { throw OnlineError(.notFound) }
            let previous = try current(root)
            guard restored, let expected = expected as? String, expected == revision ?? "",
                  previous.map(Disk.sha256) == revision else { throw OnlineError(.unknown, detail: "backup changed") }
            let rows = (clean["tracks"] as? [JSON] ?? []).compactMap { row -> JSON? in
                guard let name = row["audioFile"] as? String else { return row }
                guard let entry = saved.entries[name], entry.tree == id else { return nil }
                return row.merging(["path": entry.path, "size": entry.size, "checksum": entry.checksum]) { $1 }
            }
            // An empty library never erases a copy with songs.
            if rows.isEmpty, let previous, let old = try? JSONSerialization.jsonObject(with: previous) as? JSON,
               (old["tracks"] as? [Any])?.isEmpty == false { throw OnlineError(.unknown, detail: "empty backup") }
            clean["tracks"] = rows
            let data = try JSONSerialization.data(withJSONObject: clean, options: [.sortedKeys, .withoutEscapingSlashes])
            guard data.count <= LibraryBackup.maxBytes else { throw OnlineError.invalid("backup") }
            try data.write(to: root.appendingPathComponent(Self.backup), options: .atomic)
            let fresh = Disk.sha256(data)
            revision = fresh
            return fresh
        }
    }
}
