import Foundation

public struct DownloadRequest: Codable, Equatable {
    public var videoId: String
    public var title: String
    public var artist: String
    public var album: String
    /// Who the album belongs to; empty for a loose song.
    public var albumArtist: String
    public var coverUrl: String
    public var duration: Int?
    /// Kept for the contract. The iPhone never plays WebM, so it is not used.
    public var allowWebm: Bool
}

public struct AudioFile: Codable, Equatable {
    public var audioFile: String
    public var mimeType: String
    public var sizeBytes: Int
}

public struct Lyrics: Codable, Equatable {
    public var synced: String?
    public var plain: String?
}

public struct DownloadResult: Codable, Equatable {
    public var file: AudioFile
    public var itag: Int
    public var duration: Int?
    /// File name only.
    public var cover: String?
    public var lyrics: Lyrics?
}

public enum JobState: String, Codable { case queued, running, done, failed }

public struct Job: Codable, Equatable {
    public var request: DownloadRequest
    public var state = JobState.queued
    public var bytes = 0
    public var totalBytes: Int?
    public var result: DownloadResult?
    public var error: OnlineError?
    /// Automatic attempts that already failed.
    public var attempts = 0
    /// While queued after a failure: when it may run again, in epoch milliseconds.
    public var retryAt: Double?

    public init(_ request: DownloadRequest) { self.request = request }

    /// NativeJob of the contract.
    public func json(audioUri: (String) -> String, coverUri: (String) -> String) -> JSON {
        var row: JSON = ["state": state.rawValue, "attempts": attempts, "retryAt": orNull(retryAt),
                         "bytes": bytes, "totalBytes": orNull(totalBytes)]
        row["request"] = ["videoId": request.videoId, "title": request.title, "artist": request.artist,
                          "album": request.album, "albumArtist": request.albumArtist, "coverUrl": request.coverUrl,
                          "duration": orNull(request.duration), "allowWebm": request.allowWebm] as JSON
        row["result"] = orNull(result.map { value -> JSON in
            ["audioFile": value.file.audioFile, "uri": audioUri(value.file.audioFile),
             "mimeType": value.file.mimeType, "sizeBytes": value.file.sizeBytes, "itag": value.itag,
             "duration": orNull(value.duration), "coverUri": orNull(value.cover.map(coverUri)),
             "lyrics": orNull(value.lyrics.map { ["synced": orNull($0.synced), "plain": orNull($0.plain)] as JSON })]
        })
        row["error"] = orNull(error.map { ["code": $0.code.rawValue, "data": $0.data.json] as JSON })
        return row
    }
}

/// An album or playlist being downloaded.
public struct DownloadCollection: Codable, Equatable {
    public var collectionId: String
    public var type: String
    public var name: String
    public var artist: String
    public var coverUrl: String
    public var videoIds: [String]

    public var json: JSON {
        ["collectionId": collectionId, "type": type, "name": name, "artist": artist,
         "coverUrl": coverUrl, "videoIds": videoIds]
    }
}

public struct MoveItem: Equatable {
    public var audioFile: String
    public var title: String
    public var artist: String
    public var album: String
}

public struct QueueItem: Codable, Equatable {
    public var itemId: String
    public var trackId: String
    public var audioFile: String
    public var title: String
    public var artist: String
    public var album: String
    /// Seconds; 0 when unknown.
    public var duration: Double

    public var json: JSON {
        ["itemId": itemId, "trackId": trackId, "audioFile": audioFile, "title": title,
         "artist": artist, "album": album, "duration": duration]
    }
}

public enum Repeat: String, Codable { case none, all, one }

public enum Sleep: Equatable {
    case off
    /// Epoch milliseconds.
    case at(Double)
    /// When the song ends.
    case end

    var json: Any {
        switch self {
        case .off: return NSNull()
        case .at(let time): return time
        case .end: return "end"
        }
    }
}

public struct PlayerOptions: Equatable {
    public var volume: Double?
    public var repeats: Repeat?
    public var shuffle: Bool?
    public var equalizer: [Double]?
    public var sleep: Sleep?
    /// Whether the verse being sung shows on the lock screen and in the car.
    public var verse: Bool?
    /// Turns on the loop and the pitch.
    public var guitar: Bool?
    /// Semitones.
    public var pitch: Int?
    public init() {}
}
