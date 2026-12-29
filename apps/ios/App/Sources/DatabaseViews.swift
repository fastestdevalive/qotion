import SwiftUI
import QotionCore

enum DbSheet {
    case views, filters, sorts, settings, properties, property(String), newProperty, cell(String, String), rowMenu(String), total(String), quick(QuickFilter)
}

/// What one shown database is doing on this device: which view, the search text, the open sheet.
@MainActor
final class DbUi: ObservableObject {
    @Published var viewId: String?
    @Published var searching = false
    @Published var search = ""
    @Published var sheet: DbSheet?
    @Published var limit = 50
    @Published var month: Day
    @Published var day: Day?
    @Published var quick: [String: [String]] = [:]
    @Published var folded: Set<String> = []
    private var lastKey = ""
    private var last: [Row] = []

    init(_ viewId: String?) { self.viewId = viewId; month = Day(Date(), .current).firstOfMonth }

    /// The rows a view asks for. The answer is kept until the database, the view or the minute changes.
    func rows(_ db: Database, _ config: ViewConfig, _ ctx: QueryContext) -> [Row] {
        let key = "\(db.revision)|\(config.doc.description)|\(search)|\(quick.sorted { $0.key < $1.key })|\(Int(ctx.now.timeIntervalSince1970 / 60))|\(ctx.people.count)"
        if key == lastKey { return last }
        lastKey = key
        last = runQuery(db.state.rows, db.state.schema, ctx, filter: config.filter, quick: config.quickFilters.isEmpty ? nil : quickFilterGroup(config.quickFilters, quick), search: search, sorts: config.sorts)
        return last
    }
}

/// Weeks start on Monday, as in the web app, so "this week" means the same rows.
@MainActor func queryContext(_ store: WorkspaceStore, _ state: DatabaseState) -> QueryContext {
    QueryContext(now: Date(), zone: .current, weekStart: 1, me: store.api.userId, people: store.state.people, related: state.related.mapValues(\.title))
}

func icon(of type: PropertyType) -> Icon {
    switch type {
    case .title: return .page
    case .text: return .lines
    case .number: return .hash
    case .select: return .select
    case .multiSelect: return .bullets
    case .status: return .status
    case .date: return .calendar
    case .person, .createdBy, .lastEditedBy: return .person
    case .files: return .paperclip
    case .checkbox: return .checkbox
    case .url: return .link
    case .email: return .at
    case .phone: return .phone
    case .formula: return .sigma
    case .relation: return .arrowUpRight
    case .rollup: return .search
    case .createdTime, .lastEditedTime: return .clock
    case .unknown: return .page
    }
}
func icon(of type: ViewType) -> Icon {
    switch type {
    case .board: return .board
    case .calendar: return .calendar
    case .list: return .list
    default: return .table
    }
}

extension DatabaseState { func shownTitle(_ row: Row) -> String { let t = title(row); return t.isEmpty ? "New page" : t } }
extension DbView { var shownName: String { config.name.isEmpty ? config.type.label : config.name } }

/// A value as shown in a table, a card or a row's page.
struct ValueView: View {
    let store: WorkspaceStore, def: PropertyDef, value: JSON?, state: DatabaseState, ctx: QueryContext
    var wrap = false, small = false

    @ViewBuilder private func many<Inside: View>(@ViewBuilder _ inside: () -> Inside) -> some View { if wrap { Flow { inside() } } else { HStack(spacing: 5) { inside() } } }

