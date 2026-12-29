import SwiftUI
import UIKit
import QotionCore

typealias EditView = (@escaping (ViewConfig) -> ViewConfig) -> Void
private let LAYOUTS: [ViewType] = [.table, .board, .list, .calendar]

/// Every sheet of a database. Changes show in it as they are made.
struct DatabaseSheet: View {
    let store: WorkspaceStore
    @ObservedObject var db: Database
    @ObservedObject var ui: DbUi
    let sheet: DbSheet, canEdit: Bool
    let onOpen: (String) -> Void

    var body: some View {
        if let view = db.state.view(ui.viewId) { inside(db.state, view) } else { Empty("This view was deleted.") }
    }

    private func close() { ui.sheet = nil }

    @ViewBuilder private func inside(_ state: DatabaseState, _ view: DbView) -> some View {
        let config = view.config
        let edit: EditView = { db.editView(config.id, $0) }
        switch sheet {
        case .views: ViewsSheet(store: store, db: db, ui: ui, state: state, view: view, canEdit: canEdit)
        case .filters: FilterSheet(store: store, db: db, state: state, config: config, ctx: queryContext(store, state), canEdit: canEdit, close: close) { f in edit { $0.with(filter: f) } }
        case .sorts: SortSheet(state: state, config: config, canEdit: canEdit) { s in edit { $0.with(sorts: s) } }
        case .settings: SettingsSheet(state: state, view: view, ui: ui, canEdit: canEdit, edit: edit)
        case .properties: PropertiesSheet(state: state, config: config, ui: ui, canEdit: canEdit, edit: edit)
        case .newProperty:
            NewPropertySheet(store: store, state: state) { name, type, config in
                store.run {
                    let made = try await db.addProperty(name, type, config)
                    ui.sheet = type.hasOptions ? .property(made.id) : nil
                }
            }
        case .property(let id): if let def = state.schema[id] { PropertySheet(store: store, db: db, state: state, def: def, view: config, ui: ui, canEdit: canEdit, edit: edit) } else { Empty("This property was deleted.") }
        case .cell(let rowId, let id): if let def = state.schema[id], state.row(rowId) != nil { ValueEditor(store: store, db: db, def: def, rowId: rowId, close: close) } else { Empty("This page was deleted.") }
        case .total(let id): if let def = state.schema[id] { TotalSheet(def: def, config: config) { kind in close(); edit { $0.with(calculation: kind, of: id) } } }
        case .quick(let q): if let def = state.schema[q.propertyId] { QuickSheet(store: store, def: def, chosen: ui.quick[q.id] ?? []) { ui.quick[q.id] = $0 } }
        case .rowMenu(let id):
            let by = config.group.flatMap { state.schema[$0.propertyId] }.flatMap { $0.type == .status || $0.type == .select ? $0 : nil }
            PageMenu(store: store, id: id, isRow: true, close: close, onOpen: onOpen) {
                MenuRow("Open", .fullPage) { close(); onOpen(id) }
                if canEdit {
                    if let by { MenuRow("Move to group", .board, detail: by.name) { ui.sheet = .cell(id, by.id) } }
                    MenuRow("Duplicate", .copy) { close(); store.run { _ = try await store.duplicatePage(id); await db.load() } }
                }
            }
        }
    }
}

private struct TotalSheet: View {
    let def: PropertyDef, config: ViewConfig
    let onPick: (String?) -> Void
    var body: some View {
        let now = config.calculation(def.id)
        Sheet(def.name) {
            MenuRow("None", checked: now == nil || now == "none") { onPick(nil) }
            ForEach(Calculate.choices(for: def).filter { $0 != "none" }, id: \.self) { kind in MenuRow(Calculate.label(kind), checked: now == kind) { onPick(kind) } }
        }
    }
}

/// The values that one of the filters on the bar lets through.
private struct QuickSheet: View {
    let store: WorkspaceStore, def: PropertyDef, chosen: [String]
    let onChange: ([String]) -> Void
    private func flip(_ id: String) { onChange(chosen.contains(id) ? chosen.filter { $0 != id } : chosen + [id]) }
    var body: some View {
        Sheet(def.name, action: { if !chosen.isEmpty { Chip("Clear") { onChange([]) } } }) {
            switch def.type {
            case .checkbox:
                MenuRow("Checked", checked: chosen == ["true"]) { onChange(chosen == ["true"] ? [] : ["true"]) }
                MenuRow("Unchecked", checked: chosen == ["false"]) { onChange(chosen == ["false"] ? [] : ["false"]) }
            case .person, .createdBy, .lastEditedBy: ForEach(store.state.members) { m in MenuRow(m.name, checked: chosen.contains(m.userId), action: { flip(m.userId) }, lead: { Avatar(m.name, seed: m.userId) }) }
            default: ForEach(def.options) { o in MenuRow("", checked: chosen.contains(o.id), action: { flip(o.id) }, lead: { Pill(o, dot: def.type == .status) }) }
            }
        }
    }
}

// MARK: Views

private struct ViewsSheet: View {
    let store: WorkspaceStore, db: Database, ui: DbUi, state: DatabaseState, view: DbView, canEdit: Bool
    private enum Part { case menu(DbView), rename(DbView), add }
    @State private var part: Part?
    private func close() { ui.sheet = nil }

