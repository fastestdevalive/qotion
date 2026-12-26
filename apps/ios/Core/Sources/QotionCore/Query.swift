import Foundation

/// What the query engine reads of a database row.
public protocol QueryRow {
    var id: String { get }
    var createdAt: String { get }
    var createdBy: String? { get }
    var editedAt: String? { get }
    var editedBy: String? { get }
    var props: [String: JSON] { get }
    /// Rollup values the server worked out for this viewer.
    var rollups: [String: JSON] { get }
}

public struct RowGroup<R>: Identifiable {
    /// The option id, `v:<value>` for other types, or `__empty`.
    public let key: String
    public let label: String
    public var option: SelectOption?
    /// What a new row of this group holds in the grouped property; nil for "no value".
    public var value: JSON?
    public var rows: [R]
    public var id: String { key }
}

private final class CellReader {
    private let row: QueryRow
    private let schema: Schema
    private var open: Set<String> = []
    private var done: [String: JSON?] = [:]
    private let budget = FormulaBudget()

    init(_ row: QueryRow, _ schema: Schema) { self.row = row; self.schema = schema }

    func read(_ id: String) -> JSON? {
        if let hit = done[id] { return hit }
        guard let def = schema[id] else { return row.props[id].orNil }
        switch def.type {
        case .formula:
            guard open.insert(id).inserted else { return nil }
            defer { open.remove(id) }
            guard def.config["formulaVersion"].num == 1 else { return nil }
            var out: JSON?
            if let result = try? evaluateFormula(try parseFormula(def.expression), budget, input) {
                switch result {
                case .number(let n): out = .number(n)
                case .text(let s): out = .string(s)
                case .flag(let b): out = .bool(b)
                case .none: out = nil
                }
            }
            done[id] = .some(out)
            return out
        case .createdTime: return ["start": .string(row.createdAt)]
        case .lastEditedTime: return ["start": .string(row.editedAt ?? row.createdAt)]
        case .createdBy: return row.createdBy.map(JSON.string)
        case .lastEditedBy: return (row.editedBy ?? row.createdBy).map(JSON.string)
        case .rollup: return row.rollups[id].orNil
        default: return row.props[id].orNil
        }
    }

    /// What a formula sees of another property: options by name, dates by their start, no bare ids.
    private func input(_ id: String) -> FormulaValue {
        func text(_ s: String?) -> FormulaValue { s.map(FormulaValue.text) ?? .none }
        let raw = read(id)
        let def = schema[id]
        switch def?.type {
        case .person, .relation, .createdBy, .lastEditedBy: return .none
        case .select, .status: return text(def!.option(raw.str)?.name)
        case .multiSelect: return .text(def!.picked(raw).map(\.name).joined(separator: ", "))
        case .rollup:
            switch raw?["kind"].str {
            case "list": return .text(raw!["items"].strings.joined(separator: ", "))
            case "number": return raw!["value"].num.map(FormulaValue.number) ?? .none
            case "date": return text(DateValue(raw!["value"])?.start)
            default: return .none
            }
        default:
            switch raw {
            case nil, .null: return .none
            case .string(let s): return .text(s)
            case .number(let n): return .number(n)
            case .bool(let b): return .flag(b)
            case .object: return text(DateValue(raw)?.start)
            case .array: return .text(plainText(raw))
            }
        }
    }
}

/// A row's value for one property, formulas and created/edited values included. Nil when there is none.
public func cellValue(_ row: QueryRow, _ id: String, _ schema: Schema) -> JSON? { CellReader(row, schema).read(id) }

/// A rule naming an option the property no longer has: it filters nothing.
public func isStaleOptionRule(_ rule: FilterRule, _ def: PropertyDef?) -> Bool {
    guard let def, def.type.hasOptions, rule.op.hasPrefix("enum_") || rule.op.hasPrefix("status_"), let value = rule.value else { return false }
    let target: String?
    switch value["type"].str { case "option": target = value["optionId"].str; case "exact": target = exactText(value["value"]); default: target = nil }
    return target != nil && def.option(target) == nil
}