    var body: some View {
        let size: CGFloat = small ? 14 : 15
        if def.type == .checkbox { Tick(on: value.bool == true, size: 17) } else if !isEmptyValue(def, value) {
            switch def.type {
            case .select, .status: if let o = def.option(value.str) { Pill(o, dot: def.type == .status) }
            case .multiSelect: many { ForEach(def.picked(value)) { Pill($0) } }
            case .person: many { ForEach(value.strings, id: \.self) { person($0, size) } }
            case .createdBy, .lastEditedBy: if let id = value.str { person(id, size) }
            case .relation:
                many { ForEach(value.strings, id: \.self) { id in let ref = state.related[id]; HStack(spacing: 3) { PageIcon(ref?.icon, 15); T(ref.map { $0.title.isEmpty ? "New page" : $0.title } ?? "No access", size, lines: 1) } } }
            case .files:
                many {
                    ForEach(filesOf(value), id: \.self) { f in
                        let url = f.fileId.map(store.fileUrl) ?? f.url ?? ""
                        if f.isImage && !url.isEmpty { RemoteImage(store: store, url: url).frame(width: wrap ? 56 : 24, height: wrap ? 56 : 24).clipShape(RoundedRectangle(cornerRadius: 3)) } else { T(f.name, 13, lines: 1).padding(.horizontal, 5).background(Color.hover).clipShape(RoundedRectangle(cornerRadius: 3)) }
                    }
                }
            case .url: T((value.str ?? "").replacingOccurrences(of: "https://", with: ""), size, .text2, lines: wrap ? 4 : 1)
            default: T(formatValue(def, value, ctx.zone, Names(people: ctx.people, related: ctx.related)), size, lines: wrap ? 20 : 1).multilineTextAlignment(.leading)
            }
        }
    }
    private func person(_ id: String, _ size: CGFloat) -> some View { HStack(spacing: 5) { Avatar(ctx.people[id], 18, seed: id); T(ctx.people[id] ?? "Someone", size, lines: 1) } }
}

/// A database placed inside a page's text.
struct EmbeddedDatabase: View {
    let store: WorkspaceStore, id: String, viewId: String?, canEdit: Bool
    var body: some View { DatabasePane(store: store, db: store.database(id, viewId), viewId: viewId, embedded: true, canEdit: canEdit) }
}

/// A database with its bar and the chosen view.
struct DatabasePane: View {
    @ObservedObject var store: WorkspaceStore
    @ObservedObject var db: Database
    let embedded: Bool, canEdit: Bool
    @StateObject private var ui: DbUi
    @EnvironmentObject private var nav: Navigator
    @State private var minute = 0

    init(store: WorkspaceStore, db: Database, viewId: String?, embedded: Bool, canEdit: Bool) {
        self.store = store; self.db = db; self.embedded = embedded; self.canEdit = canEdit; _ui = StateObject(wrappedValue: DbUi(viewId))
    }

    var body: some View {
        let state = db.state
        VStack(alignment: .leading, spacing: 0) {
            if let problem = state.problem { Empty(problem, .database, action: state.loaded ? nil : "Try again") { db.refresh() } } else if let view = state.view(ui.viewId) { inside(state, view) } else { Busy() }
        }
        .panel($ui.sheet) { DatabaseSheet(store: store, db: db, ui: ui, sheet: $0, canEdit: canEdit) { nav.page($0) } }
        // "Today" moves on while the page stays open.
        .task { while !Task.isCancelled { try? await Task.sleep(nanoseconds: 60_000_000_000); minute += 1 } }
    }

    @ViewBuilder private func inside(_ state: DatabaseState, _ view: DbView) -> some View {
        let _ = minute
        let ctx = queryContext(store, state), config = view.config
        bar(state, view)
        if ui.searching { Field($ui.search, "Search in this database", icon: .search, focus: true, plain: true).padding(.horizontal, 16).padding(.vertical, 6) }
        if !config.sorts.isEmpty || config.filter != nil || !config.quickFilters.isEmpty { chips(state, config, ctx) }
        if !state.loaded { Busy() } else {
            let rows = ui.rows(db, config, ctx)
            let shared = ViewParts(store: store, db: db, ui: ui, state: state, view: view, rows: rows, ctx: ctx, canEdit: canEdit, onOpen: { nav.page($0) }, onAdd: add)
            switch config.type {
            case .board: BoardView(parts: shared)
            case .calendar: MonthView(parts: shared)
            case .list: ListView(parts: shared)
            default: TableView(parts: shared)
            }
            if state.truncated { T("This database is large. The app shows its first \(state.rows.count) pages.", 13, .text3).padding(.horizontal, 20).padding(.vertical, 8) }
        }
    }

    private func add(_ values: [String: JSON]) {
        guard let config = db.state.view(ui.viewId)?.config else { return }
        store.run {
            let row = try await db.addRow(config, queryContext(store, db.state), values, templateId: config.doc["defaultTemplateId"].str)
            PageModel.fresh = row.id
            nav.page(row.id)
        }
    }