    var body: some View {
        switch part {
        case .rename(let v): Prompt("Rename view", v.config.name, "Save") { name in close(); db.editView(v.id) { $0.with(["name": .string(name)]) } }
        case .menu(let v):
            Sheet(v.shownName) {
                MenuRow("Rename", .compose) { part = .rename(v) }
                MenuRow("Duplicate", .copy) { close(); store.run { ui.viewId = try await db.duplicateView(v.id).id } }
                if state.views.count > 1 { MenuRow("Delete", .trash, danger: true) { close(); store.run { try await db.deleteView(v.id) } } }
            }
        case .add: Sheet("New view") { ForEach(LAYOUTS, id: \.self) { type in MenuRow(type.label, icon(of: type)) { close(); store.run { try await add(type) } } } }
        case nil:
            Sheet("Views") {
                ForEach(state.views) { v in
                    MenuRow(v.shownName, icon(of: v.config.type), checked: v.id == view.id) { ui.viewId = v.id; close() } trail: { if canEdit { IconButton(.more, "View menu", size: 18) { part = .menu(v) } } }
                }
                if canEdit { MenuRow("Add a view", .plus) { part = .add } }
            }
        }
    }

    private func add(_ type: ViewType) async throws {
        let shown = [state.titleDef].compactMap { $0?.id } + state.defs.filter { $0.type != .title }.prefix(type == .table ? 50 : 3).map(\.id)
        var config: JSON = ["visible": .strings(shown)]
        if type == .board {
            var by = boardProperty(state)?.id
            if by == nil { by = try await db.addProperty("Status", .status).id }
            config = config.with(["group": ["propertyId": .string(by!), "hideEmpty": false, "sort": "manual"]])
        } else if type == .calendar {
            var by = calendarProperty(state)?.id
            if by == nil { by = try await db.addProperty("Date", .date).id }
            config = config.with(["calendarBy": .string(by!)])
        }
        ui.viewId = try await db.addView(type.label, type, config).id
    }
}

private func boardProperty(_ s: DatabaseState) -> PropertyDef? { s.defs.first { $0.type == .status } ?? s.defs.first { $0.type == .select } }
private func calendarProperty(_ s: DatabaseState) -> PropertyDef? { s.defs.first { $0.type == .date } ?? s.defs.first { $0.type.isTime } }

private struct SettingsSheet: View {
    let state: DatabaseState, view: DbView
    @ObservedObject var ui: DbUi
    let canEdit: Bool, edit: EditView
    private enum Part { case layout, group, calendar, preview }
    @State private var part: Part?
    private func close() { ui.sheet = nil }

    var body: some View {
        let config = view.config
        switch part {
        case .layout: Sheet("Layout") { ForEach(LAYOUTS, id: \.self) { type in MenuRow(type.label, icon(of: type), checked: type == config.type) { close(); lay(type) } } }
        case .group:
            Sheet("Group by") {
                if config.type != .board { MenuRow("None", checked: config.group == nil) { close(); edit { $0.with(group: nil) } } }
                ForEach(state.defs.filter { GROUPABLE.contains($0.type) }) { def in MenuRow(def.name, icon(of: def.type), checked: config.group?.propertyId == def.id) { close(); edit { $0.with(group: def.id) } } }
                if let g = config.group { SwitchRow("Hide empty groups", g.hideEmpty) { on in edit { v in v.with(["group": (v.doc["group"] ?? [:]).with(["hideEmpty": .bool(on)])]) } } }
            }
        case .calendar: Sheet("Show calendar by") { ForEach(state.defs.filter { $0.type == .date || $0.type.isTime }) { def in MenuRow(def.name, icon(of: def.type), checked: config.calendarBy == def.id) { close(); edit { $0.with(["calendarBy": .string(def.id)]) } } } }
        case .preview:
            Sheet("Card preview") {
                ForEach([("none", "None"), ("page_cover", "Page cover"), ("page_content", "Page content")], id: \.0) { kind, name in MenuRow(name, checked: config.cardPreview == kind) { close(); edit { $0.with(["cardPreview": ["type": .string(kind)]]) } } }
                ForEach(state.defs.filter { $0.type == .files }) { def in MenuRow(def.name, .paperclip, checked: config.cardPreviewProperty == def.id) { close(); edit { $0.with(["cardPreview": ["type": "property", "propertyId": .string(def.id)]]) } } }
            }
        case nil:
            Sheet("View settings") {
                if canEdit { MenuRow("Layout", icon(of: config.type), detail: config.type.label) { part = .layout } }
                MenuRow("Properties", .lines, detail: "\(config.visible.filter { state.schema[$0] != nil }.count) shown") { ui.sheet = .properties }
                MenuRow("Filter", .filter, detail: config.filter.map { "\($0.filters.count)" }) { ui.sheet = .filters }
                MenuRow("Sort", .sort, detail: config.sorts.isEmpty ? nil : "\(config.sorts.count)") { ui.sheet = .sorts }
                if canEdit {
                    if config.type == .calendar { MenuRow("Show calendar by", .calendar, detail: config.calendarBy.flatMap { state.schema[$0]?.name }) { part = .calendar } } else { MenuRow("Group", .board, detail: config.group.flatMap { state.schema[$0.propertyId]?.name } ?? "None") { part = .group } }
                    if config.type == .board { MenuRow("Card preview", .page) { part = .preview } }
                }
            }
        }
    }

    private func lay(_ type: ViewType) {
        edit { v in
            var next = v.with(["type": .string(type.rawValue)])
            if type == .board, next.group == nil, let by = boardProperty(state) ?? state.defs.first(where: { GROUPABLE.contains($0.type) }) { next = next.with(group: by.id) }
            if type == .calendar, next.calendarBy == nil, let by = calendarProperty(state) { next = next.with(["calendarBy": .string(by.id)]) }
            return next
        }
    }
}

private struct PropertiesSheet: View {
    let state: DatabaseState, config: ViewConfig, ui: DbUi, canEdit: Bool, edit: EditView

