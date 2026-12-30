import Foundation

struct Verse: Equatable { var time: Double; var text: String }

/// Synced lyrics in LRC, read like lrcParser.ts does on the page.
enum Lrc {
    private static let time = try! NSRegularExpression(pattern: "\\[(\\d{1,2}):(\\d{1,2})(?:[.:](\\d{1,3}))?\\]")

    static func parse(_ text: String) -> [Verse] {
        text.components(separatedBy: .newlines).flatMap { line -> [Verse] in
            let whole = NSRange(line.startIndex..., in: line)
            let words = time.stringByReplacingMatches(in: line, range: whole, withTemplate: "").trimmingCharacters(in: .whitespaces)
            return time.matches(in: line, range: whole).map { match in
                func number(_ group: Int) -> Double {
                    guard let range = Range(match.range(at: group), in: line) else { return 0 }
                    return Double(group == 3 ? "0.\(line[range])" : String(line[range])) ?? 0
                }
                return Verse(time: number(1) * 60 + number(2) + number(3), text: words)
            }
        }.sorted { $0.time < $1.time }
    }

    /// The verse being sung and when the next one starts.
    static func at(_ verses: [Verse], _ position: Double) -> (text: String?, next: Double?) {
        let next = verses.firstIndex { $0.time > position } ?? verses.count
        let text = next > 0 ? verses[next - 1].text : ""
        return (text.isEmpty ? nil : text, next < verses.count ? verses[next].time : nil)
    }
}

/// What was listened, kept on disk until the page has counted it.
public final class ListeningLog {
    private struct Entry: Codable { var entryId: String; var trackId: String; var seconds: Double; var plays: Int; var at: Double }
    private let file: URL
    private let lock = NSLock()
    private var entries: [Entry]

    public init(_ file: URL) {
        self.file = file
        entries = Disk.load([Entry].self, from: file) ?? []
    }

    func record(_ track: String, seconds: Double, play: Bool, at: Double) {
        lock.withLock {
            entries.append(Entry(entryId: UUID().uuidString.lowercased(), trackId: track, seconds: seconds, plays: play ? 1 : 0, at: at.rounded()))
            try? Disk.save(entries, to: file)
        }
    }

    public var json: [JSON] {
        lock.withLock {
            entries.map { ["entryId": $0.entryId, "trackId": $0.trackId, "seconds": $0.seconds, "plays": $0.plays, "at": $0.at] }
        }
    }

    public func acknowledge(_ ids: [String]) throws {
        let gone = Set(ids)
        try lock.withLock {
            let left = entries.filter { !gone.contains($0.entryId) }
            guard left.count != entries.count else { return }
            try Disk.save(left, to: file)
            entries = left
        }
    }
}

/// Measures listening: written every 30 seconds, at a pause and when the song changes.
struct Listening {
    let record: (_ track: String, _ seconds: Double, _ play: Bool) -> Void
    private var track: String?
    private var last: Double?
    private var total = 0.0
    private var saved = 0.0

    init(record: @escaping (String, Double, Bool) -> Void) { self.record = record }

    mutating func update(now: Double, playing: Bool, next: String?, restart: Bool = false) {
        if let last { total += max(0, now - last) }
        let changed = restart || track != next
        let play = total >= 10 && saved < 10
        if let track, total > saved, play || total - saved >= 30 || changed || !playing {
            record(track, total - saved, play)
            saved = total
        }
        if changed {
            track = next
            total = 0
            saved = 0
        }
        last = playing && track != nil ? now : nil
    }
}