/// A rule on a deleted property, or a group of only such rules: kept, because undo brings the property back, but ignored.
public func isOrphan(_ node: Filter, _ schema: Schema) -> Bool {
    switch node {
    case .unreadable: return false
    case .rule(let r): return schema[r.propertyId] == nil
    case .group(let g): return !g.filters.isEmpty && g.filters.allSatisfy { isOrphan($0, schema) }
    }
}

private func exactText(_ v: JSON?) -> String { v.str ?? v.num.map(numberText) ?? v.bool.map { $0 ? "true" : "false" } ?? "" }

private struct Matcher {
    let schema: Schema
    let ctx: QueryContext

    func matches(_ row: QueryRow, _ node: Filter) -> Bool {
        switch node {
        case .unreadable: return true
        case .rule(let r): return rule(row, r)
        case .group(let g): return matches(row, g)
        }
    }

    func matches(_ row: QueryRow, _ g: FilterGroup) -> Bool {
        let live = g.filters.filter { !isOrphan($0, schema) }
        if live.isEmpty { return true }
        return g.any ? choices(live).contains { matches(row, $0) } : live.allSatisfy { matches(row, $0) }
    }

    /// In "Status is A or B", a deleted option drops out instead of matching everything.
    private func choices(_ filters: [Filter]) -> [Filter] {
        var rules: [FilterRule] = []
        for f in filters { guard case .rule(let r) = f, r.op == "enum_is", r.propertyId == rules.first?.propertyId ?? r.propertyId else { return filters }; rules.append(r) }
        let kept = rules.filter { !isStaleOptionRule($0, schema[$0.propertyId]) }
        return kept.isEmpty ? filters : kept.map(Filter.rule)
    }

    private func rule(_ row: QueryRow, _ rule: FilterRule) -> Bool {
        let def = schema[rule.propertyId]
        if def?.type == .unknown || isStaleOptionRule(rule, def) { return true }
        let raw = cellValue(row, rule.propertyId, schema)
        let op = rule.op
        if op == "is_empty" || op == "is_not_empty" { return (def.map { isEmptyValue($0, raw) } ?? (raw == nil || raw.str == "")) == (op == "is_empty") }
        let v = def?.type == .rollup ? rollupPlain(raw) : raw
        let value = rule.value
        let kind = value?["type"].str
        func holds(_ target: String?) -> Bool { target != nil && (v.list != nil ? v.strings.contains(target!) : v.str == target) }
        switch op.prefix(while: { $0 != "_" }) {
        case "date": return date(v, op, value, kind)
        case "status":
            let hit: Bool
            switch kind {
            case "status_group": hit = def?.statusGroup(of: v.str)?.id == value?["groupId"].str
            case "option": hit = v.str == value?["optionId"].str
            case "exact": hit = v.str != nil && v.str == value?["value"].str
            default: return true
            }
            return op == "status_is_not" ? !hit : hit
        case "enum":
            guard kind == "option" || kind == "exact" else { return true }
            return holds(kind == "option" ? value?["optionId"].str : value?["value"].str) == (op == "enum_is")
        case "person":
            guard kind == "user" || kind == "me" else { return true }
            return holds(kind == "user" ? value?["userId"].str : ctx.me) == (op == "person_is")
        case "relation": return kind != "row" || v.strings.contains(value?["rowId"].str ?? "\u{0}") == (op == "relation_contains")
        case "checkbox": return kind != "exact" || ((v.bool == true) == truthy(value?["value"])) == (op == "checkbox_is")
        case "string": return kind != "exact" || string(plainText(v), op, exactText(value?["value"]))
        case "number": return kind != "exact" || number(v.num, op, value?["value"])
        default: return true
        }
    }

    private func truthy(_ v: JSON?) -> Bool { v.bool ?? v.num.map { $0 != 0 } ?? !(v.str ?? "").isEmpty }

