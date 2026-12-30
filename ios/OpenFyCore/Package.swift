// swift-tools-version:5.9
import PackageDescription

// The part of the iPhone app that needs no screen. macOS is only here so that
// `swift test` runs it in seconds, without a simulator.
let package = Package(
    name: "OpenFyCore",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [.library(name: "OpenFyCore", targets: ["OpenFyCore"])],
    targets: [
        .target(name: "OpenFyCore"),
        .testTarget(name: "OpenFyCoreTests", dependencies: ["OpenFyCore"]),
    ]
)