    private func bar(_ state: DatabaseState, _ view: DbView) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if embedded {
                Button { nav.page(db.id) } label: {
                    HStack(spacing: 6) { Glyph(.database, size: 18, color: .text3); T(state.collection.flatMap { $0.title.isEmpty ? nil : $0.title } ?? "New database", 18, .text, .semibold, lines: 1); Glyph(.arrowUpRight, size: 14, color: .text3) }.padding(.horizontal, 20).padding(.vertical, 5).contentShape(Rectangle())
                }.buttonStyle(.plain).padding(.top, 8).accessibilityHint("Opens as a page")
            } else if let c = state.collection, !c.description.isEmpty, !c.descriptionHidden { T(c.description, 15, .text2).padding(.horizontal, 20).padding(.bottom, 8) }
            HStack(spacing: 0) {
                Button { ui.sheet = .views } label: {
                    HStack(spacing: 7) { Glyph(icon(of: view.config.type), size: 18, color: .text); T(view.shownName, 15, .text, .semibold, lines: 1); Glyph(.chevronDown, size: 12); Spacer(minLength: 0) }.padding(.horizontal, 8).frame(height: 42).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityHint("Switches the view")
                IconButton(.filter, "Filter", color: view.config.filter != nil ? .link : .text2, area: 38) { ui.sheet = .filters }
                IconButton(.sort, "Sort", color: view.config.sorts.isEmpty ? .text2 : .link, area: 38) { ui.sheet = .sorts }
                IconButton(.search, "Search this database", color: ui.search.isEmpty ? .text2 : .link, area: 38) { ui.searching.toggle(); if !ui.searching { ui.search = "" } }
                IconButton(.sliders, "View settings", area: 38) { ui.sheet = .settings }
                if canEdit { Button { add([:]) } label: { T("New", 14, .onAccent, .medium).padding(.horizontal, 12).padding(.vertical, 7).background(Color.accent).clipShape(RoundedRectangle(cornerRadius: 6)) }.buttonStyle(.plain).padding(.leading, 4) }
            }.padding(.horizontal, 12)
            Rule().padding(.horizontal, 20)
        }
    }

    private func chips(_ state: DatabaseState, _ config: ViewConfig, _ ctx: QueryContext) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if let s = config.sorts.first { Chip((s.descending ? "↓ " : "↑ ") + (state.schema[s.propertyId]?.name ?? "Sort") + (config.sorts.count > 1 ? " +\(config.sorts.count - 1)" : ""), true) { ui.sheet = .sorts } }
                if let f = config.filter { Chip(f.filters.count == 1 ? describe(f.filters[0], state, ctx) : "\(f.filters.count) rules", true, icon: .filter) { ui.sheet = .filters } }
                ForEach(config.quickFilters) { q in
                    if let def = state.schema[q.propertyId] {
                        let chosen = ui.quick[q.id] ?? []
                        Chip(def.name + (chosen.isEmpty ? "" : ": " + chosen.map { def.option($0)?.name ?? ctx.people[$0] ?? ($0 == "true" ? "Checked" : $0 == "false" ? "Unchecked" : $0) }.joined(separator: ", ")), !chosen.isEmpty, icon: icon(of: def.type)) { ui.sheet = .quick(q) }
                    }
                }
            }.padding(.horizontal, 20).padding(.vertical, 8)
        }
    }
}

/// What every kind of view needs.
@MainActor
struct ViewParts {
    let store: WorkspaceStore, db: Database, ui: DbUi, state: DatabaseState, view: DbView, rows: [Row], ctx: QueryContext, canEdit: Bool
    let onOpen: (String) -> Void, onAdd: ([String: JSON]) -> Void
    var config: ViewConfig { view.config }

    var groups: [RowGroup<Row>]? { config.group.flatMap { by in state.schema[by.propertyId] == nil ? nil : groupRows(rows, by, state.schema, ctx.zone) } }
    func add(to g: RowGroup<Row>) { if let by = config.group, let v = g.value { onAdd([by.propertyId: v]) } else { onAdd([:]) } }
    /// The columns shown, with the title left out.
    var columns: [PropertyDef] { config.visible.compactMap { state.schema[$0] }.filter { $0.type != .title } }

