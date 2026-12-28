import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// A refusal from the server, or `network` when it did not answer. The message can be shown as it is.
public struct ApiError: Error, LocalizedError {
    public static let network = "NETWORK"
    public let code: String
    public let message: String
    public let status: Int
    public init(_ code: String, _ message: String, _ status: Int = 0) { self.code = code; self.message = message; self.status = status }
    public var offline: Bool { code == ApiError.network }
    public var errorDescription: String? { message }
}

private let LOOPBACK: Set<String> = ["localhost", "127.0.0.1", "::1"]

/// The server address a person typed. Throws an error whose message says what is wrong with it.
public func parseAddress(_ input: String) throws -> String {
    func refuse(_ message: String) -> ApiError { ApiError("ADDRESS", message) }
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    if text.isEmpty { throw refuse("Enter your server's address.") }
    let scheme = text.range(of: "://").map { text[..<$0.lowerBound].lowercased() }
    if let scheme, scheme != "https", scheme != "http" { throw refuse("The address must start with https://.") }
    let typed = text.prefix { $0 != ":" && $0 != "/" }.lowercased()
    guard let url = URLComponents(string: scheme != nil ? text : (LOOPBACK.contains(typed) ? "http://" : "https://") + text), let host = url.host?.lowercased(), !host.isEmpty,
          !host.contains(where: { $0.isWhitespace || $0 == "%" }) else { throw refuse("That doesn't look like a web address.") }
    if url.user != nil || url.password != nil { throw refuse("Leave the user name and password out of the address.") }
    let secure = url.scheme?.lowercased() == "https"
    if !secure && !LOOPBACK.contains(host) { throw refuse("Qotion needs an https:// address on phones. Tailscale can give your server one.") }
    let port = url.port.flatMap { $0 == (secure ? 443 : 80) ? nil : ":\($0)" } ?? ""
    return (secure ? "https" : "http") + "://" + host + port
}

public func encode(_ text: String) -> String {
    text.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")) ?? ""
}

/// The sign-in cookies of one server, kept in a private file. They hold every account signed in on this device.
public final class CookieFile: @unchecked Sendable {
    private struct Cookie { var value: String, expires: Double?, path: String }
    private let file: URL?
    private let lock = NSLock()
    private var cookies: [String: Cookie] = [:]

    public init(_ file: URL?) {
        self.file = file
        guard let file, let data = try? Data(contentsOf: file), let saved = try? JSON(parsing: data).obj else { return }
        for (name, c) in saved { cookies[name] = Cookie(value: c.string("value"), expires: c["expires"].num, path: c.string("path", "/")) }
    }

    public func header(for path: String) -> String? {
        lock.lock(); defer { lock.unlock() }
        let now = Date().timeIntervalSince1970
        let live = cookies.filter { ($0.value.expires ?? .infinity) > now && path.hasPrefix($0.value.path) }
        return live.isEmpty ? nil : live.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.value)" }.joined(separator: "; ")
    }

    /// Takes in the `Set-Cookie` headers of an answer.
    func take(_ lines: [String]) {
        guard !lines.isEmpty else { return }
        lock.lock(); defer { lock.unlock() }
        for line in lines {
            let parts = line.split(separator: ";").map { $0.trimmingCharacters(in: .whitespaces) }
            guard let pair = parts.first, let eq = pair.firstIndex(of: "=") else { continue }
            var cookie = Cookie(value: String(pair[pair.index(after: eq)...]), expires: nil, path: "/")
            for part in parts.dropFirst() {
                let bits = part.split(separator: "=", maxSplits: 1).map(String.init)
                guard bits.count == 2 else { continue }
                switch bits[0].lowercased() {
                case "path": cookie.path = bits[1]
                case "max-age": if let s = Double(bits[1]) { cookie.expires = Date().timeIntervalSince1970 + s }
                case "expires": if cookie.expires == nil { cookie.expires = CookieFile.httpDate(bits[1]) }
                default: break
                }
            }
            let name = String(pair[..<eq])
            if let e = cookie.expires, e <= Date().timeIntervalSince1970 { cookies[name] = nil } else { cookies[name] = cookie }
        }
        save()
    }

    static func httpDate(_ text: String) -> Double? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(identifier: "GMT"); f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return f.date(from: text.replacingOccurrences(of: "-", with: " "))?.timeIntervalSince1970
    }

    public func clear() { lock.lock(); cookies = [:]; save(); lock.unlock() }

    private func save() {
        guard let file else { return }
        let all = JSON.object(cookies.mapValues { .of(["value": .string($0.value), "expires": $0.expires.map(JSON.number), "path": .string($0.path)]) })
        #if os(iOS)
        try? all.data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try? all.data.write(to: file, options: .atomic)
        #endif
    }
}

