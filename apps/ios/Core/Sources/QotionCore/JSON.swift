import Foundation

/// A JSON value. `null` and "not there" are the same empty value for the readers below.
public enum JSON: Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSON])
    case object([String: JSON])

    public var str: String? { if case .string(let s) = self { return s }; return nil }
    public var num: Double? { if case .number(let n) = self { return n }; return nil }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var list: [JSON]? { if case .array(let a) = self { return a }; return nil }
    public var obj: [String: JSON]? { if case .object(let o) = self { return o }; return nil }
    public var strings: [String] { (list ?? []).compactMap(\.str) }
    public var orNil: JSON? { self == .null ? nil : self }

    public subscript(key: String) -> JSON? {
        get { obj?[key]?.orNil }
        set { if case .object(var o) = self { o[key] = newValue; self = .object(o) } }
    }

    /// A copy with these members set; nil removes the member. Members not named stay as they are.
    public func with(_ changes: [String: JSON?]) -> JSON {
        var out = obj ?? [:]
        for (key, value) in changes { if let value { out[key] = value } else { out.removeValue(forKey: key) } }
        return .object(out)
    }

    /// An object of the members that have a value.
    public static func of(_ members: [String: JSON?]) -> JSON { JSON.object([:]).with(members) }
    public static func strings(_ values: [String]) -> JSON { .array(values.map(JSON.string)) }
}