    var body: some View {
        let shown = config.visible.compactMap { state.schema[$0] }, hidden = state.defs.filter { d in !shown.contains { $0.id == d.id } }
        Sheet("Properties") {
            if !shown.isEmpty { Heading("Shown in this view") }
            ForEach(shown) { def in
                let i = shown.firstIndex { $0.id == def.id } ?? 0
                MenuRow(def.name, icon(of: def.type)) { if canEdit { ui.sheet = .property(def.id) } } trail: {
                    if canEdit {
                        HStack(spacing: 0) {
                            IconButton(.arrowUp, "Move \(def.name) up", size: 16, area: 36, enabled: i > 0) { swap(def.id, shown[i - 1].id) }
                            IconButton(.arrowDown, "Move \(def.name) down", size: 16, area: 36, enabled: i < shown.count - 1) { swap(def.id, shown[i + 1].id) }
                            if def.type != .title { IconButton(.close, "Hide \(def.name)", size: 16, area: 36) { edit { v in v.with(visible: v.visible.filter { $0 != def.id }) } } } else { Color.clear.frame(width: 36, height: 36) }
                        }
                    }
                }
            }
            if !hidden.isEmpty { Heading("Hidden in this view") }
            ForEach(hidden) { def in
                MenuRow(def.name, icon(of: def.type)) { if canEdit { ui.sheet = .property(def.id) } } trail: { if canEdit { IconButton(.plus, "Show \(def.name)", size: 16, area: 36) { edit { $0.with(visible: $0.visible + [def.id]) } } } }
            }
            if canEdit { MenuRow("New property", .plus) { ui.sheet = .newProperty } }
        }
    }
    private func swap(_ a: String, _ b: String) { edit { v in v.with(visible: v.visible.map { $0 == a ? b : $0 == b ? a : $0 }) } }
}

// MARK: Sorts and filters

private struct SortSheet: View {
    let state: DatabaseState, config: ViewConfig, canEdit: Bool
    let onChange: ([Sort]) -> Void
    @State private var adding = false

    var body: some View {
        let sorts = config.sorts
        if adding { PropertyPicker(title: "Sort by", defs: state.defs.filter { d in d.type != .files && !sorts.contains { $0.propertyId == d.id } }) { onChange(sorts + [Sort($0.id, false)]); adding = false } } else {
            Sheet("Sort") {
                if sorts.isEmpty { note("Pages are in their own order.") }
                ForEach(sorts, id: \.propertyId) { s in
                    let def = state.schema[s.propertyId]
                    MenuRow(def?.name ?? "Deleted property", def.map { icon(of: $0.type) }, detail: s.descending ? "Descending" : "Ascending", enabled: canEdit) { onChange(sorts.map { $0 == s ? Sort(s.propertyId, !s.descending) : $0 }) } trail: {
                        if canEdit { IconButton(.close, "Remove sort", size: 15) { onChange(sorts.filter { $0 != s }) } }
                    }
                }
                if canEdit { MenuRow("Add a sort", .plus) { adding = true } }
            }
        }
    }
}
private func note(_ text: String) -> some View { T(text, 15, .text2).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 8) }

private struct PropertyPicker: View {
    let title: String, defs: [PropertyDef]
    let onPick: (PropertyDef) -> Void
    var body: some View { Sheet(title) { if defs.isEmpty { Empty("There are no properties for this.") }; ForEach(defs) { def in MenuRow(def.name, icon(of: def.type)) { onPick(def) } } } }
}

/// A rule in words: "Status is Done".
func describe(_ filter: Filter, _ state: DatabaseState, _ ctx: QueryContext) -> String {
    switch filter {
    case .group(let g): return "(" + g.filters.map { describe($0, state, ctx) }.joined(separator: g.any ? " or " : " and ") + ")"
    case .unreadable: return "A rule from a newer Qotion"
    case .rule(let r):
        guard let def = state.schema[r.propertyId] else { return "Deleted property" }
        return "\(def.name) \(Operators.label(def, r.op)) \(valueWords(r, def, state, ctx))".trimmed
    }
}

private func valueWords(_ rule: FilterRule, _ def: PropertyDef, _ state: DatabaseState, _ ctx: QueryContext) -> String {
    guard let kind = Operators.valueKind(rule.op) else { return "" }
    guard let v = rule.value else { return "…" }
    switch v["type"].str {
    case "me": return "Me"
    case "user": return v["userId"].str.flatMap { ctx.people[$0] } ?? "someone"
    case "row": return v["rowId"].str.flatMap { state.related[$0]?.title }.map { $0.isEmpty ? "New page" : $0 } ?? "a page"
    case "option": return def.option(v["optionId"].str)?.name ?? "a deleted option"
    case "status_group": return def.statusGroups.first { $0.id == v["groupId"].str }?.name ?? ""
    case "relative": return v["value"].str.flatMap(RelativeDay.init)?.label.lowercased() ?? ""
    case "range": return v["value"].str.flatMap(RelativeRange.init)?.label.lowercased() ?? ""
    default:
        let x = v["value"]
        if let n = x.num { return numberText(n) }
        if let b = x.bool { return b ? "checked" : "unchecked" }
        if let day = x?["start"].str ?? (kind == "date" ? x.str : nil) { return formatDate(DateValue(day), ctx.zone) }
        return x.str.flatMap { $0.isEmpty ? nil : $0 } ?? "…"
    }
}

/// The group with the node at `path` replaced, or taken out.
private func change(_ group: FilterGroup, _ path: [Int], _ node: Filter?) -> FilterGroup {
    guard let i = path.first, group.filters.indices.contains(i) else { return group }
    var g = group
    if path.count == 1 { if let node { g.filters[i] = node } else { g.filters.remove(at: i) } } else if case .group(let inner) = g.filters[i] { g.filters[i] = .group(change(inner, Array(path.dropFirst()), node)) }
    return g
}
private func node(_ group: FilterGroup, _ path: [Int]) -> Filter? {
    guard let i = path.first, group.filters.indices.contains(i) else { return nil }
    if path.count == 1 { return group.filters[i] }
    if case .group(let g) = group.filters[i] { return node(g, Array(path.dropFirst())) }
    return nil
}

