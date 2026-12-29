import Foundation

private let MAX_LENGTH = 1000, MAX_DEPTH = 32, MAX_NODES = 500, MAX_STEPS = 10_000

public struct FormulaError: Error, LocalizedError {
    public let message: String
    public var errorDescription: String? { message }
}
private func bad(_ message: String) -> FormulaError { FormulaError(message: message) }

/// A formula's result or input.
public enum FormulaValue: Equatable {
    case none, number(Double), text(String), flag(Bool)

    var double: Double? { if case .number(let n) = self { return n }; return nil }
    var isText: Bool { if case .text = self { return true }; return false }
    var asText: String {
        switch self {
        case .none: return ""
        case .number(let n): return numberText(n)
        case .text(let s): return s
        case .flag(let b): return b ? "true" : "false"
        }
    }
    var asNumber: Double { switch self { case .number(let n): return n; case .flag(true): return 1; default: return 0 } }
    var truthy: Bool {
        switch self {
        case .none, .flag(false): return false
        case .text(let s): return !s.isEmpty
        case .number(let n): return n != 0 && !n.isNaN
        case .flag(true): return true
        }
    }
}

public indirect enum Formula: Equatable {
    case literal(FormulaValue), prop(String), call(String, [Formula]), binary(String, Formula, Formula), negate(Formula)
}

private struct Token {
    enum Kind: Equatable { case number(Double), string(String), word(String), op(String) }
    let kind: Kind
    let start: Int
    let end: Int
}