/// `Set-Cookie` may come several times, and URLSession joins them with commas. An expiry date holds a comma too.
func splitCookies(_ joined: String) -> [String] {
    var out: [String] = []
    for piece in joined.components(separatedBy: ",") {
        let head = piece.prefix { $0 != ";" }
        let name = head.prefix { $0 != "=" }.trimmingCharacters(in: .whitespaces)
        if out.isEmpty || (head.contains("=") && !name.isEmpty && !name.contains(" ")) { out.append(piece.trimmingCharacters(in: .whitespaces)) } else { out[out.count - 1] += "," + piece }
    }
    return out
}

/// One Qotion server.
public final class Server: @unchecked Sendable {
    public let origin: String
    public let cookies: CookieFile
    public let session: URLSession
    private let guide = RedirectGuide()

    public init(_ origin: String, cookieFile: URL?) {
        self.origin = origin
        cookies = CookieFile(cookieFile)
        let config = URLSessionConfiguration.ephemeral
        // The app sends the cookies itself: it must also send Secure ones to this device over http, as browsers do.
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = 30
        #if !os(Linux)
        config.waitsForConnectivity = false
        #endif
        session = URLSession(configuration: config, delegate: guide, delegateQueue: nil)
    }

    /// Cookies and headers belong to this server only: a redirect to a file store must not carry them along.
    private final class RedirectGuide: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            var next = request
            if request.url?.host != response.url?.host || request.url?.port != response.url?.port {
                for name in ["Cookie", "Origin", "X-TN-Account", "X-TN-User"] { next.setValue(nil, forHTTPHeaderField: name) }
            }
            completionHandler(next)
        }
    }

    public func url(_ path: String) -> URL { URL(string: path, relativeTo: URL(string: origin)!)!.absoluteURL }

    /// A request to this server, with the sign-in and the address it insists on.
    public func request(_ path: String, method: String = "GET", socket: Bool = false) -> URLRequest {
        var target = url(path)
        let own = target.absoluteString.hasPrefix(origin + "/")
        if socket { target = URL(string: "ws" + target.absoluteString.dropFirst(4))! }
        var r = URLRequest(url: target)
        r.httpMethod = method
        if own {
            r.setValue(origin, forHTTPHeaderField: "Origin")
            if let c = cookies.header(for: target.path) { r.setValue(c, forHTTPHeaderField: "Cookie") }
        }
        return r
    }

    /// Sends the request and returns the answer's body. Throws what the server said when it refused.
    @discardableResult
    public func send(_ request: URLRequest, upload: Data? = nil) async throws -> Data {
        let (data, response): (Data, HTTPURLResponse) = try await withCheckedThrowingContinuation { done in
            let finish = { @Sendable (data: Data?, response: URLResponse?, error: Error?) in
                if let http = response as? HTTPURLResponse, error == nil { done.resume(returning: (data ?? Data(), http)) }
                else if (error as? URLError)?.code == .cancelled { done.resume(throwing: CancellationError()) }
                else { done.resume(throwing: ApiError(ApiError.network, "Can't reach your Qotion server. Check your connection.")) }
            }
            if let upload { session.uploadTask(with: request, from: upload, completionHandler: finish).resume() } else { session.dataTask(with: request, completionHandler: finish).resume() }
        }
        if response.url?.host == URL(string: origin)?.host, let set = response.value(forHTTPHeaderField: "Set-Cookie") { cookies.take(splitCookies(set)) }
        if (200..<300).contains(response.statusCode) { return data }
        let error = (try? JSON(parsing: data))?["error"]
        // Proxies answer for a server that is down.
        if error == nil && (502...504).contains(response.statusCode) { throw ApiError(ApiError.network, "Your Qotion server isn't answering.") }
        throw ApiError(error?["code"].str ?? "HTTP_\(response.statusCode)", error?["message"].str ?? "The server answered with error \(response.statusCode).", response.statusCode)
    }

    public func data(_ method: String, _ path: String, _ body: JSON? = nil, headers: [String: String] = [:]) async throws -> Data {
        var r = request(path, method: method)
        for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
        if method != "GET" {
            r.setValue("application/json", forHTTPHeaderField: "Content-Type")
            r.httpBody = (body ?? [:]).data
        }
        return try await send(r)
    }

    /// Checks that Qotion answers at this address.
    public func meta() async throws -> ServerMeta {
        let stranger = ApiError("NOT_QOTION", "Something answered at this address, but it isn't a Qotion server.")
        let answer: Data
        do { answer = try await data("GET", "/api/v1/meta") } catch let e as ApiError {
            throw e.offline ? ApiError(ApiError.network, "Couldn't reach this address. Check it, and that this device can open it in Safari.") : stranger
        }
        guard let meta = (try? JSON(parsing: answer)).flatMap(ServerMeta.init) else { throw stranger }
        return meta
    }

    public func accounts() async throws -> [Account] { try JSON(parsing: await data("GET", "/api/v1/accounts")).items("accounts") }

    /// Trades the code the browser sent back for this app's own sign-in, and returns the account's number.
    public func redeem(_ code: String, _ secret: String) async throws -> Int {
        try JSON(parsing: await data("POST", "/api/v1/accounts/app", ["code": .string(code), "codeVerifier": .string(secret)])).int("accountIndex")
    }

    /// The test server's sign-in without a password.
    public func testSignIn(_ email: String, _ name: String) async throws { _ = try await data("POST", "/api/test/sign-in", ["email": .string(email), "name": .string(name)]) }
}

