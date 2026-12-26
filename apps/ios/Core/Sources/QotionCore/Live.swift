import Foundation

/// The workspace's news from the server: what others changed, and new notifications.
@MainActor
final class Live {
    private let api: Api
    private let workspaceId: String
    var onEvent: (String, JSON) -> Void = { _, _ in }
    var onNotice: (String, JSON) -> Void = { _, _ in }
    /// Events may have been missed: read again what is on screen.
    var onRefresh: () -> Void = {}
    var onConnected: (Bool) -> Void = { _ in }

    private var socket: Socket?
    private var seq: Double?
    private var epoch: String?
    private var attempt = 0
    private var ended = false

    init(_ api: Api, _ workspaceId: String) { self.api = api; self.workspaceId = workspaceId }

    func start() {
        connect()
        Task { [weak self] in
            while let self, !self.ended {
                self.socket?.send(#"{"type":"ping"}"#)
                await pause(25)
            }
        }
    }

    /// Tries now instead of waiting for the next try, for when the app comes back to the front.
    func wake() {
        attempt = 0
        connect()
    }

    private func connect() {
        guard socket == nil, !ended else { return }
        socket = Socket(api.server, "/ws?account=\(api.account.index)&user=\(encode(api.userId))") { [weak self] news in
            switch news {
            case .text(let text): self?.receive(text)
            case .data: break
            case .lost(let code): self?.lost(code)
            }
        }
        hello()
    }

    private func hello() {
        socket?.send(JSON.object(["type": "hello", "protocol": 1, "workspaceId": .string(workspaceId), "since": seq.map(JSON.number) ?? .null, "epoch": epoch.map(JSON.string) ?? .null]).description)
    }

    private func receive(_ text: String) {
        guard let message = try? JSON(parsing: text) else { return }
        switch message["type"].str {
        case "caught_up":
            let first = seq == nil
            seq = message["seq"].num
            epoch = message["epoch"].str
            attempt = 0
            onConnected(true)
            if first { onRefresh() }
        case "event":
            guard let at = message["seq"].num else { return }
            if let known = seq {
                if at <= known { return }
                // A gap means a missed event: ask the server for everything after the last one seen.
                if message["prev"].num != known { return hello() }
            }
            seq = at
            onEvent(message.string("event"), message)
        case "notice": onNotice(message.string("notice"), message)
        case "reset":
            seq = nil
            epoch = nil
            hello()
        case "upgrade_required": ended = true
        default: break
        }
    }

    private func lost(_ code: Int) {
        socket = nil
        onConnected(false)
        // 4403: no access any more. 4426: this app is too old for live news; it still works by reading again.
        if code == 4403 || code == 4426 { ended = true }
        if ended { return }
        let delay = min(30, Double(1 << min(attempt, 5))) * Double.random(in: 0.5...1)
        attempt += 1
        Task { [weak self] in await pause(delay); self?.connect() }
    }

    func close() {
        ended = true
        socket?.close()
        socket = nil
    }
}