private struct FilterSheet: View {
    let store: WorkspaceStore, db: Database, state: DatabaseState, config: ViewConfig, ctx: QueryContext, canEdit: Bool
    let close: () -> Void, onChange: (FilterGroup?) -> Void
    @State private var adding = false
    @State private var editing: [Int]?

    private var root: FilterGroup { config.filter ?? FilterGroup(any: false, []) }
    private var rule: (path: [Int], rule: FilterRule, def: PropertyDef)? {
        guard let editing, case .rule(let r)? = node(root, editing), let def = state.schema[r.propertyId] else { return nil }
        return (editing, r, def)
    }

    var body: some View {
        if adding {
            PropertyPicker(title: "Filter by", defs: state.defs.filter { !Operators.forProperty($0, state.schema).isEmpty }) { def in
                editing = [root.filters.count]
                onChange(FilterGroup(any: root.any, root.filters + [.rule(Operators.freshRule(def, state.schema))]))
                adding = false
            }
        } else if let (path, rule, def) = rule {
            RuleSheet(store: store, db: db, rule: rule, def: def, state: state, ctx: ctx, onBack: { editing = nil }, onDelete: { editing = nil; onChange(change(root, path, nil)) }) { onChange(change(root, path, .rule($0))) }
        } else {
            Sheet("Filter") {
                if root.filters.isEmpty { note("No filters. Every page is shown.") }
                Rules(group: root, path: [], state: state, ctx: ctx, canEdit: canEdit, onEdit: { editing = $0 }) { onChange($0) }
                if canEdit {
                    MenuRow("Add a filter", .plus) { adding = true }
                    if !root.filters.isEmpty { MenuRow("Delete all filters", .trash, danger: true) { onChange(nil); close() } }
                }
            }
        }
    }
}

private struct Rules: View {
    let group: FilterGroup, path: [Int], state: DatabaseState, ctx: QueryContext, canEdit: Bool
    let onEdit: ([Int]) -> Void, onChange: (FilterGroup) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if group.filters.count > 1 {
                HStack(spacing: 8) {
                    Chip("Match all", !group.any) { if canEdit { onChange(FilterGroup(any: false, group.filters)) } }
                    Chip("Match any", group.any) { if canEdit { onChange(FilterGroup(any: true, group.filters)) } }
                }.padding(.leading, 20).padding(.vertical, 4)
            }
            ForEach(Array(group.filters.enumerated()), id: \.offset) { i, node in
                switch node {
                case .group(let inner): AnyView(Rules(group: inner, path: path + [i], state: state, ctx: ctx, canEdit: canEdit, onEdit: onEdit) { onChange(change(group, [i], .group($0))) }).padding(.leading, 16)
                case .rule(let r): MenuRow(describe(node, state, ctx), state.schema[r.propertyId].map { icon(of: $0.type) } ?? .warning, enabled: canEdit) { if state.schema[r.propertyId] != nil { onEdit(path + [i]) } else { onChange(change(group, [i], nil)) } }
                case .unreadable: MenuRow(describe(node, state, ctx), .warning, enabled: false) {}
                }
            }
        }
    }
}

private struct RuleSheet: View {
    let store: WorkspaceStore, db: Database, rule: FilterRule, def: PropertyDef, state: DatabaseState, ctx: QueryContext
    let onBack: () -> Void, onDelete: () -> Void, onChange: (FilterRule) -> Void
    @State private var text: String?

    private func set(_ value: JSON) { onChange(FilterRule(rule.propertyId, rule.op, value)) }
    private func exact(_ v: JSON) { set(["type": "exact", "value": v]) }

    var body: some View {
        let v = rule.value, kind = Operators.valueKind(rule.op)
        Sheet(def.name, action: { HStack(spacing: 0) { IconButton(.trash, "Delete this filter", color: .danger, action: onDelete); Chip("Done", true, action: onBack) } }) {
            Flow(spacing: 8) { ForEach(Operators.forProperty(def, state.schema), id: \.self) { op in Chip(Operators.label(def, op), op == rule.op) { text = nil; onChange(Operators.retarget(rule, op)) } } }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 6)
            switch kind {
            case "text", "number":
                let shown = text ?? v?["value"].str ?? v?["value"].num.map(numberText) ?? ""
                Field(Binding(get: { shown }, set: { next in
                    guard next != shown else { return }
                    text = next
                    if kind == "text" { exact(.string(next)) } else if let n = Double(next.trimmed.replacingOccurrences(of: ",", with: ".")), n.isFinite { exact(.number(n)) }
                }), "Value", keyboard: kind == "number" ? .numbersAndPunctuation : .default, plain: true, onDone: onBack).padding(.horizontal, 20).padding(.vertical, 8)
            case "option": ForEach(def.options) { o in MenuRow("", checked: v?["optionId"].str == o.id, action: { set(["type": "option", "optionId": .string(o.id)]) }, lead: { Pill(o, dot: def.type == .status) }) }
            case "status_group": ForEach(def.statusGroups) { g in MenuRow(g.name, checked: v?["groupId"].str == g.id) { set(["type": "status_group", "groupId": .string(g.id)]) } }
            case "checkbox": ForEach([true, false], id: \.self) { on in MenuRow(on ? "Checked" : "Unchecked", checked: v?["value"].bool == on) { exact(.bool(on)) } }
            case "date":
                ForEach(RelativeDay.allCases, id: \.self) { d in MenuRow(d.label, checked: v?["type"].str == "relative" && v?["value"].str == d.rawValue) { set(["type": "relative", "value": .string(d.rawValue)]) } }
                let day = (v?["value"]?["start"].str ?? (v?["type"].str == "exact" ? v?["value"].str : nil)).flatMap { Day(String($0.prefix(10))) }
                DatePicker(selection: Binding(get: { dateOf(day ?? ctx.today, ctx.zone) }, set: { exact(DateValue(Day($0, ctx.zone).description).json) }), displayedComponents: .date) { HStack(spacing: 14) { Glyph(.calendar); T(day == nil ? "Pick a day" : "This day") } }.environment(\.timeZone, ctx.zone).padding(.horizontal, 20).padding(.vertical, 6)
            case "range": ForEach(RelativeRange.allCases, id: \.self) { d in MenuRow(d.label, checked: v?["value"].str == d.rawValue) { set(["type": "range", "value": .string(d.rawValue)]) } }
            case "person":
                MenuRow("Me", .person, checked: v?["type"].str == "me") { set(["type": "me"]) }
                ForEach(store.state.members) { m in MenuRow(m.name, checked: v?["userId"].str == m.userId, action: { set(["type": "user", "userId": .string(m.userId)]) }, lead: { Avatar(m.name, seed: m.userId) }) }
            case "row": if let target = def.targetCollectionId { Candidates(store: store, db: db, target: target, chosen: [v?["rowId"].str].compactMap { $0 }) { set(["type": "row", "rowId": .string($0.id)]) } }
            default: EmptyView()
            }
        }
    }
}

