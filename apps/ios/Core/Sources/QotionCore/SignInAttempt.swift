import Foundation
#if canImport(CryptoKit)
import CryptoKit
#endif

/// One sign-in through the browser. The app keeps `secret`; the browser only sees its hash, so nobody else can use the code it sends back.
public struct SignInAttempt {
    public let secret: String

    public init() {
        var random = SystemRandomNumberGenerator()
        secret = (0..<32).map { _ in String(format: "%02x", UInt8.random(in: 0...255, using: &random)) }.joined()
    }
    public init(secret: String) { self.secret = secret }

    #if canImport(CryptoKit)
    /// The page to open in the browser.
    public func url(_ origin: String) -> URL { url(origin, hash: Data(SHA256.hash(data: Data(secret.utf8)))) }
    #endif

    func url(_ origin: String, hash: Data) -> URL {
        let challenge = hash.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return URL(string: "\(origin)/app-sign-in?code_challenge=\(challenge)&redirect_uri=\(encode("qotion://auth"))")!
    }

    /// The code in a `qotion://auth?code=…` link.
    public static func code(in link: URL) -> String? {
        guard link.scheme == "qotion", link.host == "auth" else { return nil }
        return URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value
    }
}
