import AppIntents

/// Every button of the widgets. The system runs it in the app, opened behind the scenes if needed.
@available(iOS 17.0, *)
struct PlayerIntent: AudioPlaybackIntent {
    static let title: LocalizedStringResource = "Controlar o OpenFy"
    static let isDiscoverable = false
    /// Set by the app when it starts. Empty in the widgets, where this never runs.
    @MainActor static var run: (String) -> Void = { _ in }

    @Parameter(title: "Ação") var action: String

    init() {}
    init(_ action: String) { self.action = action }

    @MainActor func perform() async throws -> some IntentResult {
        Self.run(action)
        return .result()
    }
}