// MARK: Properties

struct NewPropertySheet: View {
    let store: WorkspaceStore, state: DatabaseState
    let onMake: (String, PropertyType, JSON?) -> Void
    @State private var type: PropertyType?
    @State private var name = ""

    private func title(_ type: PropertyType) -> String {
        if !name.trimmed.isEmpty { return String(name.trimmed.prefix(100)) }
        return (1...).lazy.map { type.label + ($0 == 1 ? "" : " \($0)") }.first { t in !state.defs.contains { $0.name == t } }!
    }
    var body: some View {
        switch type {
        case .relation: DatabasePicker(store: store, title: "Link to a database") { onMake(title(.relation), .relation, ["targetCollectionId": .string($0.id)]) }
        case .formula: FormulaSheet(state: state, own: nil, start: "") { onMake(title(.formula), .formula, ["formulaVersion": 1, "expression": .string($0)]) }
        case .rollup: RollupSheet(store: store, state: state, start: nil) { onMake(title(.rollup), .rollup, $0) }
        default:
            Sheet("New property") {
                Field($name, "Property name").padding(.horizontal, 20).padding(.vertical, 6)
                ForEach(PropertyType.allCases.filter { $0 != .title && $0 != .unknown }, id: \.self) { t in
                    MenuRow(t.label, icon(of: t)) {
                        switch t {
                        case .relation, .formula, .rollup: type = t
                        case .select, .multiSelect: onMake(title(t), t, ["options": .array([])])
                        default: onMake(title(t), t, nil)
                        }
                    }
                }
            }
        }
    }
}

struct DatabasePicker: View {
    let store: WorkspaceStore, title: String
    let onPick: (CollectionRef) -> Void
    @State private var text = ""
    @State private var list: [CollectionRef]?
    var body: some View {
        Sheet(title) {
            Field($text, "Search databases", icon: .search).padding(.horizontal, 20).padding(.vertical, 6)
            if let list { ForEach(list.filter { $0.title.matches(text.trimmed) }) { c in MenuRow(c.title.isEmpty ? "New database" : c.title, .database) { onPick(c) } } } else { Busy() }
        }.task { list = await store.attempt { try await store.collections() } ?? [] }
    }
}

private struct PropertySheet: View {
    let store: WorkspaceStore, db: Database, state: DatabaseState, def: PropertyDef, view: ViewConfig, ui: DbUi, canEdit: Bool, edit: EditView
    private enum Part { case name, delete, formula, rollup, newOption, type, option(String), optionName(String) }
    @State private var part: Part?

    private func close() { ui.sheet = nil }
    private func save(name: String? = nil, type: PropertyType? = nil, config: JSON? = nil) { store.run { try await db.saveProperty(def.id, name: name ?? def.name, type: type ?? def.type, config: config ?? def.config) } }
    private func saveOptions(_ options: [SelectOption]) { store.run { try await db.saveOptions(def, options) } }
    private var linked: Bool { [.relation, .formula, .rollup].contains(def.type) }

    var body: some View {
        switch part {
        case .name: Prompt("Rename property", def.name, "Save") { part = nil; save(name: $0) }
        case .delete: Confirm(title: "Delete \(def.name)?", text: "Its values are deleted from every page of this database.", label: "Delete", onNo: { part = nil }) { close(); store.run { try await db.deleteProperty(def.id) } }
        case .formula: FormulaSheet(state: state, own: def.id, start: def.expression) { part = nil; save(config: def.config.with(["expression": .string($0)])) }
        case .rollup: RollupSheet(store: store, state: state, start: def.config) { part = nil; save(config: $0) }
        case .newOption: Prompt("New option", "", "Add") { name in part = nil; store.run { _ = try await db.addOption(def.id, name) } }
        case .type:
            Sheet("Property type") {
                ForEach(PropertyType.allCases.filter { ![.title, .unknown, .relation, .formula, .rollup].contains($0) }, id: \.self) { t in
                    MenuRow(t.label, icon(of: t), checked: t == def.type) { part = nil; if t != def.type { save(type: t, config: t == .select || t == .multiSelect ? ["options": .array(def.options.map(\.json))] : [:]) } }
                }
            }
        case .optionName(let id): if let o = def.option(id) { Prompt("Rename option", o.name, "Save") { name in part = .option(id); change(id) { $0.name = String(name.prefix(100)) } } }
        case .option(let id): if let o = def.option(id) { option(o) } else { main }
        case nil: main
        }
    }

