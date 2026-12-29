import Foundation
@_exported import QotionDoc

/// The version of the page format this app writes.
let EDITOR_SCHEMA = 5

public struct PageState {
    public var blocks: [Block] = []
    /// There is something to show: the page came from the server or from this device.
    public var ready = false
    /// The server's whole page is here, so edits cannot collide with a page still on its way.
    public var synced = false
    public var connected = false
    public var readOnly = true
    /// Why the page is closed or takes no edits: `permission`, `trashed`, `editor-outdated`, `too-large`.
    public var reason: String?
    /// Edits still on their way to the server.
    public var unsent = false
    public var peers: [Peer] = []
    public var canUndo = false
    public var canRedo = false
}

/// One open page body. It shows the copy on this device at once, then keeps it in step with everyone else over the server's live
/// connection, and saves on the device what the server has not confirmed yet.
@MainActor
public final class PageSession: ObservableObject {
    private let api: Api
    public let pageId: String
    private let local: LocalStore?
    private let editable: Bool
    public let doc: PageDoc
    @Published public private(set) var state = PageState() { didSet { onChange() } }
    /// Called after every change of `state`.
    public var onChange: () -> Void = {}
    private var socket: Socket?
    private var refused = false
    private var closed = false
    private var saving = false

    public init(_ api: Api, _ pageId: String, _ local: LocalStore?, editable: Bool = true) {
        self.api = api; self.pageId = pageId; self.local = local; self.editable = editable
        let saved = local?.page(pageId)
        if let saved, let doc = try? PageDoc(pageId: pageId, saved: saved) { self.doc = doc } else { doc = try! PageDoc(pageId: pageId, saved: nil) }
        state.blocks = doc.blocks()
        state.ready = saved != nil && !state.blocks.isEmpty
        state.readOnly = !editable
        state.unsent = local?.unsentPages().contains(pageId) == true
        doc.setUser(userId: api.userId, name: api.account.name, color: PageSession.color(of: api.userId))
        Task { [weak self] in
            while true {
                await pause(15)
                guard let self, !self.closed else { return }
                if let beat = self.doc.heartbeat() { self.socket?.send(beat) }
            }
        }
    }

    public func open() { if socket == nil && !refused && !closed { connect() } }

    private func connect() {
        let a = api.account
        socket = Socket(api.server, "/collab?account=\(a.index)&user=\(encode(a.userId))&editorSchemaVersion=\(EDITOR_SCHEMA)") { [weak self] news in
            switch news {
            case .data(let data): self?.receive(data)
            case .text: break
            case .lost: self?.lost()
            }
        }
        for frame in doc.connect() { socket?.send(frame) }
    }

    private func lost() {
        socket = nil
        doc.disconnected()
        state.connected = false
        state.synced = false
        state.peers = []
        guard !refused, !closed else { return }
        Task { [weak self] in await pause(2); self?.open() }
    }

    private func receive(_ message: Data) {
        let got = doc.receive(message: message)
        for reply in got.replies { socket?.send(reply) }
        for event in got.events {
            switch event {
            case .opened(let readOnly):
                state.connected = true
                state.readOnly = readOnly || !editable
                state.reason = nil
            case .denied(let reason):
                refused = true
                state.readOnly = true
                state.reason = reason.isEmpty ? "permission" : reason
            case .synced:
                changed()
                state.ready = true
                state.synced = true
                flush()
            case .changed: changed()
            case .saved(let pending): if pending == 0 { state.unsent = false; saveSoon() }
            case .stateless(let payload):
                let note = try? JSON(parsing: payload)
                if note?["type"].str == "read-only" { state.readOnly = true; state.reason = note?["reason"].str }
                if note?["type"].str == "writable" { state.readOnly = !editable; state.reason = nil }
            case .peersChanged: state.peers = doc.peers().filter { $0.userId != api.userId }
            case .closed:
                socket?.close()
                lost()
            }
        }
    }

    private func show() {
        state.blocks = doc.blocks()
        state.canUndo = doc.canUndo()
        state.canRedo = doc.canRedo()
    }

    private func changed() { show(); saveSoon() }

    /// Whether typing works now. A page never seen before must arrive once before it can be changed.
    public var canEdit: Bool { state.ready && !state.readOnly }

    /// Changes the page. The change is on screen when this returns, and goes to the server right after.
    @discardableResult
    public func edit<T>(_ change: (PageDoc) -> T) -> T {
        let result = change(doc)
        var next = state
        next.blocks = doc.blocks()
        next.canUndo = doc.canUndo()
        next.canRedo = doc.canRedo()
        next.unsent = true
        state = next
        flush()
        return result
    }

    private func flush() {
        if let socket, state.connected { for frame in doc.takeOutgoing() { socket.send(frame) } }
        saveSoon()
    }

    /// Writes the page to this device now, for when the app may be stopped.
    public func save() { if state.ready { local?.keepPage(pageId, doc.save(), unsent: state.unsent) } }

    private func saveSoon() {
        guard !saving, !closed else { return }
        saving = true
        Task { [weak self] in
            await pause(0.4)
            guard let self, !self.closed else { return }
            self.saving = false
            self.save()
        }
    }

    /// Leaves the page. Edits still to send stay on the device and go out later.
    public func close() {
        guard !closed else { return }
        save()
        closed = true
        socket?.close()
        socket = nil
    }

    private static let COLORS = ["#d9730d", "#cb912f", "#448361", "#337ea9", "#9065b0", "#c14c8a", "#d44c47"]
    /// The same person always has the same caret colour.
    static func color(of userId: String) -> String { COLORS[Int(userId.utf16.reduce(UInt32(0)) { $0 &* 31 &+ UInt32($1) } % UInt32(COLORS.count))] }
}
