import Foundation

/// What the app keeps on the device for one person: the last answers of the server, page bodies with edits still to send, and
/// writes made while offline. Everything goes when they sign out.
public final class LocalStore: @unchecked Sendable {
    private let folder: URL, answers: URL, docs: URL
    private let files = FileManager.default

    public init(_ folder: URL) {
        self.folder = folder
        answers = folder.appendingPathComponent("answers")
        docs = folder.appendingPathComponent("pages")
        for f in [answers, docs] { try? files.createDirectory(at: f, withIntermediateDirectories: true) }
    }

    /// A steady short name for any path (FNV-1a, 128 bits), so it fits a file name.
    private func answer(_ key: String) -> URL {
        var a: UInt64 = 0xcbf29ce484222325, b: UInt64 = 0x84222325cbf29ce4
        for c in key.utf8 { a = (a ^ UInt64(c)) &* 0x100000001b3; b = (b ^ UInt64(c ^ 0x5a)) &* 0x100000001b3 }
        return answers.appendingPathComponent(String(a, radix: 16) + String(b, radix: 16))
    }

    /// Replaces the file in one step, so a crash leaves the old or the new content.
    private func write(_ file: URL, _ data: Data) { try? data.write(to: file, options: .atomic) }

    public func read(_ key: String) -> Data? { try? Data(contentsOf: answer(key)) }
    public func keep(_ key: String, _ data: Data) { write(answer(key), data) }
    public func drop(_ key: String) { try? files.removeItem(at: answer(key)) }

    public func page(_ id: String) -> Data? { try? Data(contentsOf: docs.appendingPathComponent(id)) }
    /// `unsent` marks a page with edits the server has not confirmed.
    public func keepPage(_ id: String, _ content: Data, unsent: Bool) {
        let mark = docs.appendingPathComponent(id + ".unsent")
        // The mark first: a page wrongly marked is only sent again, but an unmarked one would never be.
        if unsent { write(mark, Data()) }
        write(docs.appendingPathComponent(id), content)
        if !unsent { try? files.removeItem(at: mark) }
    }
    public func dropPage(_ id: String) { for name in [id, id + ".unsent"] { try? files.removeItem(at: docs.appendingPathComponent(name)) } }
    public func unsentPages() -> [String] { ((try? files.contentsOfDirectory(atPath: docs.path)) ?? []).filter { $0.hasSuffix(".unsent") }.map { String($0.dropLast(7)) } }

    public func outbox() -> Data? { try? Data(contentsOf: folder.appendingPathComponent("outbox.json")) }
    public func keepOutbox(_ data: Data) { write(folder.appendingPathComponent("outbox.json"), data) }
    public func clear() { try? files.removeItem(at: folder) }
}