    private func string(_ text: String, _ op: String, _ wanted: String) -> Bool {
        if wanted.isEmpty { return true }
        let s = text.lowercased(), t = wanted.lowercased()
        switch op {
        case "string_is": return s == t
        case "string_is_not": return s != t
        case "string_contains": return s.contains(t)
        case "string_does_not_contain": return !s.contains(t)
        case "string_starts_with": return s.hasPrefix(t)
        default: return s.hasSuffix(t)
        }
    }

    private func number(_ n: Double?, _ op: String, _ wanted: JSON?) -> Bool {
        let typed = wanted.str?.trimmingCharacters(in: .whitespacesAndNewlines)
        let t = wanted.num ?? typed.flatMap { $0.isEmpty ? 0 : Double($0) } ?? .nan
        guard let n else { return false }
        switch op {
        case "number_equals": return n == t
        case "number_does_not_equal": return n != t
        case "number_greater_than": return n > t
        case "number_greater_than_or_equal_to": return n >= t
        case "number_less_than": return n < t
        default: return n <= t
        }
    }

    private func date(_ v: JSON?, _ op: String, _ value: JSON?, _ kind: String?) -> Bool {
        if op == "date_is_within" {
            guard kind == "range", let range = value?["value"].str.flatMap(RelativeRange.init(rawValue:)) else { return true }
            return DateValue(v).map { range.resolve(ctx).contains($0.day(ctx.zone)) } ?? false
        }
        let target: Day?
        switch kind {
        case "relative": target = value?["value"].str.flatMap(RelativeDay.init(rawValue:))?.resolve(ctx.today)
        case "exact":
            let raw = exactText(value?["value"])
            target = DateValue(["start": .string(raw)])?.day(ctx.zone) ?? Day(String(raw.prefix(10)))
        default: target = nil
        }
        guard let target else { return true }
        guard let day = DateValue(v)?.day(ctx.zone) else { return false }
        switch op {
        case "date_is": return day == target
        case "date_is_before": return day < target
        case "date_is_after": return day > target
        case "date_is_on_or_before": return day <= target
        default: return day >= target
        }
    }
}

public func matchesFilter(_ row: QueryRow, _ filter: FilterGroup?, _ schema: Schema, _ ctx: QueryContext) -> Bool { filter.map { Matcher(schema: schema, ctx: ctx).matches(row, $0) } ?? true }

/// Chip choices as a filter: each chip matches any of its picked values, and every chip must match.
public func quickFilterGroup(_ quickFilters: [QuickFilter], _ picked: [String: [String]]) -> FilterGroup {
    FilterGroup(any: false, quickFilters.compactMap { q in
        let rules = (picked[q.id] ?? []).map { value -> Filter in
            q.op == "status_is_group" ? .rule(FilterRule(q.propertyId, "status_is_group", ["type": "status_group", "groupId": .string(value)]))
                : .rule(FilterRule(q.propertyId, "enum_is", ["type": "option", "optionId": .string(value)]))
        }
        return rules.isEmpty ? nil : .group(FilterGroup(any: true, rules))
    })
}

public func matchesSearch(_ row: QueryRow, _ search: String, _ schema: Schema) -> Bool {
    let needle = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if needle.isEmpty { return true }
    func has(_ s: String?) -> Bool { s?.lowercased().contains(needle) == true }
    return schema.defs.contains { def in
        let raw = cellValue(row, def.id, schema)
        switch def.type {
        case .title, .text: return has(plainText(raw))
        case .files: return has(filesOf(raw).map(\.name).joined(separator: ", "))
        case .multiSelect: return def.picked(raw).contains { has($0.name) }
        case .select, .status: return has(def.option(raw.str)?.name)
        case .url, .email, .phone: return has(raw.str)
        default: return false
        }
    }
}