    @ViewBuilder func menu(_ row: Row) -> some View {
        Button("Open") { onOpen(row.id) }
        Button("More…") { ui.sheet = .rowMenu(row.id) }
    }
    @ViewBuilder var end: some View {
        if rows.isEmpty { T(state.rows.isEmpty ? "Nothing here yet" : "No pages match this view", 15, .text3).padding(.horizontal, 20).padding(.vertical, 12) }
        if canEdit { More("New page", .plus) { onAdd([:]) } }
    }
    func head(_ g: RowGroup<Row>) -> some View {
        let folded = ui.folded.contains(g.key)
        return HStack(spacing: 8) {
            Button { if folded { ui.folded.remove(g.key) } else { ui.folded.insert(g.key) } } label: {
                HStack(spacing: 8) { Glyph(folded ? .chevronRight : .chevronDown, size: 15); GroupName(g: g, dot: state.schema[config.group?.propertyId ?? ""]?.type == .status); T("\(g.rows.count)", 14, .text3) }.frame(minHeight: 42).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityHint(folded ? "Opens the group" : "Closes the group")
            if canEdit { IconButton(.plus, "Add to \(g.label)", size: 17, color: .text3, area: 38) { add(to: g) } }
        }.padding(.leading, 14).padding(.top, 10)
    }
}

private struct GroupName: View {
    let g: RowGroup<Row>, dot: Bool
    var body: some View { if let o = g.option { Pill(o, dot: dot) } else { T(g.label, 15, .text, .medium, lines: 1) } }
}

private struct More: View {
    let label: String, icon: Icon, action: () -> Void
    init(_ label: String, _ icon: Icon = .arrowDown, action: @escaping () -> Void) { self.label = label; self.icon = icon; self.action = action }
    var body: some View { Button(action: action) { HStack(spacing: 8) { Glyph(icon, size: 16, color: .text3); T(label, 15, .text3); Spacer(minLength: 0) }.padding(.horizontal, 20).frame(minHeight: 44).contentShape(Rectangle()) }.buttonStyle(.plain) }
}

// MARK: Table

private struct TableView: View {
    let parts: ViewParts
    private func width(_ def: PropertyDef) -> CGFloat { CGFloat(parts.config.width(def.id).map { min(max($0, 80), 400) } ?? (def.type == .title ? 230 : 160)) }

