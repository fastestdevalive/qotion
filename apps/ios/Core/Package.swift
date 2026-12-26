// swift-tools-version:5.9
import PackageDescription
import Foundation

// The page library is written in Rust (native/qotion-doc). native/scripts/ios-library.sh builds it for Apple devices;
// on Linux, where only the tests run, `cargo build` in that folder is enough.
#if os(Linux)
let library = Context.packageDirectory + "/../../../native/qotion-doc/target/debug"
let ffi: [Target] = [
    .systemLibrary(name: "qotion_docFFI", path: "Sources/QotionDocFFI"),
    .target(name: "ObservingShim"),
]
let shim: [Target.Dependency] = ["ObservingShim"]
let link: [LinkerSetting] = [.unsafeFlags(["-L" + library, "-lqotion_doc", "-Xlinker", "-rpath", "-Xlinker", library])]
#else
let ffi: [Target] = [
    .binaryTarget(name: "qotion_docFFI", path: "Library/QotionDoc.xcframework"),
]
let shim: [Target.Dependency] = []
let link: [LinkerSetting] = []
#endif

let package = Package(
    name: "QotionCore",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "QotionCore", targets: ["QotionCore"])],
    targets: ffi + [
        .target(name: "QotionDoc", dependencies: ["qotion_docFFI"], linkerSettings: link),
        .target(name: "QotionCore", dependencies: ["QotionDoc"] + shim),
        .testTarget(name: "QotionCoreTests", dependencies: ["QotionCore"]),
    ],
    swiftLanguageVersions: [.v5]
)
