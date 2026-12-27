// swift-tools-version: 6.2
import PackageDescription

let package = Package(
  name: "T3Rex", platforms: [.macOS(.v14)],
  dependencies: [.package(url: "https://github.com/migueldeicaza/SwiftTerm.git", exact: "1.99.6")],
  targets: [
    .executableTarget(name: "T3Rex", dependencies: ["SwiftTerm"]),
    .testTarget(name: "WorkspaceTests", dependencies: ["T3Rex"]),
  ],
  swiftLanguageModes: [.v5])