    var body: some View {
        let state = parts.state
        let visible = parts.config.visible.compactMap { state.schema[$0] }
        let columns = visible.contains { $0.type == .title } ? visible : [state.titleDef].compactMap { $0 } + visible
        VStack(alignment: .leading, spacing: 0) {
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(columns) { def in
                            Button { parts.ui.sheet = .property(def.id) } label: { HStack(spacing: 6) { Glyph(icon(of: def.type), size: 15, color: .text3); T(def.name, 14, .text2, lines: 1); Spacer(minLength: 0) }.padding(.horizontal, 8).frame(width: width(def), height: 36).contentShape(Rectangle()) }.buttonStyle(.plain)
                        }
                        if parts.canEdit { IconButton(.plus, "Add a property", size: 16, color: .text3, area: 40) { parts.ui.sheet = .newProperty } }
                    }
                    Rule()
                    if let groups = parts.groups {
                        ForEach(groups) { g in
                            parts.head(g).padding(.leading, -14)
                            if !parts.ui.folded.contains(g.key) { lines(g.rows, columns) }
                        }
                    } else { lines(parts.rows, columns) }
                    if !parts.rows.isEmpty { totals(columns) }
                }.padding(.horizontal, 20)
            }
            parts.end
        }
    }

    @ViewBuilder private func lines(_ rows: [Row], _ columns: [PropertyDef]) -> some View {
        let limit = parts.ui.limit
        ForEach(rows.prefix(limit)) { row in
            HStack(alignment: .center, spacing: 0) { ForEach(columns) { def in cell(row, def) } }.fixedSize(horizontal: false, vertical: true).overlay(alignment: .bottom) { Color.border.frame(height: 1) }
        }
        if rows.count > limit { More("Load \(min(50, rows.count - limit)) more") { parts.ui.limit += 50 }.padding(.leading, -20) }
    }

    private func cell(_ row: Row, _ def: PropertyDef) -> some View {
        let state = parts.state, value = cellValue(row, def.id, state.schema)
        return Button {
            if def.type == .title || !parts.canEdit || def.type.computed || def.type == .unknown { parts.onOpen(row.id) }
            else if def.type == .checkbox { parts.db.setValue(row.id, def.id, .bool(value.bool != true)) } else { parts.ui.sheet = .cell(row.id, def.id) }
        } label: {
            Group {
                if def.type == .title { HStack(spacing: 6) { PageIcon(row.icon, 17); T(state.shownTitle(row), 15, state.title(row).isEmpty ? .text3 : .text, .medium, lines: 1) } } else { ValueView(store: parts.store, def: def, value: value, state: state, ctx: parts.ctx) }
            }.padding(.horizontal, 8).padding(.vertical, 9).frame(width: width(def), alignment: .leading).frame(minHeight: 42, maxHeight: .infinity).clipped().contentShape(Rectangle()).overlay(alignment: .trailing) { Color.border.frame(width: 1) }
        }.buttonStyle(.plain).contextMenu { parts.menu(row) }.accessibilityLabel("\(def.name): \(def.type == .title ? state.shownTitle(row) : formatValue(def, value, parts.ctx.zone, Names(people: parts.ctx.people, related: parts.ctx.related)))")
    }

    private func totals(_ columns: [PropertyDef]) -> some View {
        HStack(spacing: 0) {
            ForEach(columns) { def in
                let kind = parts.config.calculation(def.id).flatMap { $0 == "none" ? nil : $0 }
                Button { parts.ui.sheet = .total(def.id) } label: {
                    HStack(spacing: 5) {
                        if let kind { T(Calculate.label(kind), 13, .text3, lines: 1); T(Calculate.run(kind, def, parts.rows.map { cellValue($0, def.id, parts.state.schema) }, parts.ctx.zone), 13, lines: 1) } else if parts.canEdit { T("Calculate", 13, .text3.opacity(0.5), lines: 1) }
                        Spacer(minLength: 0)
                    }.padding(.horizontal, 8).frame(width: width(def), height: 40).contentShape(Rectangle())
                }.buttonStyle(.plain).disabled(!parts.canEdit)
            }
        }
    }
}

// MARK: List

private struct ListView: View {
    let parts: ViewParts
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let groups = parts.groups { ForEach(groups) { g in parts.head(g); if !parts.ui.folded.contains(g.key) { lines(g.rows) } } } else { lines(parts.rows) }
            parts.end
        }
    }
    @ViewBuilder private func lines(_ rows: [Row]) -> some View {
        let limit = parts.ui.limit
        ForEach(rows.prefix(limit)) { row in
            let filled = parts.columns.filter { !isEmptyValue($0, cellValue(row, $0.id, parts.state.schema)) }
            Button { parts.onOpen(row.id) } label: {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) { PageIcon(row.icon, 18); T(parts.state.shownTitle(row), 16, .text, .medium, lines: 2).multilineTextAlignment(.leading) }
                    if !filled.isEmpty { Flow(spacing: 8) { ForEach(filled) { ValueView(store: parts.store, def: $0, value: cellValue(row, $0.id, parts.state.schema), state: parts.state, ctx: parts.ctx, small: true) } }.padding(.leading, 28) }
                }.padding(.horizontal, 20).padding(.vertical, 9).frame(maxWidth: .infinity, alignment: .leading)
            }.buttonStyle(RowButton()).contextMenu { parts.menu(row) }
        }
        if rows.count > limit { More("Load \(min(50, rows.count - limit)) more") { parts.ui.limit += 50 } }
    }
}

// MARK: Board

private struct BoardView: View {
    let parts: ViewParts
    @State private var over: String?

