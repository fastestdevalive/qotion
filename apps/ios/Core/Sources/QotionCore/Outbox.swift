import Foundation

/// Changes to rows and pages on their way to the server, in order. The screen shows them at once, laid over what the server
/// said. Without a connection they wait here, also when the app is closed.
@MainActor
public final class Outbox {
    /// New values for a row (`collectionId` set) or new page settings.
    public struct Change: Equatable {
        public let id: String, targetId: String, collectionId: String?
        public var values: [String: JSON]
    }

    public private(set) var changes: [Change] = [] { didSet { onChange() } }
    private let local: LocalStore?
    private var sending: String?
    private var draining = false
    private var again = false
    var send: (Change) async throws -> Void = { _ in }
    var refused: (Change, ApiError) -> Void = { _, _ in }
    var onChange: () -> Void = {}

    init(_ local: LocalStore?) {
        self.local = local
        guard let data = local?.outbox(), let saved = try? JSON(parsing: data).list else { return }
        changes = saved.compactMap { j in
            guard let id = j["id"].str, let target = j["targetId"].str, let values = j["values"].obj else { return nil }
            return Change(id: id, targetId: target, collectionId: j["collectionId"].str, values: values)
        }
    }

    func add(_ targetId: String, _ collectionId: String?, _ values: [String: JSON]) {
        // Typing makes many small changes; the ones not sent yet go as one.
        if var last = changes.last, last.id != sending, last.targetId == targetId, last.collectionId == collectionId {
            last.values.merge(values) { $1 }
            changes[changes.count - 1] = last
        } else {
            changes.append(Change(id: UUID().uuidString, targetId: targetId, collectionId: collectionId, values: values))
        }
        save()
        retry()
    }

    func retry() {
        if draining { again = true; return }
        draining = true
        Task {
            repeat { again = false; await drain() } while again
            draining = false
        }
    }

    private func save() {
        local?.keepOutbox(JSON.array(changes.map { .of(["id": .string($0.id), "targetId": .string($0.targetId), "collectionId": $0.collectionId.map(JSON.string), "values": .object($0.values)]) }).data)
    }

    private func drain() async {
        while let next = changes.first {
            sending = next.id
            defer { sending = nil }
            do { try await send(next) } catch let e as ApiError {
                if e.offline || e.status == 429 || e.status >= 500 { return }
                done(next)
                refused(next, e)
                continue
            } catch { return }
            done(next)
        }
    }

    private func done(_ change: Change) {
        changes.removeAll { $0.id == change.id }
        save()
    }
}