public func sortRows<R: QueryRow>(_ rows: [R], _ sorts: [Sort], _ schema: Schema, _ names: Names) -> [R] {
    let active = sorts.compactMap { s in schema[s.propertyId].map { ($0, s.descending) } }
    if active.isEmpty { return rows }
    // Values are read once per row: a formula in the comparison itself would run many times.
    let keyed = rows.enumerated().map { i, row in (i, row, active.map { cellValue(row, $0.0.id, schema) }) }
    return keyed.sorted { x, y in
        for (i, (def, descending)) in active.enumerated() {
            let o = compareValues(def, x.2[i], y.2[i], names, descending: descending)
            if o != 0 { return o < 0 }
        }
        return x.0 < y.0
    }.map(\.1)
}

/// The rows a view shows, in its order: filter, chips, search, then sort.
public func runQuery<R: QueryRow>(_ rows: [R], _ schema: Schema, _ ctx: QueryContext, filter: FilterGroup? = nil, quick: FilterGroup? = nil, search: String = "", sorts: [Sort] = []) -> [R] {
    let matcher = Matcher(schema: schema, ctx: ctx)
    let kept = rows.filter { r in (filter.map { matcher.matches(r, $0) } ?? true) && (quick.map { matcher.matches(r, $0) } ?? true) && matchesSearch(r, search, schema) }
    return sortRows(kept, sorts, schema, Names(people: ctx.people, related: ctx.related))
}

public let GROUPABLE: Set<PropertyType> = [.select, .status, .number, .checkbox, .text, .url, .email, .phone, .date]

private struct Bucket {
    let key: String, label: String, value: JSON, number: Double?, text: String
}

private func bucketOf(_ type: PropertyType, _ v: JSON?, _ zone: TimeZone) -> Bucket? {
    if type == .checkbox { let on = v.bool == true; return Bucket(key: "v:\(on)", label: on ? "Checked" : "Unchecked", value: .bool(on), number: on ? 1 : 0, text: "") }
    guard let v else { return nil }
    switch type {
    case .number: return v.num.map { Bucket(key: "v:" + numberText($0), label: numberText($0), value: v, number: $0, text: "") }
    case .date:
        guard let date = DateValue(v) else { return nil }
        let day = instant(date.start).map { Day($0, zone) } ?? Day(date.start) ?? Day(number: 0)
        let value = DateValue(day.description)
        return Bucket(key: "v:\(day)", label: formatDate(value, zone), value: value.json, number: nil, text: day.description)
    default:
        let text = plainText(v)
        return text.isEmpty ? nil : Bucket(key: "v:" + text, label: text, value: v, number: nil, text: text)
    }
}

/// Splits rows by a property. Rows with no value keep a group of their own, so a board never loses cards.
public func groupRows<R: QueryRow>(_ rows: [R], _ group: Grouping, _ schema: Schema, _ zone: TimeZone) -> [RowGroup<R>] {
    let def = schema[group.propertyId]
    var none = RowGroup<R>(key: "__empty", label: "No \(def?.name ?? "value")", rows: [])
    if let def, !def.type.hasOptions, GROUPABLE.contains(def.type) {
        var order: [Bucket] = []
        var found: [String: [R]] = [:]
        func add(_ b: Bucket, _ row: R?) {
            if found[b.key] == nil { order.append(b); found[b.key] = [] }
            if let row { found[b.key]!.append(row) }
        }
        if def.type == .checkbox { for on in [false, true] { add(bucketOf(.checkbox, .bool(on), zone)!, nil) } }
        for r in rows { if let b = bucketOf(def.type, cellValue(r, def.id, schema), zone) { add(b, r) } else { none.rows.append(r) } }
        let sorted = order.enumerated().sorted { a, b in
            var o = a.element.number != nil && b.element.number != nil ? Order.of(a.element.number!, b.element.number!) : compareText(a.element.text, b.element.text)
            if group.sort == "descending" { o = -o }
            return o != 0 ? o < 0 : a.offset < b.offset
        }.map(\.element)
        let groups = (none.rows.isEmpty ? [] : [none]) + sorted.map { RowGroup(key: $0.key, label: $0.label, value: $0.value, rows: found[$0.key]!) }
        return group.hideEmpty ? groups.filter { !$0.rows.isEmpty } : groups
    }
    let options = group.sort == "descending" ? (def?.options ?? []).reversed() : def?.options ?? []
    var buckets = Dictionary(options.map { ($0.id, [R]()) }, uniquingKeysWith: { a, _ in a })
    for r in rows { if let id = cellValue(r, group.propertyId, schema).str, buckets[id] != nil { buckets[id]!.append(r) } else { none.rows.append(r) } }
    let groups = [none] + options.map { RowGroup(key: $0.id, label: $0.name, option: $0, value: .string($0.id), rows: buckets[$0.id]!) }
    return groups.filter { !$0.rows.isEmpty || (!group.hideEmpty && $0.key != "__empty") }
}

