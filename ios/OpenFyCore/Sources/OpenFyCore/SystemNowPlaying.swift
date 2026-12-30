import Foundation
import MediaPlayer

/// The lock screen, Control Center, headphones and CarPlay's Now Playing screen.
final class SystemNowPlaying: NowPlaying {
    var onCommand: (NowPlayingCommand) -> Bool = { _ in false }
    private var artwork: (data: Data, image: MPMediaItemArtwork)?

    init() {
        let center = MPRemoteCommandCenter.shared()
        func answer(_ command: MPRemoteCommand, _ value: @escaping (MPRemoteCommandEvent) -> NowPlayingCommand?) {
            command.isEnabled = true
            command.addTarget { [weak self] event in
                guard let self, let wanted = value(event) else { return .commandFailed }
                let done = { self.onCommand(wanted) }
                return (Thread.isMainThread ? done() : DispatchQueue.main.sync(execute: done)) ? .success : .noActionableNowPlayingItem
            }
        }
        answer(center.playCommand) { _ in .play }
        answer(center.pauseCommand) { _ in .pause }
        answer(center.togglePlayPauseCommand) { _ in .toggle }
        answer(center.nextTrackCommand) { _ in .next }
        answer(center.previousTrackCommand) { _ in .previous }
        answer(center.changePlaybackPositionCommand) { ($0 as? MPChangePlaybackPositionCommandEvent).map { .seek($0.positionTime) } }
    }

    func show(_ info: NowPlayingInfo?) {
        let center = MPNowPlayingInfoCenter.default()
        guard let info else {
            center.nowPlayingInfo = nil
            #if os(macOS)
            center.playbackState = .stopped
            #endif
            return
        }
        var values: [String: Any] = [
            MPMediaItemPropertyTitle: info.title, MPMediaItemPropertyArtist: info.artist,
            MPMediaItemPropertyAlbumTitle: info.album, MPMediaItemPropertyPlaybackDuration: info.duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: info.position,
            MPNowPlayingInfoPropertyPlaybackRate: info.playing ? 1.0 : 0.0,
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.audio.rawValue,
        ]
        #if os(iOS)
        if let cover = info.cover {
            if artwork?.data != cover, let image = UIImage(data: cover) {
                artwork = (cover, MPMediaItemArtwork(boundsSize: image.size) { _ in image })
            }
            if artwork?.data == cover { values[MPMediaItemPropertyArtwork] = artwork?.image }
        }
        #else
        center.playbackState = info.playing ? .playing : .paused
        #endif
        center.nowPlayingInfo = values
    }
}