    private func change(_ id: String, _ work: (inout SelectOption) -> Void) { saveOptions(def.options.map { o in var o = o; if o.id == id { work(&o) }; return o }) }

    private func option(_ o: SelectOption) -> some View {
        Sheet(o.name, action: { Chip("Back") { part = nil } }) {
            MenuRow("Rename", .compose) { part = .optionName(o.id) }
            MenuRow("Delete", .trash, danger: true) { part = nil; saveOptions(def.options.filter { $0.id != o.id }) }
            Heading("Color")
            ForEach(OPTION_COLORS.sorted(), id: \.self) { c in MenuRow(c.capitalized, checked: c == o.color, action: { change(o.id) { $0.color = c } }, lead: { RoundedRectangle(cornerRadius: 4).fill(Tint.of(c).pill).frame(width: 20, height: 20) }) }
        }
    }

    private var main: some View {
        Sheet(def.name) {
            if canEdit { settings }
            Rule().padding(.vertical, 6)
            if canEdit { actions }
        }
    }

    @ViewBuilder private var settings: some View {
        MenuRow("Rename", .compose) { part = .name }
        if def.type != .title && def.type != .unknown { MenuRow("Type", icon(of: def.type), detail: def.type.label, enabled: !linked) { part = .type } }
        if def.type == .formula { MenuRow("Edit formula", .sigma) { part = .formula } }
        if def.type == .rollup { MenuRow("Edit rollup", .search) { part = .rollup } }
        if def.type == .relation { SwitchRow("Limit to one page", def.oneRelation) { save(config: def.config.with(["limit": $0 ? "one" : "no_limit"])) } }
        if def.type == .number {
            Heading("Format")
            ForEach([("number", "Number"), ("number_with_commas", "Number with commas"), ("percent", "Percent")], id: \.0) { id, name in MenuRow(name, checked: def.numberFormat == id) { save(config: def.config.with(["format": .string(id)])) } }
        }
        if def.type.hasOptions {
            ForEach(def.optionGroups(keepEmpty: true), id: \.self) { group in
                Heading(group.name ?? "Options")
                ForEach(group.options) { o in MenuRow("", action: { part = .option(o.id) }, lead: { Pill(o, dot: def.type == .status) }, trail: { Glyph(.chevronRight, size: 14, color: .text3).padding(.trailing, 20) }) }
            }
            MenuRow("Add an option", .plus) { part = .newOption }
        }
    }

    @ViewBuilder private var actions: some View {
        if def.type != .files {
            MenuRow("Sort ascending", .arrowUp) { sort(false) }
            MenuRow("Sort descending", .arrowDown) { sort(true) }
        }
        if !Operators.forProperty(def, state.schema).isEmpty {
            MenuRow("Filter", .filter) {
                edit { v in let f = v.filter ?? FilterGroup(any: false, []); return v.with(filter: FilterGroup(any: f.any, f.filters + [.rule(Operators.freshRule(def, state.schema))])) }
                ui.sheet = .filters
            }
        }
        if def.type != .title {
            if view.visible.contains(def.id) { MenuRow("Hide in this view", .close) { close(); edit { v in v.with(visible: v.visible.filter { $0 != def.id }) } } }
            MenuRow("Delete property", .trash, danger: true) { part = .delete }
        }
    }
    private func sort(_ down: Bool) { close(); edit { v in v.with(sorts: [Sort(def.id, down)] + v.sorts.filter { $0.propertyId != def.id }) } }
}

private struct FormulaSheet: View {
    let state: DatabaseState, own: String?
    let onDone: (String) -> Void
    @State private var text: String
    init(state: DatabaseState, own: String?, start: String, onDone: @escaping (String) -> Void) { self.state = state; self.own = own; self.onDone = onDone; _text = State(initialValue: formulaToDisplay(start) { state.schema[$0]?.name }) }

    private var checked: Result<String, Error> { Result { let s = try formulaFromDisplay(text) { name in state.defs.first { $0.name == name }?.id }; _ = try parseFormula(s); return s } }
    var body: some View {
        let result = checked
        Sheet("Formula", action: { Chip("Save", true) { if case .success(let s) = result, !text.trimmed.isEmpty { onDone(s) } } }) {
            Field($text, "prop(\"Price\") * 2", growing: true, focus: true, plain: true).padding(.horizontal, 20).padding(.vertical, 8)
            if case .failure(let e) = result, !text.trimmed.isEmpty { T((e as? FormulaError)?.message ?? "This formula can't be read.", 14, .danger).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20) }
            Heading("Properties")
            ForEach(state.defs.filter { $0.id != own && $0.type != .files && $0.type != .unknown }) { def in MenuRow(def.name, icon(of: def.type)) { text += "prop(\"\(def.name)\")" } }
        }
    }
}

private struct RollupSheet: View {
    let store: WorkspaceStore, state: DatabaseState, start: JSON?
    let onDone: (JSON) -> Void
    @State private var relation: String?
    init(store: WorkspaceStore, state: DatabaseState, start: JSON?, onDone: @escaping (JSON) -> Void) {
        self.store = store; self.state = state; self.start = start; self.onDone = onDone
        let relations = state.defs.filter { $0.type == .relation }
        _relation = State(initialValue: start?["relationPropertyId"].str ?? (relations.count == 1 ? relations[0].id : nil))
    }
    var body: some View {
        let relations = state.defs.filter { $0.type == .relation }
        if relations.isEmpty { Sheet("Rollup") { Empty("A rollup reads pages linked by a relation. Add a relation property first.", .arrowUpRight) } }
        else if let relation, let target = state.schema[relation]?.targetCollectionId { RollupTarget(target: store.database(target), relation: relation, start: start, onDone: onDone) }
        else { Sheet("Which relation?") { ForEach(relations) { r in MenuRow(r.name, .arrowUpRight) { relation = r.id } } } }
    }
}