    var body: some View {
        if let groups = parts.groups, let by = parts.config.group, let def = parts.state.schema[by.propertyId] {
            let shown = parts.columns.filter { $0.id != def.id }
            let movable = parts.canEdit && !def.type.computed && def.type != .unknown
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(groups) { g in column(g, def, shown, movable) }
                }.padding(.horizontal, 16).padding(.vertical, 10)
            }
        } else { Empty("Pick a property to group this board by.", .board, action: parts.canEdit ? "Choose" : nil) { parts.ui.sheet = .settings } }
    }

    private func column(_ g: RowGroup<Row>, _ def: PropertyDef, _ shown: [PropertyDef], _ movable: Bool) -> some View {
        let tint = Tint.of(g.option?.color), limit = max(20, parts.ui.limit / 2)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                GroupName(g: g, dot: def.type == .status)
                T("\(g.rows.count)", 14, tint.dot)
                Spacer(minLength: 0)
                if parts.canEdit { IconButton(.plus, "Add to \(g.label)", size: 16, color: tint.dot, area: 32) { parts.add(to: g) } }
            }.padding(.leading, 4).frame(height: 30)
            ForEach(g.rows.prefix(limit)) { row in
                if movable { card(row, shown).draggable(row.id) } else { card(row, shown) }
            }
            if g.rows.count > limit { Button { parts.ui.limit += 60 } label: { T("Show more", 14, tint.dot).padding(8) }.buttonStyle(.plain) }
            if parts.canEdit { Button { parts.add(to: g) } label: { HStack(spacing: 6) { Glyph(.plus, size: 15, color: tint.dot); T("New page", 14, tint.dot); Spacer(minLength: 0) }.padding(6).contentShape(Rectangle()) }.buttonStyle(.plain) }
        }
        .padding(8).frame(width: 264).background(tint.column).clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(over == g.key ? Color.link : Color.clear, lineWidth: 2))
        .dropDestination(for: String.self) { ids, _ in
            guard movable, let id = ids.first, parts.state.row(id) != nil else { return false }
            if !g.rows.contains(where: { $0.id == id }) { parts.db.setValue(id, def.id, g.value) }
            return true
        } isTargeted: { on in if on && movable { over = g.key } else if over == g.key { over = nil } }
    }

    private func card(_ row: Row, _ shown: [PropertyDef]) -> some View {
        let state = parts.state
        return VStack(alignment: .leading, spacing: 0) {
            top(row)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 5) {
                    if let i = row.icon, !i.isEmpty { PageIcon(i, 16) }
                    T(state.shownTitle(row), 15, .text, .medium, lines: 3).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    IconButton(.more, "More for \(state.shownTitle(row))", size: 15, color: .text3, area: 28) { parts.ui.sheet = .rowMenu(row.id) }.frame(height: 20)
                }
                ForEach(shown) { def in
                    let value = cellValue(row, def.id, state.schema)
                    if def.type == .checkbox { HStack(spacing: 6) { Tick(on: value.bool == true, size: 15); T(def.name, 13, .text2, lines: 1) } } else if !isEmptyValue(def, value) { ValueView(store: parts.store, def: def, value: value, state: state, ctx: parts.ctx, wrap: true, small: true) }
                }
            }.padding(.leading, 10).padding(.trailing, 4).padding(.vertical, 9)
        }
        .frame(maxWidth: .infinity, alignment: .leading).background(Color.raised).clipShape(RoundedRectangle(cornerRadius: 8)).overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.border, lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: 8)).onTapGesture { parts.onOpen(row.id) }.accessibilityElement(children: .contain).accessibilityAction(named: "Open") { parts.onOpen(row.id) }
    }

    @ViewBuilder private func top(_ row: Row) -> some View {
        switch parts.config.cardPreview {
        case "page_cover": if let c = Cover(row.cover) { CoverView(store: parts.store, cover: c).frame(height: 124).clipped() }
        case "property": if let id = parts.config.cardPreviewProperty, let f = filesOf(row.props[id]).first(where: \.isImage) { RemoteImage(store: parts.store, url: f.fileId.map(parts.store.fileUrl) ?? f.url ?? "").frame(height: 124) }
        case "page_content":
            if let id = row.previewFileId { RemoteImage(store: parts.store, url: parts.store.fileUrl(id)).frame(height: 124) } else if !row.previewLines.isEmpty {
                VStack(alignment: .leading, spacing: 2) { ForEach(Array(row.previewLines.prefix(4).enumerated()), id: \.offset) { _, l in T((l.type == "checkListItem" ? (l.checked ? "☑ " : "☐ ") : "") + l.text, 12, .text2, lines: 1) } }.padding(10).frame(maxWidth: .infinity, alignment: .leading).background(Color.hover)
            }
        default: EmptyView()
        }
    }
}