/// The values that make a new row show up under a filter.
public func defaultsFromFilter(_ filter: FilterGroup?, _ schema: Schema, _ ctx: QueryContext, under: [String: JSON] = [:], over: [String: JSON] = [:]) -> [String: JSON] {
    guard let filter else { return [:] }
    let maker = NewRowDefaults(schema: schema, ctx: ctx)
    let check = maker.fillable(.group(filter))
    let matcher = Matcher(schema: schema, ctx: ctx)
    let hit = maker.candidates(.group(filter)).first { props in
        check == nil || matcher.matches(DraftRow(props: under.merging(props) { $1 }.merging(over) { $1 }, createdAt: instantText(ctx.now)), check!)
    }
    return hit ?? maker.certain(.group(filter))
}

private struct DraftRow: QueryRow {
    let props: [String: JSON]
    let createdAt: String
    let id = "00000000-0000-4000-8000-000000000000"
    let createdBy: String? = nil, editedAt: String? = nil, editedBy: String? = nil
    let rollups: [String: JSON] = [:]
}

private struct NewRowDefaults {
    let schema: Schema
    let ctx: QueryContext

    private func of(_ rule: FilterRule) -> JSON? {
        guard let def = schema[rule.propertyId], let value = rule.value, !def.type.computed, !isStaleOptionRule(rule, def) else { return nil }
        let kind = value["type"].str
        switch rule.op {
        case "enum_is":
            guard let picked = kind == "option" ? value["optionId"].str : kind == "exact" ? exactText(value["value"]) : nil else { return nil }
            return def.type == .multiSelect ? .strings([picked]) : .string(picked)
        case "status_is": return kind == "option" ? value["optionId"] : nil
        case "checkbox_is": return kind == "exact" ? .bool(value["value"].bool ?? !(value["value"].str ?? "").isEmpty) : nil
        case "date_is", "date_is_on_or_after":
            guard kind == "relative" else { return nil }
            return value["value"].str.flatMap(RelativeDay.init(rawValue:)).map { DateValue($0.resolve(ctx.today).description).json }
        default: return nil
        }
    }

    /// The values every match needs; the first value of a property wins.
    func certain(_ node: Filter) -> [String: JSON] {
        switch node {
        case .unreadable: return [:]
        case .rule(let r): return of(r).map { [r.propertyId: $0] } ?? [:]
        case .group(let g): return g.any && g.filters.count != 1 ? [:] : g.filters.reduce([:]) { out, c in certain(c).merging(out) { $1 } }
        }
    }

    func candidates(_ node: Filter) -> [[String: JSON]] {
        guard case .group(let g) = node else { return [certain(node)] }
        if g.any {
            let out = g.filters.flatMap(candidates).filter { !$0.isEmpty }.prefix(64)
            return out.isEmpty ? [[:]] : Array(out)
        }
        return g.filters.reduce([[:]]) { out, c in
            let next = candidates(c)
            return Array(out.flatMap { a in next.map { b in b.merging(a) { $1 } } }.prefix(64))
        }
    }

    func fillable(_ node: Filter) -> Filter? {
        switch node {
        case .unreadable: return node
        case .rule(let r): return of(r) == nil ? nil : node
        case .group(let g):
            let kept = g.filters.compactMap(fillable)
            return kept.isEmpty && !g.filters.isEmpty ? nil : .group(FilterGroup(any: g.any, kept))
        }
    }
}