private func tokenize(_ src: [Character]) throws -> [Token] {
    if src.count > MAX_LENGTH { throw bad("The formula is longer than \(MAX_LENGTH) characters") }
    func isDigit(_ c: Character) -> Bool { c >= "0" && c <= "9" }
    func isLetter(_ c: Character) -> Bool { (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c == "_" }
    var out: [Token] = []
    var i = 0
    while i < src.count {
        let c = src[i], start = i
        if c.isWhitespace || c == "\u{FEFF}" { i += 1; continue }
        if isDigit(c) || c == "." {
            while i < src.count, isDigit(src[i]) || src[i] == "." { i += 1 }
            let raw = String(src[start..<i])
            guard raw != ".", raw.filter({ $0 == "." }).count <= 1, let n = Double(raw.hasSuffix(".") ? raw + "0" : raw.hasPrefix(".") ? "0" + raw : raw) else { throw bad("\"\(raw)\" is not a number") }
            out.append(Token(kind: .number(n), start: start, end: i))
        } else if c == "\"" {
            var text = ""
            i += 1
            while true {
                guard i < src.count else { throw bad("A quote is not closed") }
                if src[i] == "\"" { break }
                if src[i] == "\\" { i += 1; guard i < src.count else { throw bad("A quote is not closed") } }
                text.append(src[i])
                i += 1
            }
            i += 1
            out.append(Token(kind: .string(text), start: start, end: i))
        } else if isLetter(c) {
            while i < src.count, isLetter(src[i]) || isDigit(src[i]) { i += 1 }
            out.append(Token(kind: .word(String(src[start..<i])), start: start, end: i))
        } else {
            let two = String(src[i..<min(i + 2, src.count)])
            let op = [">=", "<=", "==", "!="].contains(two) ? two : String(c)
            if op.count == 1 && !"+-*/><(),".contains(c) { throw bad("\"\(c)\" is not expected here") }
            i += op.count
            out.append(Token(kind: .op(op), start: start, end: i))
        }
    }
    return out
}

private let ARITY: [String: ClosedRange<Int>] = ["if": 2...3, "round": 1...1, "abs": 1...1, "min": 1...64, "max": 1...64, "empty": 1...1]

private struct Parser {
    let tokens: [Token]
    var at = 0
    var nodes = 0

    mutating func parse() throws -> Formula {
        if tokens.isEmpty { throw bad("The formula is empty") }
        let out = try comparison(0)
        if at != tokens.count { throw bad("There is something extra at the end") }
        return out
    }

    private mutating func node(_ node: Formula) throws -> Formula {
        nodes += 1
        if nodes > MAX_NODES { throw bad("The formula is too large") }
        return node
    }
    private func deep(_ depth: Int) throws { if depth > MAX_DEPTH { throw bad("The formula is nested too deeply") } }
    private var op: String? { at < tokens.count ? { if case .op(let v) = tokens[at].kind { return v }; return nil }() : nil }
    private mutating func expect(_ value: String) throws { if op != value { throw bad("\"\(value)\" is missing") }; at += 1 }

    private mutating func chain(_ ops: Set<String>, _ depth: Int, _ next: (inout Parser, Int) throws -> Formula) throws -> Formula {
        var left = try next(&self, depth)
        while let op, ops.contains(op) {
            at += 1
            left = try node(.binary(op, left, try next(&self, depth)))
        }
        return left
    }
    private mutating func comparison(_ depth: Int) throws -> Formula {
        try deep(depth)
        return try chain([">", "<", ">=", "<=", "==", "!="], depth) { try $0.sum($1) }
    }
    private mutating func sum(_ depth: Int) throws -> Formula { try chain(["+", "-"], depth) { try $0.term($1) } }
    private mutating func term(_ depth: Int) throws -> Formula { try chain(["*", "/"], depth) { try $0.primary($1) } }

    private mutating func primary(_ depth: Int) throws -> Formula {
        try deep(depth)
        guard at < tokens.count else { throw bad("The formula is not finished") }
        let token = tokens[at]
        at += 1
        switch token.kind {
        case .number(let n): return try node(.literal(.number(n)))
        case .string(let s): return try node(.literal(.text(s)))
        case .word(let w): return try named(w, depth)
        case .op("("): let inner = try comparison(depth + 1); try expect(")"); return inner
        case .op("-"): return try node(.negate(try primary(depth + 1)))
        case .op(let o): throw bad("\"\(o)\" is not expected here")
        }
    }

    private mutating func named(_ name: String, _ depth: Int) throws -> Formula {
        if op != "(" {
            if name == "empty" { return try node(.literal(.none)) }
            throw bad("\"\(name)\" is not known")
        }
        if name == "prop" { return try prop(depth) }
        guard let arity = ARITY[name] else { throw bad("There is no function \"\(name)\"") }
        try expect("(")
        var args: [Formula] = []
        if op != ")" {
            args.append(try comparison(depth + 1))
            while op == "," { at += 1; args.append(try comparison(depth + 1)) }
        }
        try expect(")")
        if !arity.contains(args.count) { throw bad("\(name)() takes \(arity.lowerBound == arity.upperBound ? "\(arity.lowerBound)" : "\(arity.lowerBound) to \(arity.upperBound)") values") }
        return try node(.call(name, args))
    }

    private mutating func prop(_ depth: Int) throws -> Formula {
        try expect("(")
        guard at < tokens.count, case .string(let id) = tokens[at].kind else { throw bad("prop() needs a property name in quotes") }
        at += 1
        try expect(")")
        try deep(depth + 1)
        if UUID(uuidString: id) == nil { throw bad("There is no property \"\(id)\"") }
        return try node(.prop(id))
    }
}

private final class Parsed { let result: Result<Formula, Error>; init(_ r: Result<Formula, Error>) { result = r } }
private let parsed: NSCache<NSString, Parsed> = { let c = NSCache<NSString, Parsed>(); c.countLimit = 512; return c }()

public func parseFormula(_ src: String) throws -> Formula {
    if let hit = parsed.object(forKey: src as NSString) { return try hit.result.get() }
    let result = Result<Formula, Error> { var p = Parser(tokens: try tokenize(Array(src))); return try p.parse() }
    parsed.setObject(Parsed(result), forKey: src as NSString)
    return try result.get()
}

/// Counts the work of one cell, formulas it refers to included.
public final class FormulaBudget { fileprivate var steps = 0; public init() {} }

private func compare(_ op: String, _ a: FormulaValue, _ b: FormulaValue) -> Bool {
    let x = a == .none ? .number(0) : a, y = b == .none ? .number(0) : b
    if op == "==" { return x == y }
    if op == "!=" { return x != y }
    if case .text(let s) = x, case .text(let t) = y {
        // By UTF-16 units, as JavaScript does.
        let less = s.utf16.lexicographicallyPrecedes(t.utf16), more = t.utf16.lexicographicallyPrecedes(s.utf16)
        switch op { case ">": return more; case "<": return less; case ">=": return !less; default: return !more }
    }
    let m = x.asNumber, n = y.asNumber
    switch op { case ">": return m > n; case "<": return m < n; case ">=": return m >= n; default: return m <= n }
}

private func arithmetic(_ op: String, _ a: FormulaValue, _ b: FormulaValue) -> FormulaValue {
    if op == "+" && (a.isText || b.isText) { return .text(a.asText + b.asText) }
    let x = a.double ?? 0, y = b.double ?? 0
    switch op { case "+": return .number(x + y); case "-": return .number(x - y); case "*": return .number(x * y); default: return y == 0 ? .none : .number(x / y) }
}

public func evaluateFormula(_ formula: Formula, _ budget: FormulaBudget = FormulaBudget(), _ get: (String) throws -> FormulaValue) throws -> FormulaValue {
    func number(_ v: Double?) -> FormulaValue { v.map(FormulaValue.number) ?? .none }
    func eval(_ node: Formula) throws -> FormulaValue {
        budget.steps += 1
        if budget.steps > MAX_STEPS { throw bad("The formula takes too long") }
        switch node {
        case .literal(let v): return v
        case .prop(let id): return try get(id)
        case .negate(let of): return number(try eval(of).double.map { -$0 })
        case .binary(let op, let l, let r):
            let a = try eval(l), b = try eval(r)
            return "+-*/".contains(op) ? arithmetic(op, a, b) : .flag(compare(op, a, b))
        case .call(let name, let args):
            switch name {
            case "if": return try eval(args[0]).truthy ? eval(args[1]) : args.count > 2 ? eval(args[2]) : .none
            // Halves go up, as on the web: -2.5 rounds to -2.
            case "round": return number(try eval(args[0]).double.map { ($0 + 0.5).rounded(.down) })
            case "abs": return number(try eval(args[0]).double.map(abs))
            case "min": return number(try args.compactMap { try eval($0).double }.min())
            case "max": return number(try args.compactMap { try eval($0).double }.max())
            default: let v = try eval(args[0]); return .flag(v == .none || v == .text("") || v == .number(0))
            }
        }
    }
    return try eval(formula)
}

private func mapNames(_ src: String, _ change: (String) throws -> String) throws -> String {
    let chars = Array(src), tokens = try tokenize(chars)
    var out = "", from = 0
    for i in 0..<max(0, tokens.count - 3) {
        guard tokens[i].kind == .word("prop"), tokens[i + 1].kind == .op("("), case .string(let name) = tokens[i + 2].kind, tokens[i + 3].kind == .op(")") else { continue }
        out += String(chars[from..<tokens[i + 2].start]) + "\"" + (try change(name)).replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
        from = tokens[i + 2].end
    }
    return out + String(chars[from...])
}

/// The formula with property names, for showing and editing.
public func formulaToDisplay(_ src: String, _ nameOf: (String) -> String?) -> String { (try? mapNames(src) { nameOf($0) ?? $0 }) ?? src }

/// The stored form of a typed formula. Throws a `FormulaError` with a message for the person.
public func formulaFromDisplay(_ src: String, _ idOf: (String) -> String?) throws -> String {
    let out = try mapNames(src) { name in
        guard let id = idOf(name) else { throw bad("There is no property \"\(name)\"") }
        return id
    }
    _ = try parseFormula(out)
    return out
}