private struct RollupTarget: View {
    @ObservedObject var target: Database
    let relation: String, start: JSON?
    let onDone: (JSON) -> Void
    @State private var property: String?
    init(target: Database, relation: String, start: JSON?, onDone: @escaping (JSON) -> Void) { self.target = target; self.relation = relation; self.start = start; self.onDone = onDone; _property = State(initialValue: start?["targetPropertyId"].str) }
    var body: some View {
        if let chosen = property.flatMap({ target.state.schema[$0] }) {
            Sheet("Calculate \(chosen.name)", action: { Chip("Property") { property = nil } }) {
                ForEach(rollupFunctions(for: chosen.type), id: \.self) { f in
                    MenuRow(rollupLabel(f), checked: start?["function"].str == f) { onDone((start ?? [:]).with(["rollupVersion": 1, "relationPropertyId": .string(relation), "targetPropertyId": .string(chosen.id), "function": .string(f)])) }
                }
            }
        } else {
            Sheet("Which property?") {
                if !target.state.loaded { if let p = target.state.problem { Empty(p) } else { Busy() } } else { ForEach(target.state.defs.filter { !rollupFunctions(for: $0.type).isEmpty }) { d in MenuRow(d.name, icon(of: d.type)) { property = d.id } } }
            }
        }
    }
}

// MARK: Values

/// The sheet for changing one value of a row.
struct ValueEditor: View {
    let store: WorkspaceStore
    @ObservedObject var db: Database
    let def: PropertyDef, rowId: String
    let close: () -> Void

    private func set(_ v: JSON?) { db.setValue(rowId, def.id, v) }
    private func setList(_ ids: [String]) { set(ids.isEmpty ? nil : .strings(ids)) }

    var body: some View {
        let state = db.state, value = state.row(rowId)?.props[def.id].orNil
        let line: (String) -> JSON? = { $0.trimmed.isEmpty ? nil : .string($0.trimmed) }
        switch def.type {
        case .title, .text: TextSheet(title: def.name, start: plainText(value), growing: true, close: close) { set(richText($0)) }
        case .url: TextSheet(title: def.name, start: value.str ?? "", keyboard: .URL, plain: true, close: close) { set(line($0)) }
        case .email: TextSheet(title: def.name, start: value.str ?? "", keyboard: .emailAddress, plain: true, close: close) { set(line($0)) }
        case .phone: TextSheet(title: def.name, start: value.str ?? "", keyboard: .phonePad, plain: true, close: close) { set(line($0)) }
        case .number: TextSheet(title: def.name, start: value.num.map(numberText) ?? "", keyboard: .numbersAndPunctuation, plain: true, problem: { $0.trimmed.isEmpty || parseNumberInput($0, def.numberFormat) != nil ? nil : "That isn't a number." }, close: close) { set(parseNumberInput($0, def.numberFormat).map(JSON.number)) }
        case .select, .status, .multiSelect: OptionsSheet(store: store, db: db, def: def, value: value, close: close, onChange: set)
        case .date: DateSheet(title: def.name, value: DateValue(value), ctx: queryContext(store, state), close: close) { set($0?.json) }
        case .person:
            let chosen = value.strings
            Sheet(def.name, action: { Chip("Done", true, action: close) }) { ForEach(store.state.members) { m in MenuRow(m.name, checked: chosen.contains(m.userId), action: { setList(chosen.contains(m.userId) ? chosen.filter { $0 != m.userId } : chosen + [m.userId]) }, lead: { Avatar(m.name, seed: m.userId) }) } }
        case .relation:
            let chosen = value.strings
            Sheet(def.name, action: { Chip("Done", true, action: close) }) {
                ForEach(chosen, id: \.self) { id in let ref = state.related[id]; MenuRow(ref.map { $0.title.isEmpty ? "New page" : $0.title } ?? "No access", checked: true, action: { setList(chosen.filter { $0 != id }) }, lead: { PageIcon(ref?.icon) }) }
                if !chosen.isEmpty { Rule().padding(.vertical, 4) }
                if let target = def.targetCollectionId { Candidates(store: store, db: db, target: target, chosen: chosen, hide: true) { ref in setList(def.oneRelation ? [ref.id] : chosen + [ref.id]); if def.oneRelation { close() } } }
            }
        case .files: FilesSheet(store: store, title: def.name, rowId: rowId, files: filesOf(value), onChange: set)
        case .checkbox: Sheet(def.name) { SwitchRow(def.name, value.bool == true) { set(.bool($0)) } }
        default: Empty("This value can't be changed.")
        }
    }
}

private struct Candidates: View {
    let store: WorkspaceStore, db: Database, target: String, chosen: [String]
    var hide = false
    let onPick: (RelatedRef) -> Void
    @State private var text = ""
    @State private var list: [RelatedRef]?
    var body: some View {
        VStack(spacing: 0) {
            Field($text, "Search pages", icon: .search).padding(.horizontal, 20).padding(.vertical, 6)
            if let list { ForEach(list.filter { !hide || !chosen.contains($0.id) }) { r in MenuRow(r.title.isEmpty ? "New page" : r.title, checked: chosen.contains(r.id), action: { onPick(r) }, lead: { PageIcon(r.icon) }) } } else { Busy() }
        }
        .task(id: text) {
            if list != nil { try? await Task.sleep(nanoseconds: 150_000_000) }
            if Task.isCancelled { return }
            let found = await store.attempt { try await db.candidates(target, text) }
            if !Task.isCancelled { list = found ?? list ?? [] }
        }
    }
}

