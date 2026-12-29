import Foundation

/// Names of what values refer to: members and linked pages.
public struct Names {
    public var people: [String: String]
    public var related: [String: String]
    public init(people: [String: String] = [:], related: [String: String] = [:]) { self.people = people; self.related = related }
}

private func startOf(_ v: JSON?) -> String { DateValue(v)?.start ?? v?["start"].str ?? "" }
/// Twelve digits, so 0.1 + 0.2 shows as 0.3.
private func tidy(_ n: Double) -> Double { n.isFinite ? Double(String(format: "%.11e", n)) ?? n : n }

/// The plain value behind a rollup: a number (a percentage as 0 to 100), a date, the list as text, or nil.
public func rollupPlain(_ v: JSON?) -> JSON? {
    guard let r = v, r.obj != nil else { return nil }
    switch r["kind"].str {
    case "number": return r["value"].num.map { .number(tidy(r["format"].str == "percent" ? $0 * 100 : $0)) }
    case "date": return r["value"]
    case "list": let items = r["items"].strings; return items.isEmpty ? nil : .string(items.joined(separator: ", "))
    default: return nil
    }
}

public func isEmptyValue(_ def: PropertyDef, _ value: JSON?) -> Bool {
    guard let v = value.orNil else { return true }
    switch def.type {
    case .title, .text: return plainText(v).isEmpty
    case .number: return v.num == nil
    case .select, .status, .email, .phone, .url, .createdBy, .lastEditedBy: return (v.str ?? "").isEmpty
    case .multiSelect: return (v.list ?? []).isEmpty
    case .date, .createdTime, .lastEditedTime: return (v["start"].str ?? "").isEmpty
    case .checkbox: return v.bool == nil
    case .files: return filesOf(v).isEmpty
    case .person, .relation: return v.strings.isEmpty
    case .formula: return v.str == ""
    case .rollup: return rollupPlain(v) == nil
    case .unknown: return true
    }
}

public enum Order { public static func of<T: Comparable>(_ a: T, _ b: T) -> Int { a < b ? -1 : a == b ? 0 : 1 } }

/// How text sorts: ignoring case, with numbers inside it by size.
public func compareText(_ a: String, _ b: String) -> Int {
    let (p, q) = (a.lowercased(), b.lowercased())
    if p == q { return 0 }
    func plain(_ s: String) -> [Unicode.Scalar] {
        s.utf8.allSatisfy { $0 < 128 } ? Array(s.unicodeScalars) : s.decomposedStringWithCanonicalMapping.unicodeScalars.filter { $0.properties.generalCategory != .nonspacingMark }
    }
    // Spaces first, then punctuation, digits and letters, as in the web app.
    func rank(_ c: Unicode.Scalar) -> Int { c.properties.isWhitespace ? 0 : c.properties.generalCategory == .decimalNumber ? 2 : c.properties.isAlphabetic ? 3 : 1 }
    func isDigit(_ c: Unicode.Scalar) -> Bool { c.value >= 48 && c.value <= 57 }
    let (x, y) = (plain(p), plain(q))
    var i = 0, j = 0
    while i < x.count && j < y.count {
        if isDigit(x[i]) && isDigit(y[j]) {
            let m = x[i...].prefix(while: isDigit), n = y[j...].prefix(while: isDigit)
            let (s, t) = (m.drop { $0 == "0" }, n.drop { $0 == "0" })
            if s.count != t.count { return Order.of(s.count, t.count) }
            for (c, d) in zip(s, t) where c != d { return Order.of(c, d) }
            i += m.count
            j += n.count
        } else {
            let order = Order.of(rank(x[i]), rank(y[j]))
            if order != 0 { return order }
            if x[i] != y[j] { return Order.of(x[i], y[j]) }
            i += 1
            j += 1
        }
    }
    let left = Order.of(x.count - i, y.count - j)
    return left != 0 ? left : Order.of(p, q)
}

private func comparePeople(_ a: String?, _ b: String?, _ names: Names) -> Int {
    let x = a.flatMap { names.people[$0] }, y = b.flatMap { names.people[$0] }
    switch (x, y) {
    case let (x?, y?): let o = compareText(x, y); return o != 0 ? o : compareText(a ?? "", b ?? "")
    case (_?, nil): return -1
    case (nil, _?): return 1
    default: return compareText(a ?? "", b ?? "")
    }
}

private func compareRelations(_ a: [String], _ b: [String], _ names: Names) -> Int {
    let x = a.lazy.compactMap { names.related[$0] }.first, y = b.lazy.compactMap { names.related[$0] }.first
    switch (x, y) {
    case let (x?, y?): let o = compareText(x, y); return o != 0 ? o : Order.of(a.count, b.count)
    case (_?, nil): return -1
    case (nil, _?): return 1
    default: return Order.of(a.count, b.count)
    }
}

/// A formula or rollup result as text.
private func scalarText(_ v: JSON?) -> String { v.str ?? v.num.map(numberText) ?? v.bool.map { $0 ? "true" : "false" } ?? plainText(v) }

