import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A live connection. Everything it reports comes on the main actor, in order; after `close` nothing comes any more.
@MainActor
final class Socket {
    enum News { case text(String), data(Data), lost(code: Int) }
    #if os(Linux)
    private let task: PlainSocketTask
    #else
    private let task: URLSessionWebSocketTask
    #endif
    private var listener: ((News) -> Void)?
    private var pinger: Task<Void, Never>?
    private var reader: Task<Void, Never>?

    init(_ server: Server, _ path: String, _ listener: @escaping (News) -> Void) {
        var r = server.request(path, socket: true)
        r.timeoutInterval = 60
        #if os(Linux)
        task = PlainSocketTask(r)
        #else
        task = server.session.webSocketTask(with: r)
        task.maximumMessageSize = 64 << 20
        #endif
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

#if os(Linux)
import Glibc

/// Just enough of a WebSocket for the tests on Linux, where URLSession has none: plain ws:// to a local server.
final class PlainSocketTask: @unchecked Sendable {
    struct Code { let rawValue: Int }
    private(set) var closeCode = Code(rawValue: 0)
    private let request: URLRequest
    private let fd = socket(AF_INET, Int32(SOCK_STREAM.rawValue), 0)
    private let out = DispatchQueue(label: "ws.out"), incoming = DispatchQueue(label: "ws.in")
    private var stopped = false

    init(_ request: URLRequest) { self.request = request }

    func resume() {
        out.async { [self] in
            let url = request.url!
            var to = sockaddr_in()
            to.sin_family = sa_family_t(AF_INET)
            to.sin_port = in_port_t(url.port ?? 80).bigEndian
            to.sin_addr.s_addr = inet_addr("127.0.0.1")
            _ = withUnsafePointer(to: &to) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
            var head = "GET \(url.path)?\(url.query ?? "") HTTP/1.1\r\nHost: \(url.host!):\(url.port ?? 80)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
            for (k, v) in request.allHTTPHeaderFields ?? [:] { head += "\(k): \(v)\r\n" }
            write(Array((head + "\r\n").utf8))
            incoming.async { [self] in
                var answer: [UInt8] = []
                while !answer.suffix(4).elementsEqual([13, 10, 13, 10]) { guard let b = read(1) else { return }; answer += b }
                if !String(decoding: answer, as: UTF8.self).contains(" 101 ") { shutdown(fd, Int32(SHUT_RDWR)) }
            }
        }
    }

    private func write(_ bytes: [UInt8]) {
        var at = 0
        while at < bytes.count { let n = bytes[at...].withUnsafeBytes { Glibc.send(fd, $0.baseAddress, $0.count, Int32(MSG_NOSIGNAL)) }; if n <= 0 { return }; at += n }
    }
    private func read(_ count: Int) -> [UInt8]? {
        var out = [UInt8](repeating: 0, count: count), at = 0
        while at < count { let n = out[at...].withUnsafeMutableBytes { recv(fd, $0.baseAddress, $0.count, 0) }; if n <= 0 { return nil }; at += n }
        return out
    }
    private func frame(_ kind: UInt8, _ body: [UInt8]) {
        out.async { [self] in
            var f: [UInt8] = [0x80 | kind]
            if body.count < 126 { f.append(0x80 | UInt8(body.count)) } else if body.count < 65_536 { f += [0x80 | 126, UInt8(body.count >> 8), UInt8(body.count & 255)] }
            else { f.append(0x80 | 127); for i in (0..<8).reversed() { f.append(UInt8(body.count >> (8 * i) & 255)) } }
            write(f + [0, 0, 0, 0] + body)
        }
    }

    func send(_ message: URLSessionWebSocketTask.Message, _ done: @escaping (Error?) -> Void) {
        switch message {
        case .string(let s): frame(1, Array(s.utf8))
        case .data(let d): frame(2, Array(d))
        @unknown default: break
        }
        done(nil)
    }
    func sendPing(_ done: @escaping (Error?) -> Void) { frame(9, []) }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        try await withCheckedThrowingContinuation { done in
            incoming.async { [self] in
                var kind: UInt8 = 0, body: [UInt8] = []
                while let head = read(2) {
                    var size = Int(head[1] & 127)
                    if size == 126 { guard let b = read(2) else { break }; size = Int(b[0]) << 8 | Int(b[1]) } else if size == 127 { guard let b = read(8) else { break }; size = b.reduce(0) { $0 << 8 | Int($1) } }
                    guard let part = size == 0 ? [] : read(size) else { break }
                    let op = head[0] & 15
                    if op == 8 { if part.count >= 2 { closeCode = Code(rawValue: Int(part[0]) << 8 | Int(part[1])) }; break }
                    if op == 9 { frame(10, part); continue }
                    if op == 10 { continue }
                    if op != 0 { kind = op }
                    body += part
                    if head[0] & 0x80 != 0 { return done.resume(returning: kind == 1 ? .string(String(decoding: body, as: UTF8.self)) : .data(Data(body))) }
                }
                done.resume(throwing: URLError(.networkConnectionLost))
            }
        }
    }

    func cancel(with code: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        frame(8, [3, 232])
        out.async { [self] in guard !stopped else { return }; stopped = true; shutdown(fd, Int32(SHUT_RDWR)) }
    }
    deinit { close(fd) }
}
#endif