private struct TextSheet: View {
    let title: String, start: String
    var growing = false, keyboard = UIKeyboardType.default, plain = false
    var problem: (String) -> String? = { _ in nil }
    let close: () -> Void, onDone: (String) -> Void
    @State private var text = ""
    @State private var ready = false

    var body: some View {
        Sheet(title, action: { Chip("Done", true, action: close) }) {
            Field($text, "Empty", growing: growing, focus: true, keyboard: keyboard, plain: plain, onDone: growing ? nil : close).padding(.horizontal, 20).padding(.vertical, 6)
            if ready, let p = problem(text) { T(p, 14, .danger).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20) }
        }
        .onAppear { if !ready { text = start; ready = true } }
        // What was typed is kept however the sheet closes.
        .onDisappear { if ready, text != start, problem(text) == nil { onDone(text) } }
    }
}

private struct OptionsSheet: View {
    let store: WorkspaceStore, db: Database, def: PropertyDef, value: JSON?
    let close: () -> Void, onChange: (JSON?) -> Void
    @State private var text = ""

    private var chosen: [String] { def.type == .multiSelect ? value.strings : [value.str].compactMap { $0 } }
    private func pick(_ id: String) {
        if def.type == .multiSelect { let next = chosen.contains(id) ? chosen.filter { $0 != id } : chosen + [id]; onChange(next.isEmpty ? nil : .strings(next)) } else { onChange(chosen.contains(id) && def.type != .status ? nil : .string(id)); close() }
    }
    var body: some View {
        let name = text.trimmed
        Sheet(def.name, action: { if def.type == .multiSelect { Chip("Done", true, action: close) } }) {
            Field($text, def.type == .status ? "Search" : "Search or create an option").padding(.horizontal, 20).padding(.vertical, 6)
            ForEach(def.optionGroups(), id: \.self) { group in
                let list = group.options.filter { $0.name.matches(name) }
                if !list.isEmpty {
                    if let n = group.name { Heading(n) }
                    ForEach(list) { o in MenuRow("", checked: chosen.contains(o.id), action: { pick(o.id) }, lead: { Pill(o, dot: def.type == .status) }) }
                }
            }
            if !name.isEmpty, def.type != .status, !def.options.contains(where: { $0.name.lowercased() == name.lowercased() }) {
                MenuRow("Create “\(name)”", .plus) { text = ""; store.run { pick(try await db.addOption(def.id, name).id) } }
            }
            if !chosen.isEmpty { MenuRow("Clear", .close) { onChange(nil); close() } }
        }
    }
}

/// Noon of a day, so that a picker in the same time zone shows that day.
func dateOf(_ day: Day, _ zone: TimeZone) -> Date { instant(zonedInstant(day, 12, 0, zone)) ?? Date() }

private struct DateSheet: View {
    let title: String, value: DateValue?, ctx: QueryContext
    let close: () -> Void, onChange: (DateValue?) -> Void
    @State private var editingEnd = false

    private var zone: TimeZone { zoneOf(value?.zone) ?? ctx.zone }
    private func at(_ point: String?) -> Date { point.map { p in p.contains("T") ? instant(p) ?? Date() : dateOf(DateValue(p).day(zone), zone) } ?? dateOf(ctx.today, zone) }
    private func set(_ date: Date) {
        let day = Day(date, zone), time = clock(date, zone)
        let point = value?.hasTime == true ? zonedInstant(day, time.hour, time.minute, zone) : day.description
        guard var v = value else { return onChange(DateValue(point)) }
        // The end never comes before the start.
        if editingEnd { if point < v.start { v.end = v.start; v.start = point } else { v.end = point } } else { v.start = point; v.end = v.end.map { max($0, point) } }
        onChange(v)
    }
    private func nine(_ day: Day) -> String { zonedInstant(day, 9, 0, zone) }

    var body: some View {
        Sheet(title, full: true, action: { Chip("Done", true, action: close) }) {
            if let v = value, let end = v.end {
                Flow(spacing: 8) {
                    Chip("Start: " + formatDate(DateValue(v.start, zone: v.zone), ctx.zone), !editingEnd) { editingEnd = false }
                    Chip("End: " + formatDate(DateValue(end, zone: v.zone), ctx.zone), editingEnd) { editingEnd = true }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 4)
            } else if value == nil { HStack { Chip("Today", true) { onChange(DateValue(ctx.today.description)) }; Spacer() }.padding(.horizontal, 20).padding(.vertical, 4) }
            DatePicker(title, selection: Binding(get: { at(editingEnd ? value?.end ?? value?.start : value?.start) }, set: set), displayedComponents: value?.hasTime == true ? [.date, .hourAndMinute] : [.date])
                .datePickerStyle(.graphical).labelsHidden().environment(\.timeZone, zone).tint(.link).padding(.horizontal, 16).frame(maxWidth: 420)
            if let v = value {
                SwitchRow("End date", v.end != nil) { on in editingEnd = on; onChange(DateValue(v.start, end: on ? v.start : nil, zone: v.zone)) }
                SwitchRow("Include time", v.hasTime) { on in
                    onChange(on ? DateValue(nine(v.day(zone)), end: v.endDay(zone).map(nine), zone: v.zone) : DateValue(v.day(zone).description, end: v.endDay(zone)?.description))
                }
                MenuRow("Clear", .close) { onChange(nil); close() }
            }
        }
    }
}
