// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "KeelUI",
    platforms: [.iOS(.v16)],
    products: [.library(name: "KeelUI", targets: ["KeelUI"])],
    targets: [
        .target(name: "KeelUI"),
        .testTarget(name: "KeelUITests", dependencies: ["KeelUI"]),
    ]
)