/// The server API as one signed-in person.
public final class Api: @unchecked Sendable {
    public let server: Server
    public private(set) var account: Account
    public var userId: String { account.userId }

    public init(_ server: Server, _ account: Account) { self.server = server; self.account = account }

    public func pins(_ ifMatch: Int? = nil) -> [String: String] {
        var h = ["X-TN-Account": String(account.index), "X-TN-User": userId]
        if let ifMatch { h["If-Match"] = String(ifMatch) }
        return h
    }

    /// The answer's JSON. When another account signed out and the numbers moved, finds this person's new number and tries once more.
    public func data(_ method: String, _ path: String, _ body: JSON? = nil, ifMatch: Int? = nil) async throws -> Data {
        do { return try await server.data(method, path, body, headers: pins(ifMatch)) } catch let e as ApiError where e.code == "ACCOUNT_MISMATCH" {
            guard let now = try await server.accounts().first(where: { $0.userId == userId }) else { throw ApiError("ACCOUNT_NOT_SIGNED_IN", "You were signed out. Sign in again.", 401) }
            account = now
            return try await server.data(method, path, body, headers: pins(ifMatch))
        }
    }

    public func call(_ method: String, _ path: String, _ body: JSON? = nil, ifMatch: Int? = nil) async throws -> JSON {
        let answer = try await data(method, path, body, ifMatch: ifMatch)
        if answer.isEmpty { return .null }
        guard let json = try? JSON(parsing: answer) else { throw Api.unreadable }
        return json
    }
    static let unreadable = ApiError("UNREADABLE", "The server's answer couldn't be read. This app may be too old for it.")

    public func get(_ path: String) async throws -> JSON { try await call("GET", path) }
    @discardableResult public func post(_ path: String, _ body: JSON? = nil) async throws -> JSON { try await call("POST", path, body) }
    @discardableResult public func put(_ path: String, _ body: JSON? = nil, ifMatch: Int? = nil) async throws -> JSON { try await call("PUT", path, body, ifMatch: ifMatch) }
    @discardableResult public func patch(_ path: String, _ body: JSON? = nil) async throws -> JSON { try await call("PATCH", path, body) }
    public func delete(_ path: String) async throws { _ = try await call("DELETE", path) }

    /// Uploads a file to a page and waits until the server has checked it.
    public func upload(_ workspaceId: String, _ pageId: String, name: String, mime: String, _ content: Data) async throws -> FileMeta {
        let base = "/api/v1/workspaces/\(workspaceId)/files"
        let made = try await post(base, ["pageId": .string(pageId), "name": .string(String(name.suffix(255))), "mime": .string(mime), "size": .number(Double(content.count))])
        guard let file: FileMeta = made.one("file"), let to = made["upload"]?["url"].str else { throw Api.unreadable }
        var r = server.request(to, method: "PUT")
        for (k, v) in made["upload"]?["headers"].obj ?? [:] { r.setValue(v.str, forHTTPHeaderField: k) }
        try await server.send(r, upload: content)
        var now: FileMeta? = try await post("\(base)/\(file.id)/complete").one("file")
        for _ in 0..<20 where now?.status == "processing" {
            try await Task.sleep(nanoseconds: 500_000_000)
            now = try await get("\(base)/\(file.id)").one("file")
        }
        guard let now, now.status != "failed" else { throw ApiError("FILE_FAILED", "The server couldn't read this file.") }
        return now
    }

    /// The bytes of an uploaded file, or its small picture.
    public func file(_ id: String, thumb: Bool = false) async throws -> Data {
        var r = server.request("/api/v1/files/\(id)" + (thumb ? "/thumb" : ""))
        for (k, v) in pins() { r.setValue(v, forHTTPHeaderField: k) }
        return try await server.send(r)
    }
}