/// Compares two values that are not empty.
private func compareFilled(_ def: PropertyDef, _ a: JSON?, _ b: JSON?, _ names: Names) -> Int {
    func rank(_ id: String?) -> Int { def.options.firstIndex { $0.id == id } ?? Int.max }
    func flag(_ v: JSON?) -> Int { v.bool == true ? 1 : 0 }
    switch def.type {
    case .number: return Order.of(a.num ?? 0, b.num ?? 0)
    case .checkbox: return Order.of(flag(a), flag(b))
    case .select, .status: return Order.of(rank(a.str), rank(b.str))
    case .multiSelect:
        let x = a.strings.map(rank), y = b.strings.map(rank)
        for (p, q) in zip(x, y) where p != q { return Order.of(p, q) }
        return Order.of(x.count, y.count)
    case .date, .createdTime, .lastEditedTime: return Order.of(startOf(a), startOf(b))
    case .files: return compareText(filesOf(a).map(\.name).joined(separator: ", "), filesOf(b).map(\.name).joined(separator: ", "))
    case .formula:
        if let x = a.num, let y = b.num { return Order.of(x, y) }
        if a.bool != nil, b.bool != nil { return Order.of(flag(a), flag(b)) }
        return compareText(scalarText(a), scalarText(b))
    case .createdBy, .lastEditedBy: return comparePeople(a.str, b.str, names)
    case .person: let o = comparePeople(a.strings.first, b.strings.first, names); return o != 0 ? o : Order.of(a.strings.count, b.strings.count)
    case .relation: return compareRelations(a.strings, b.strings, names)
    case .rollup:
        let x = rollupPlain(a), y = rollupPlain(b)
        if let m = x.num, let n = y.num { return Order.of(m, n) }
        if x.obj != nil, y.obj != nil { return Order.of(startOf(x), startOf(y)) }
        return compareText(scalarText(x), scalarText(y))
    case .unknown: return 0
    default: return compareText(plainText(a), plainText(b))
    }
}

/// Sort order of two values. Empty values come last whichever way the sort goes.
public func compareValues(_ def: PropertyDef, _ a: JSON?, _ b: JSON?, _ names: Names, descending: Bool = false) -> Int {
    switch (isEmptyValue(def, a), isEmptyValue(def, b)) {
    case (true, true): return 0
    case (true, false): return 1
    case (false, true): return -1
    default: let o = compareFilled(def, a, b, names); return descending ? -o : o
    }
}

private func commas(_ n: Double) -> String {
    var parts = String(format: "%.3f", abs(n)).split(separator: ".").map(String.init)
    while parts[1].last == "0" { parts[1].removeLast() }
    var whole = ""
    for (i, c) in parts[0].enumerated() { if i > 0 && (parts[0].count - i) % 3 == 0 { whole += "," }; whole.append(c) }
    return (n < 0 ? "-" : "") + whole + (parts[1].isEmpty ? "" : "." + parts[1])
}

private func rollupText(_ v: JSON?, _ zone: TimeZone) -> String {
    guard let r = v else { return "" }
    switch r["kind"].str {
    case "list": return r["items"].strings.joined(separator: ", ")
    case "date": return formatDate(DateValue(r["value"]), zone)
    case "number":
        guard let n = r["value"].num else { return "" }
        switch r["format"].str {
        case "percent": return numberText((n * 10_000).rounded(.toNearestOrEven) / 100) + "%"
        case "number_with_commas": return commas(n)
        default: return numberText(tidy(n))
        }
    default: return ""
    }
}

/// A value as text, the way a table cell shows it.
public func formatValue(_ def: PropertyDef, _ value: JSON?, _ zone: TimeZone, _ names: Names = Names()) -> String {
    guard let v = value.orNil else { return "" }
    switch def.type {
    case .title, .text: return plainText(v)
    case .number:
        guard let n = v.num else { return "" }
        return def.numberFormat == "number_with_commas" ? commas(n) : numberText(n) + (def.numberFormat == "percent" ? "%" : "")
    case .select, .status: return def.option(v.str)?.name ?? ""
    case .multiSelect: return def.picked(v).map(\.name).joined(separator: ", ")
    case .email, .phone, .url: return v.str ?? ""
    case .checkbox: return v.bool == true ? "✓" : ""
    case .date, .createdTime, .lastEditedTime: return formatDate(DateValue(v), zone)
    case .files: return filesOf(v).map(\.name).joined(separator: ", ")
    case .formula: return scalarText(v)
    case .createdBy, .lastEditedBy: guard let id = v.str, !id.isEmpty else { return "" }; return names.people[id] ?? "Unknown user"
    case .person: return v.strings.map { names.people[$0] ?? "Unknown user" }.joined(separator: ", ")
    case .relation: return v.strings.compactMap { names.related[$0] }.joined(separator: ", ")
    case .rollup: return rollupText(v, zone)
    case .unknown: return ""
    }
}

/// The number a person typed, or nil when it is not one. A percent column also takes "50%".
public func parseNumberInput(_ text: String, _ format: String) -> Double? {
    var digits = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if format == "percent" && digits.hasSuffix("%") { digits = String(digits.dropLast()).trimmingCharacters(in: .whitespaces) }
    guard digits.range(of: #"^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][+-]?\d+)?$"#, options: .regularExpression) != nil else { return nil }
    guard let n = Double(digits.replacingOccurrences(of: ",", with: "")), n.isFinite else { return nil }
    return n == 0 ? 0 : n
}