extension JSON: ExpressibleByStringLiteral, ExpressibleByStringInterpolation, ExpressibleByBooleanLiteral, ExpressibleByFloatLiteral, ExpressibleByIntegerLiteral {
    public init(stringLiteral value: String) { self = .string(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(floatLiteral value: Double) { self = .number(value) }
    public init(integerLiteral value: Int) { self = .number(Double(value)) }
}

extension Optional where Wrapped == JSON {
    public var str: String? { self?.str }
    public var num: Double? { self?.num }
    public var bool: Bool? { self?.bool }
    public var list: [JSON]? { self?.list }
    public var obj: [String: JSON]? { self?.obj }
    public var strings: [String] { self?.strings ?? [] }
    public var orNil: JSON? { self?.orNil }
}

// MARK: Text

public struct BadJSON: Error {}

extension JSON: CustomStringConvertible {
    public init(parsing text: String) throws { try self.init(parsing: Array(text.utf8)) }
    public init(parsing data: Data) throws { try self.init(parsing: [UInt8](data)) }

    public init(parsing bytes: [UInt8]) throws {
        self = try bytes.withUnsafeBufferPointer { buffer in
            var reader = Reader(bytes: buffer)
            let value = try reader.value(0)
            reader.space()
            guard reader.at == buffer.count else { throw BadJSON() }
            return value
        }
    }

    public var description: String {
        var out = ""
        write(to: &out)
        return out
    }
    public var data: Data { Data(description.utf8) }

    private func write(to out: inout String) {
        switch self {
        case .null: out += "null"
        case .bool(let b): out += b ? "true" : "false"
        case .number(let n): out += n.isFinite ? numberText(n) : "null"
        case .string(let s): JSON.quote(s, to: &out)
        case .array(let list):
            out += "["
            for (i, v) in list.enumerated() { if i > 0 { out += "," }; v.write(to: &out) }
            out += "]"
        case .object(let members):
            out += "{"
            for (i, key) in members.keys.sorted().enumerated() {
                if i > 0 { out += "," }
                JSON.quote(key, to: &out)
                out += ":"
                members[key]!.write(to: &out)
            }
            out += "}"
        }
    }

    private static func quote(_ s: String, to out: inout String) {
        out += "\""
        for c in s.unicodeScalars {
            switch c {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case _ where c.value < 0x20:
                let hex = String(c.value, radix: 16)
                out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
            default: out.unicodeScalars.append(c)
            }
        }
        out += "\""
    }

    private struct Reader {
        let bytes: UnsafeBufferPointer<UInt8>
        var at = 0

        mutating func space() { while at < bytes.count, bytes[at] == 32 || (bytes[at] >= 9 && bytes[at] <= 13) { at += 1 } }
        func peek() throws -> UInt8 { guard at < bytes.count else { throw BadJSON() }; return bytes[at] }
        mutating func word(_ text: StaticString, _ value: JSON) throws -> JSON {
            let n = text.utf8CodeUnitCount
            guard at + n <= bytes.count, (0..<n).allSatisfy({ bytes[at + $0] == text.utf8Start[$0] }) else { throw BadJSON() }
            at += n
            return value
        }

        mutating func value(_ depth: Int) throws -> JSON {
            guard depth < 200 else { throw BadJSON() }
            space()
            switch try peek() {
            case UInt8(ascii: "{"):
                at += 1
                var out: [String: JSON] = [:]
                space()
                if try peek() == UInt8(ascii: "}") { at += 1; return .object(out) }
                while true {
                    space()
                    let key = try string()
                    space()
                    guard try peek() == UInt8(ascii: ":") else { throw BadJSON() }
                    at += 1
                    out[key] = try value(depth + 1)
                    space()
                    let c = try peek()
                    at += 1
                    if c == UInt8(ascii: "}") { return .object(out) }
                    guard c == UInt8(ascii: ",") else { throw BadJSON() }
                }
            case UInt8(ascii: "["):
                at += 1
                var out: [JSON] = []
                space()
                if try peek() == UInt8(ascii: "]") { at += 1; return .array(out) }
                while true {
                    out.append(try value(depth + 1))
                    space()
                    let c = try peek()
                    at += 1
                    if c == UInt8(ascii: "]") { return .array(out) }
                    guard c == UInt8(ascii: ",") else { throw BadJSON() }
                }
            case UInt8(ascii: "\""): return .string(try string())
            case UInt8(ascii: "t"): return try word("true", .bool(true))
            case UInt8(ascii: "f"): return try word("false", .bool(false))
            case UInt8(ascii: "n"): return try word("null", .null)
            default:
                let start = at
                while at < bytes.count, "+-.eE0123456789".utf8.contains(bytes[at]) { at += 1 }
                guard at > start, let n = Double(String(decoding: bytes[start..<at], as: UTF8.self)) else { throw BadJSON() }
                return .number(n)
            }
        }

        mutating func hex() throws -> UInt32 {
            guard at + 4 <= bytes.count, let v = UInt32(String(decoding: bytes[at..<at + 4], as: UTF8.self), radix: 16) else { throw BadJSON() }
            at += 4
            return v
        }

        mutating func string() throws -> String {
            guard try peek() == UInt8(ascii: "\"") else { throw BadJSON() }
            at += 1
            var start = at
            var out = ""
            while true {
                let c = try peek()
                if c == UInt8(ascii: "\"") {
                    if start < at { out += String(decoding: bytes[start..<at], as: UTF8.self) }
                    at += 1
                    return out
                }
                if c != UInt8(ascii: "\\") { at += 1; continue }
                if start < at { out += String(decoding: bytes[start..<at], as: UTF8.self) }
                at += 1
                let e = try peek()
                at += 1
                switch e {
                case UInt8(ascii: "n"): out += "\n"
                case UInt8(ascii: "t"): out += "\t"
                case UInt8(ascii: "r"): out += "\r"
                case UInt8(ascii: "b"): out += "\u{8}"
                case UInt8(ascii: "f"): out += "\u{c}"
                case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): out.unicodeScalars.append(Unicode.Scalar(e))
                case UInt8(ascii: "u"):
                    var code = try hex()
                    if (0xD800..<0xDC00).contains(code), at + 6 <= bytes.count, bytes[at] == UInt8(ascii: "\\"), bytes[at + 1] == UInt8(ascii: "u") {
                        let back = at
                        at += 2
                        let low = try hex()
                        if (0xDC00..<0xE000).contains(low) { code = 0x10000 + (code - 0xD800) << 10 + (low - 0xDC00) } else { at = back }
                    }
                    out.unicodeScalars.append(Unicode.Scalar(code) ?? "\u{FFFD}")
                default: throw BadJSON()
                }
                start = at
            }
        }
    }
}

/// A number the way the web app writes it: 5, 0.1, 1e+21.
public func numberText(_ n: Double) -> String {
    if n.isNaN { return "NaN" }
    if n.isInfinite { return n > 0 ? "Infinity" : "-Infinity" }
    if n == 0 { return "0" }
    if n == n.rounded(), abs(n) < 1e15 { return String(Int64(n)) }
    // Swift writes the shortest digits that give the same number back, like the web does. Only the layout differs.
    let raw = "\(abs(n))".split(separator: "e")
    let parts = raw[0].split(separator: ".")
    var digits = String(parts[0]) + (parts.count > 1 ? String(parts[1]) : "")
    var point = parts[0].count + (raw.count > 1 ? Int(raw[1])! : 0)
    let zeros = digits.prefix { $0 == "0" }.count
    digits.removeFirst(zeros)
    point -= zeros
    while digits.last == "0" { digits.removeLast() }
    let size = abs(n)
    var out: String
    if size >= 1e-6 && size < 1e21 {
        if point <= 0 { out = "0." + String(repeating: "0", count: -point) + digits }
        else if point >= digits.count { out = digits + String(repeating: "0", count: point - digits.count) }
        else { out = digits.prefix(point) + "." + digits.dropFirst(point) }
    } else {
        out = digits.count == 1 ? digits : digits.prefix(1) + "." + digits.dropFirst()
        out += "e" + (point - 1 < 0 ? "-" : "+") + String(abs(point - 1))
    }
    return n < 0 ? "-" + out : out
}
