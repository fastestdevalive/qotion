import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A live connection. Everything it reports comes on the main actor, in order; after `close` nothing comes any more.
@MainActor
final class Socket {
    enum News { case text(String), data(Data), lost(code: Int) }
    private let task: URLSessionWebSocketTask
    private var listener: ((News) -> Void)?
    private var pinger: Task<Void, Never>?
    private var reader: Task<Void, Never>?

    init(_ server: Server, _ path: String, _ listener: @escaping (News) -> Void) {
        var r = server.request(path, socket: true)
        r.timeoutInterval = 60
        task = server.session.webSocketTask(with: r)
        task.maximumMessageSize = 64 << 20
        self.listener = listener
        task.resume()
        let task = self.task
        reader = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    let message = try await task.receive()
                    guard let self else { return }
                    switch message {
                    case .string(let s): self.listener?(.text(s))
                    case .data(let d): self.listener?(.data(d))
                    @unknown default: break
                    }
                } catch { self?.end(); return }
            }
        }
        // A phone's network can vanish without a word. The ping notices.
        pinger = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard let self, !Task.isCancelled else { return }
                task.sendPing { [weak self] error in if error != nil { Task { @MainActor in self?.end() } } }
            }
        }
    }

    private func end() {
        guard let tell = listener else { return }
        listener = nil
        pinger?.cancel()
        reader?.cancel()
        let code = task.closeCode.rawValue
        task.cancel(with: .goingAway, reason: nil)
        tell(.lost(code: code))
    }

    func send(_ text: String) { task.send(.string(text)) { _ in } }
    func send(_ data: Data) { task.send(.data(data)) { _ in } }

    func close() {
        listener = nil
        pinger?.cancel()
        reader?.cancel()
        task.cancel(with: .normalClosure, reason: nil)
    }
}

func pause(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
