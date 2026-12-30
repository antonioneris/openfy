import Foundation

/// What the widgets show, left by the app in a folder both can read.
/// Compiled in the app and in the widgets, so it depends on nothing else.
public struct WidgetSnapshot: Codable, Equatable {
    public struct Playlist: Codable, Equatable {
        public var id: String
        public var name: String
        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public enum Mark: String, Codable { case none, a, ab }

    public static let group = "group.com.openfy.player"
    public static var folder: URL? { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) }

    public var title: String?
    public var artist = ""
    public var playing = false
    public var guitar = false
    public var pitch = 0
    public var loop = Mark.none
    /// The first ones, for the shortcuts.
    public var playlists: [Playlist] = []
    public var hasSongs = false

    public init() {}

    public static func read(_ folder: URL?) -> WidgetSnapshot {
        guard let folder, let data = try? Data(contentsOf: folder.appendingPathComponent("widget.json")) else { return WidgetSnapshot() }
        return (try? JSONDecoder().decode(WidgetSnapshot.self, from: data)) ?? WidgetSnapshot()
    }

    public static func cover(_ folder: URL?) -> Data? { folder.flatMap { try? Data(contentsOf: $0.appendingPathComponent("cover.jpg")) } }

    public func write(_ folder: URL, cover: Data?) throws {
        let file = folder.appendingPathComponent("cover.jpg")
        if let cover { try cover.write(to: file, options: .atomic) } else { try? FileManager.default.removeItem(at: file) }
        try JSONEncoder().encode(self).write(to: folder.appendingPathComponent("widget.json"), options: .atomic)
    }
}

/// What a button of a widget asks of the player.
public enum WidgetAction: Equatable {
    case toggle, next, previous, mark, pitchUp, pitchDown, favorites, shuffle, playlist(String)

    public init?(_ text: String) {
        switch text {
        case "toggle": self = .toggle
        case "next": self = .next
        case "previous": self = .previous
        case "mark": self = .mark
        case "pitchUp": self = .pitchUp
        case "pitchDown": self = .pitchDown
        case "favorites": self = .favorites
        case "shuffle": self = .shuffle
        default:
            guard text.hasPrefix("playlist:") else { return nil }
            self = .playlist(String(text.dropFirst("playlist:".count)))
        }
    }

    public var text: String {
        if case .playlist(let id) = self { return "playlist:" + id }
        return "\(self)"
    }
}
