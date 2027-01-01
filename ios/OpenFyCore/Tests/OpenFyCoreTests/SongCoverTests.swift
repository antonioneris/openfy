import XCTest
@testable import OpenFyCore

final class SongCoverTests: XCTestCase {
    private let small = "https://yt3.googleusercontent.com/c=w120-h120-l90-rj"
    private let large = "https://yt3.googleusercontent.com/c=w544-h544-l90-rj"

    private func result(_ name: String, _ artist: String, _ url: String) -> Song {
        Song(videoId: videoId(1), name: name, artist: ArtistRef(id: nil, name: artist), duration: nil,
             thumbnails: [Thumbnail(url: url, width: 120, height: 120)])
    }

    /// Each result gets its own address, to tell which one was taken.
    private func found(_ title: String, _ artist: String, _ results: [(String, String)]) -> String? {
        SongCover.find(title: title, artist: artist,
                       in: results.enumerated().map { result($1.0, $1.1, "\(small)\($0)") })
    }

    func testTakesOnlyTheCoverOfTheSameSong() {
        XCTAssertEqual(found("Blinding Lights (Official Video)", "The Weeknd",
                             [("I Feel It Coming (feat. Daft Punk)", "The Weeknd"), ("Blinding Lights", "The Weeknd")]), "\(large)1")
        XCTAssertEqual(found("The Weeknd - Save Your Tears (Official Music Video)", "TheWeekndVEVO",
                             [("Save Your Tears", "The Weeknd")]), "\(large)0")
        XCTAssertNil(found("The Hills (Official Video)", "The Weeknd",
                           [("The Hills (Originally Performed by The Weeknd)", "Remix Radio DJ"), ("Valerie", "The Weeknd")]))
        XCTAssertNil(found("Song (Live)", "Band", [("Song", "Band")]))
        XCTAssertEqual(found("Você Vai Entender", "1Kilo", [("Voce vai entender", "1KILO")]), "\(large)0")
        XCTAssertNil(SongCover.find(title: "Song (Official Video)", artist: "Band",
                                    in: [result("Song", "Band", "https://i.ytimg.com/vi/x/hqdefault.jpg")]))
        XCTAssertNil(found("Song", "", [("Song", "Band")]))
        XCTAssertNil(found("Hello (Official Live Video)", "Adele", [("Hello", "Adele")]))
        XCTAssertNil(found("Despacito ft. Justin Bieber (Remix)", "Luis Fonsi", [("Despacito", "Luis Fonsi")]))
        XCTAssertNil(found("Song (feat. X Remix)", "Band", [("Song", "Band")]))
        XCTAssertEqual(found("Umbrella ft JAY-Z", "Rihanna", [("Umbrella (feat. JAY-Z)", "Rihanna")]), "\(large)0")
        XCTAssertEqual(found("Umbrella ft.JAY-Z", "Rihanna", [("Umbrella", "Rihanna")]), "\(large)0")
        XCTAssertNil(found("Yellow", "Coldplay", [("Yellow", "Coldplay Tribute Band")]))
        XCTAssertNil(found("Angel", "Sia", [("Angel", "Anastasia")]))
        XCTAssertEqual(found("Blinding Lights (Remix)", "The Weeknd",
                             [("Blinding Lights (Remix)", "The Weeknd & ROSALÍA")]), "\(large)0")
    }

    func testCleansOnlyWhatDoesNotChangeTheRecording() {
        XCTAssertEqual(SongCover.clean("Música [Vídeo Oficial] (Áudio) ft. Alguém"), "Música")
        XCTAssertEqual(SongCover.clean("Song (Remix) (Acoustic) (Ao Vivo)"), "Song (Remix) (Acoustic) (Ao Vivo)")
        XCTAssertEqual(SongCover.query("The Weeknd - Save Your Tears (Official Music Video)", "TheWeekndVEVO"),
                       "The Weeknd Save Your Tears")
        XCTAssertEqual(SongCover.query("Blinding Lights (Official Video)", "The Weeknd - Topic"), "Blinding Lights The Weeknd")
    }
}