// MARK: Calendar

private struct MonthView: View {
    let parts: ViewParts

    private func days(_ def: PropertyDef) -> [Day: [Row]] {
        var out: [Day: [Row]] = [:]
        for row in parts.rows {
            let value = cellValue(row, def.id, parts.state.schema)
            guard let date = DateValue(value) ?? value.str.map({ DateValue($0) }) else { continue }
            let zone = zoneOf(date.zone) ?? parts.ctx.zone, first = date.day(zone)
            let last = min(date.endDay(zone) ?? first, first.adding(days: 60))
            var day = first
            while day <= last || day == first { out[day, default: []].append(row); day = day.adding(days: 1) }
        }
        return out
    }

    var body: some View {
        let state = parts.state
        if let def = parts.config.calendarBy.flatMap({ state.schema[$0] }) ?? state.defs.first(where: { $0.type == .date }) { month(def, days(def)) }
        else { Empty("A calendar needs a date property.", .calendar, action: parts.canEdit ? "Add a property" : nil) { parts.ui.sheet = .newProperty } }
    }

    private func month(_ def: PropertyDef, _ days: [Day: [Row]]) -> some View {
        let ui = parts.ui, month = ui.month, today = parts.ctx.today, state = parts.state
        let first = weekStart(month, parts.ctx.weekStart), end = month.adding(months: 1)
        let weeks = Array(stride(from: first.number, to: end.number, by: 7))
        let chosen = ui.day.flatMap { $0.firstOfMonth == month ? $0 : nil }
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                T(monthText(month), 17, .text, .semibold).padding(.leading, 8)
                Spacer()
                Chip("Today") { ui.month = today.firstOfMonth; ui.day = today }
                IconButton(.chevronLeft, "Previous month") { ui.month = month.adding(months: -1) }
                IconButton(.chevronRight, "Next month") { ui.month = month.adding(months: 1) }
            }
            HStack(spacing: 0) { ForEach(0..<7, id: \.self) { T(WEEKDAYS[first.adding(days: $0).weekday], 12, .text3).frame(maxWidth: .infinity) } }.padding(.bottom, 4)
            ForEach(weeks, id: \.self) { week in
                Rule()
                HStack(spacing: 0) {
                    ForEach(0..<7, id: \.self) { i in
                        let day = Day(number: week + i), list = days[day] ?? [], inside = day.firstOfMonth == month
                        Button { ui.day = day; ui.month = day.firstOfMonth } label: {
                            VStack(spacing: 2) {
                                T("\(day.day)", 12, day == today ? .white : inside ? .text : .text3).frame(width: 22, height: 22).background(day == today ? Color.badge : Color.clear).clipShape(Circle())
                                ForEach(list.prefix(list.count > 2 ? 1 : 2)) { row in T(state.shownTitle(row), 10, Tint.of("blue").onPill, lines: 1).padding(.horizontal, 3).frame(maxWidth: .infinity, alignment: .leading).background(Tint.of("blue").pill).clipShape(RoundedRectangle(cornerRadius: 3)) }
                                if list.count > 2 { T("+\(list.count - 1)", 10, .text2) }
                                Spacer(minLength: 0)
                            }.padding(1).frame(maxWidth: .infinity).frame(height: 78).background(day == chosen ? Color.hover : Color.clear).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityLabel("\(formatDay(day)), \(list.count) pages")
                    }
                }
            }
            Rule()
            if let chosen {
                T(formatDateMedium(DateValue(chosen.description), parts.ctx.zone), 14, .text2, .medium).padding(.leading, 8).padding(.top, 12)
                ForEach(days[chosen] ?? []) { row in
                    Button { parts.onOpen(row.id) } label: { HStack(spacing: 8) { PageIcon(row.icon, 18); T(state.shownTitle(row), lines: 1); Spacer(minLength: 0) }.padding(.horizontal, 8).padding(.vertical, 10) }.buttonStyle(RowButton()).contextMenu { parts.menu(row) }
                }
                if parts.canEdit && !def.type.isTime { More("New page", .plus) { parts.onAdd([def.id: DateValue(chosen.description).json]) }.padding(.leading, -12) }
            }
        }.padding(.horizontal, 12).padding(.vertical, 6)
    }
}
