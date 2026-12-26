import Foundation

public enum ViewType: String, CaseIterable {
    case table, board, calendar, list, unknown
    public static func of(_ key: String?) -> ViewType { key.flatMap(ViewType.init(rawValue:)) ?? .unknown }
    public var label: String { self == .unknown ? "View" : words(rawValue) }
}

public struct Sort: Hashable {
    public var propertyId: String
    public var descending: Bool
    public init(_ propertyId: String, _ descending: Bool) { self.propertyId = propertyId; self.descending = descending }
    public var json: JSON { ["propertyId": .string(propertyId), "direction": descending ? "descending" : "ascending"] }
}

public struct Grouping: Hashable {
    public var propertyId: String
    public var hideEmpty: Bool
    public var sort: String
}

public struct FilterRule: Hashable {
    public var propertyId: String
    public var op: String
    /// The stored `{type, …}` value; nil while the person has not picked one.
    public var value: JSON?
    public init(_ propertyId: String, _ op: String, _ value: JSON? = nil) { self.propertyId = propertyId; self.op = op; self.value = value }
}

public struct FilterGroup: Hashable {
    public var any: Bool
    public var filters: [Filter]
    public init(any: Bool, _ filters: [Filter]) { self.any = any; self.filters = filters }
}

/// A filter tree. A node this version cannot read is kept as it is and matches every row.
public indirect enum Filter: Hashable {
    case group(FilterGroup)
    case rule(FilterRule)
    case unreadable(JSON)

    public var json: JSON {
        switch self {
        case .group(let g): return ["type": "group", "operator": g.any ? "or" : "and", "filters": .array(g.filters.map(\.json))]
        case .rule(let r): return .of(["type": "property", "propertyId": .string(r.propertyId), "operator": .string(r.op), "value": r.value])
        case .unreadable(let raw): return raw
        }
    }

    private static let VALUE_TYPES: Set<String> = ["exact", "relative", "range", "option", "status_group", "user", "me", "row"]

    public init(_ raw: JSON) {
        self = .unreadable(raw)
        switch raw["type"].str {
        case "group":
            guard let op = raw["operator"].str, op == "or" || op == "and", let list = raw["filters"].list else { return }
            self = .group(FilterGroup(any: op == "or", list.map(Filter.init)))
        case "property":
            guard let id = raw["propertyId"].str, let op = raw["operator"].str, Operators.known.contains(op) else { return }
            if let value = raw["value"], !Filter.VALUE_TYPES.contains(value["type"].str ?? "") { return }
            self = .rule(FilterRule(id, op, raw["value"]))
        default: return
        }
    }
}

public struct QuickFilter: Hashable, Identifiable {
    public let id: String
    public let propertyId: String
    public let op: String
}

/// A saved view. It wraps the stored document and changes single members of it, so settings written by a newer Qotion
/// survive an edit from this app.
public struct ViewConfig: Hashable {
    public let doc: JSON
    public init(_ doc: JSON) { self.doc = doc }

    public var id: String { doc["id"].str ?? "" }
    public var name: String { doc["name"].str ?? "" }
    public var type: ViewType { .of(doc["type"].str) }
    public var visible: [String] { doc["visible"].strings }
    public var sorts: [Sort] { (doc["sorts"].list ?? []).compactMap { s in s["propertyId"].str.map { Sort($0, s["direction"].str == "descending") } } }
    public var filter: FilterGroup? {
        guard let raw = doc["filter"] else { return nil }
        let node = Filter(raw)
        if case .group(let g) = node { return g }
        return FilterGroup(any: false, [node])
    }
    public var group: Grouping? { doc["group"].flatMap { g in g["propertyId"].str.map { Grouping(propertyId: $0, hideEmpty: g["hideEmpty"].bool == true, sort: g["sort"].str ?? "manual") } } }
    public var calendarBy: String? { doc["calendarBy"].str }
    public var colorColumns: Bool { doc["colorColumns"].bool == true }
    public var cardPreview: String { doc["cardPreview"]?["type"].str ?? "none" }
    public var cardPreviewProperty: String? { doc["cardPreview"]?["propertyId"].str }
    public var quickFilters: [QuickFilter] {
        (doc["quickFilters"].list ?? []).compactMap { q in
            guard let id = q["id"].str, let p = q["propertyId"].str, let op = q["operator"].str, op == "enum_is" || op == "status_is_group" else { return nil }
            return QuickFilter(id: id, propertyId: p, op: op)
        }
    }
    public func width(_ propertyId: String) -> Int? { doc["widths"]?[propertyId].num.map { Int($0) } }
    public func calculation(_ propertyId: String) -> String? { doc["calculations"]?[propertyId].str }

    public func with(_ changes: [String: JSON?]) -> ViewConfig { ViewConfig(doc.with(changes)) }
    public func with(filter: FilterGroup?) -> ViewConfig { with(["filter": filter.flatMap { $0.filters.isEmpty ? nil : Filter.group($0).json }]) }
    public func with(sorts: [Sort]) -> ViewConfig {
        let stored = Dictionary((doc["sorts"].list ?? []).map { ($0["propertyId"].str ?? "", $0) }, uniquingKeysWith: { $1 })
        return with(["sorts": .array(sorts.map { s in (stored[s.propertyId] ?? [:]).with(s.json.obj!.mapValues { Optional($0) }) })])
    }
    public func with(visible ids: [String]) -> ViewConfig { with(["visible": .strings(ids)]) }
    public func with(group propertyId: String?) -> ViewConfig {
        with(["group": propertyId.map { ["propertyId": .string($0), "hideEmpty": .bool(group?.hideEmpty ?? false), "sort": "manual"] }])
    }
    public func with(calculation kind: String?, of propertyId: String) -> ViewConfig { with(["calculations": (doc["calculations"] ?? [:]).with([propertyId: kind.map(JSON.string)])]) }
    public func with(width: Int, of propertyId: String) -> ViewConfig { with(["widths": (doc["widths"] ?? [:]).with([propertyId: .number(Double(width))])]) }
}
