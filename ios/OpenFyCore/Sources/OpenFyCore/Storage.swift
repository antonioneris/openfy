import CryptoKit
import Foundation

enum Disk {
    static func sha256(_ data: Data) -> String { hex(SHA256.hash(data: data)) }

    static func sha256(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try autoreleasepool(invoking: { try handle.read(upToCount: 1 << 18) }), !chunk.isEmpty {
            hash.update(data: chunk)
        }
        return hex(hash.finalize())
    }

    private static func hex<D: Sequence>(_ digest: D) -> String where D.Element == UInt8 {
        digest.map { String(format: "%02x", $0) }.joined()
    }

    static func size(_ file: URL) -> Int? {
        guard let values = try? FileManager.default.attributesOfItem(atPath: file.path),
              values[.type] as? FileAttributeType == .typeRegular else { return nil }
        return (values[.size] as? NSNumber)?.intValue
    }

    static func makeFolder(_ folder: URL) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    static func contents(_ folder: URL) -> [URL] {
        (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    }

    static func freeSpace(_ folder: URL) -> Int {
        let values = try? FileManager.default.attributesOfFileSystem(forPath: folder.path)
        return (values?[.systemFreeSize] as? NSNumber)?.intValue ?? .max
    }

    static func remove(_ file: URL) { try? FileManager.default.removeItem(at: file) }

    /// rename(2): atomic, and replaces what is there.
    static func move(_ source: URL, to target: URL) throws {
        if rename(source.path, target.path) != 0 {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
    }

    static func save<T: Encodable>(_ value: T, to file: URL) throws {
        try makeFolder(file.deletingLastPathComponent())
        try JSONEncoder().encode(value).write(to: file, options: .atomic)
    }

    /// An unreadable file is kept aside for inspection, and counts as missing.
    static func load<T: Decodable>(_ type: T.Type, from file: URL) -> T? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        if let value = try? JSONDecoder().decode(type, from: data) { return value }
        try? move(file, to: file.appendingPathExtension("bad"))
        return nil
    }
}

/// The private audio folder: "<videoId>.<ext>" and "imports/<sha256>.<ext>".
public final class AudioStore {
    let directory: URL
    var imports: URL { directory.appendingPathComponent("imports") }
    let folder: MusicFolder?

    public init(_ directory: URL, folder: MusicFolder? = nil) {
        self.directory = directory
        self.folder = folder
    }

    static func name(for videoId: String, _ ext: String) -> String { "\(videoId).\(ext)" }

    /// Only takes a name that was validated, so it cannot leave the folder.
    func resolve(_ name: String) throws -> URL {
        let name = try Validation.audioFile(name)
        return (Validation.imported(name) ? imports : directory).appendingPathComponent(name)
    }

    /// Where the song is now, in the app or in the music folder.
    public func locate(_ name: String) throws -> URL {
        let file = try resolve(name)
        if let size = Disk.size(file), size > 0 { return file }
        if let moved = folder?.locate(name) { return moved }
        throw OnlineError(.notFound)
    }

    public func get(_ name: String) throws -> AudioFile {
        let file = try locate(name)
        return AudioFile(audioFile: name, mimeType: FileTypes.mimeType(name), sizeBytes: Disk.size(file) ?? 0)
    }

    public func move(_ item: MoveItem) {
        guard !Validation.imported(item.audioFile), let source = try? resolve(item.audioFile) else { return }
        // On failure the private file is still complete.
        try? folder?.move(item, from: source)
    }

    /// The bytes freed; a missing file frees none.
    public func delete(_ name: String) throws -> Int {
        let file = try resolve(name)
        let size = Disk.size(file) ?? 0
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
        return size + (Validation.imported(name) ? 0 : try folder?.delete(name) ?? 0)
    }

    func part(for videoId: String, _ ext: String) -> URL { directory.appendingPathComponent("\(videoId).\(ext).part") }

    /// Left by a closed app.
    func removeStaleParts() {
        Disk.contents(directory).filter { $0.pathExtension == "part" }.forEach(Disk.remove)
    }
}

/// Moves imported songs from the page's storage to files, in checked pieces.
public final class AudioCopies {
    public static let maxChunk = 512 * 1024
    public static let maxSize = 4.0 * 1024 * 1024 * 1024
    private struct Copy { var file: URL; var ext: String; var size: Int }
    private let store: AudioStore
    private let lock = NSLock()
    private var active: [String: Copy] = [:]

    public init(_ store: AudioStore) {
        self.store = store
        Disk.contents(store.imports).filter { $0.pathExtension == "part" }.forEach(Disk.remove)
    }

    public func begin(_ id: String, name: Any?, size: Int) throws {
        guard let name = name as? String, name.utf16.count <= 1024, Validation.withoutControl(name) == name,
              name.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:")) == nil,
              FileTypes.isAudio(name), size > 0 else { throw OnlineError.invalid("fileName") }
        try lock.withLock {
            try Disk.makeFolder(store.imports)
            if let old = active.removeValue(forKey: id) { Disk.remove(old.file) }
            guard Disk.freeSpace(store.imports) > size else { throw OnlineError(.noSpace) }
            let file = store.imports.appendingPathComponent("\(UUID().uuidString).part")
            guard FileManager.default.createFile(atPath: file.path, contents: nil) else { throw OnlineError(.unknown, detail: "part") }
            active[id] = Copy(file: file, ext: FileTypes.ext(name), size: size)
        }
    }

    public func append(_ id: String, offset: Int, data: Data) throws {
        try lock.withLock {
            guard let copy = active[id] else { throw OnlineError.invalid("trackId") }
            guard !data.isEmpty, data.count <= Self.maxChunk, offset == Disk.size(copy.file),
                  offset + data.count <= copy.size else { throw OnlineError.invalid("offset") }
            let handle = try FileHandle(forWritingTo: copy.file)
            defer { try? handle.close() }
            try handle.seekToEnd()
            try handle.write(contentsOf: data)
        }
    }

    public func finish(_ id: String, sha256: Any?) throws -> AudioFile {
        try lock.withLock {
            guard let copy = active[id] else { throw OnlineError.invalid("trackId") }
            let actual = try Disk.sha256(of: copy.file)
            guard Disk.size(copy.file) == copy.size, (sha256 as? String)?.lowercased() == actual else {
                throw OnlineError.invalid("sha256")
            }
            // The same content under another extension is still one file.
            let same = Disk.contents(store.imports).first {
                $0.lastPathComponent.hasPrefix("\(actual).") && Validation.imported($0.lastPathComponent) && Disk.size($0) == copy.size
            }
            let target = try same ?? store.resolve("\(actual).\(copy.ext)")
            if same == nil { try Disk.move(copy.file, to: target) } else { Disk.remove(copy.file) }
            active[id] = nil
            return try store.get(target.lastPathComponent)
        }
    }
}
