import AppIntents
import SwiftUI
import WidgetKit

@main
struct OpenFyWidgets: WidgetBundle {
    var body: some Widget {
        PlayerWidget()
        GuitarWidget()
        ShortcutsWidget()
    }
}

struct Moment: TimelineEntry {
    let date = Date()
    var state: WidgetSnapshot
    var cover: UIImage?
}

/// The app reloads the widgets when something changes, so there is nothing to plan ahead.
struct Provider: TimelineProvider {
    private var now: Moment {
        let folder = WidgetSnapshot.folder
        return Moment(state: .read(folder), cover: WidgetSnapshot.cover(folder).flatMap(UIImage.init))
    }

    func placeholder(in context: Context) -> Moment { Moment(state: WidgetSnapshot()) }
    func getSnapshot(in context: Context, completion: @escaping (Moment) -> Void) { completion(now) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Moment>) -> Void) {
        completion(Timeline(entries: [now], policy: .never))
    }
}

private let green = Color(red: 0.12, green: 0.84, blue: 0.38)

private extension WidgetConfiguration {
    /// Small is the one CarPlay shows.
    func openfy(_ name: LocalizedStringResource, _ description: LocalizedStringResource) -> some WidgetConfiguration {
        configurationDisplayName(name).description(description).supportedFamilies([.systemSmall, .systemMedium])
    }
}

private extension View {
    func dark() -> some View {
        environment(\.colorScheme, .dark).foregroundStyle(.white)
            .containerBackground(Color(white: 0.07), for: .widget)
    }
}

/// Large enough to hit while driving.
private struct Tap: View {
    var action: WidgetAction
    var label: String
    var image: String?
    var text: String?
    var filled = false

    var body: some View {
        Button(intent: PlayerIntent(action.text)) {
            HStack(spacing: 5) {
                if let image { Image(systemName: image).font(.system(size: 17, weight: .semibold)) }
                if let text { Text(text).font(.system(size: 14, weight: .semibold)).lineLimit(1).minimumScaleFactor(0.7) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .foregroundStyle(filled ? .black : .white)
            .background(filled ? green : Color.white.opacity(0.14), in: RoundedRectangle(cornerRadius: 12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

private struct Song: View {
    var state: WidgetSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(state.title ?? "OpenFy").font(.system(size: 14, weight: .bold))
            Text(state.title == nil ? "Toque para ouvir" : state.artist).font(.system(size: 12)).foregroundStyle(.white.opacity(0.7))
        }
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PlayerWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "player", provider: Provider()) { moment in
            VStack(spacing: 8) {
                HStack(spacing: 8) {
                    Group {
                        if let cover = moment.cover { Image(uiImage: cover).resizable().scaledToFill() }
                        else { Image(systemName: "music.note").font(.system(size: 20)).frame(maxWidth: .infinity, maxHeight: .infinity).background(.white.opacity(0.14)) }
                    }
                    .frame(width: 44, height: 44).clipShape(RoundedRectangle(cornerRadius: 6))
                    Song(state: moment.state)
                }
                HStack(spacing: 8) {
                    Tap(action: .toggle, label: moment.state.playing ? "Pausar" : "Tocar",
                        image: moment.state.playing ? "pause.fill" : "play.fill", filled: true)
                    Tap(action: .next, label: "Próxima", image: "forward.fill")
                }
            }
            .dark()
        }
        .openfy("Player", "A música atual, com tocar e avançar.")
    }
}

struct GuitarWidget: Widget {
    private func mark(_ state: WidgetSnapshot) -> String {
        switch state.loop {
        case .none: return "Marcar A"
        case .a: return "Marcar B"
        case .ab: return "Desligar A-B"
        }
    }

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "guitar", provider: Provider()) { moment in
            let state = moment.state
            VStack(spacing: 8) {
                if state.guitar {
                    Song(state: state)
                    Tap(action: .mark, label: mark(state), image: "repeat", text: mark(state), filled: state.loop == .ab)
                    HStack(spacing: 6) {
                        Tap(action: .pitchDown, label: "Baixar meio tom", image: "minus")
                        Text(state.pitch > 0 ? "+\(state.pitch)" : "\(state.pitch)").font(.system(size: 17, weight: .bold)).monospacedDigit()
                            .foregroundStyle(state.pitch == 0 ? .white : green).frame(minWidth: 32)
                            .accessibilityLabel("Tom \(state.pitch)")
                        Tap(action: .pitchUp, label: "Subir meio tom", image: "plus")
                    }
                } else {
                    Image(systemName: "guitars").font(.system(size: 28))
                    Text("Ative o modo guitarrista em Configurações, Integrações.").font(.system(size: 12)).multilineTextAlignment(.center)
                }
            }
            .dark()
        }
        .openfy("Modo guitarrista", "Repita um trecho e mude o tom.")
    }
}

struct ShortcutsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "shortcuts", provider: Provider()) { moment in
            VStack(spacing: 6) {
                Tap(action: .favorites, label: "Tocar curtidas", image: "heart.fill", text: "Curtidas")
                Tap(action: .shuffle, label: "Tocar tudo no aleatório", image: "shuffle", text: "Aleatório")
                if let list = moment.state.playlists.first {
                    Tap(action: .playlist(list.id), label: "Tocar a playlist \(list.name)", image: "music.note.list", text: list.name)
                }
            }
            .dark()
        }
        .openfy("Atalhos", "Comece a ouvir as curtidas, tudo no aleatório ou uma playlist.")
    }
}
