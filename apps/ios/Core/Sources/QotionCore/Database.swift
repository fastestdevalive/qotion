import Foundation

public struct DatabaseState {
    public var collection: Collection?
    public var properties: [Property] = [] { didSet { defs = properties.map(\.def); schema = Schema(defs) } }
    public var views: [DbView] = []
    /// In the database's own order.
    public var rows: [Row] = []
    /// Titles and icons of linked pages.
    public var related: [String: RelatedRef] = [:]
    public var loaded = false
    /// More rows exist than the app loads.
    public var truncated = false
    public var problem: String?
    public private(set) var defs: [PropertyDef] = []
    public private(set) var schema = Schema([])

    public var titleDef: PropertyDef? { defs.first { $0.type == .title } }
    public func view(_ id: String?) -> DbView? { views.first { $0.id == id } ?? views.first }
    public func row(_ id: String) -> Row? { rows.first { $0.id == id } }
    public func title(_ row: Row) -> String { titleDef.map { plainText(row.props[$0.id]) } ?? "" }
}

public let OPTION_COLORS = ["gray", "blue", "green", "yellow", "orange", "red", "pink", "purple", "brown", "default"]

/// A database on the device: its columns, views and rows, with this person's own changes shown right away.
@MainActor
public final class Database: ObservableObject {
    static let MAX_ROWS = 5_000
    private let api: Api
    public let id: String
    private let base: String
    private let bundlePath: String
    private let rowsKey: String
    private let local: LocalStore?
    private let outbox: Outbox
    private let report: (ApiError) -> Void
    /// What the server said. `state` lays the changes still on their way over it.
    private var stored = DatabaseState() { didSet { overlay() } }
    @Published public private(set) var state = DatabaseState() { didSet { revision += 1 } }
    /// Goes up with every change of `state`, so that work on it can be kept until the next one.
    public private(set) var revision = 0
    private var loading: Task<Void, Never>?
    private var loadAgain = false
    private var writing: Task<Void, Never>?

    init(_ api: Api, _ workspaceId: String, _ id: String, viewId: String?, _ local: LocalStore?, _ outbox: Outbox, _ report: @escaping (ApiError) -> Void) {
        self.api = api; self.id = id; self.local = local; self.outbox = outbox; self.report = report
        base = "/api/v1/workspaces/\(workspaceId)"
        bundlePath = base + "/collections/\(id)" + (viewId.map { "?viewId=\($0)" } ?? "")
        rowsKey = base + "/collections/\(id)/rows"
    }

    func overlay() {
        var s = stored
        let mine = outbox.changes.filter { $0.collectionId == id }
        if !mine.isEmpty {
            for i in s.rows.indices { for c in mine where c.targetId == s.rows[i].id { s.rows[i].props.merge(c.values) { $1 } } }
        }
        state = s
    }

    private func show(_ bundle: CollectionBundle) {
        var s = stored
        s.collection = bundle.collection
        s.properties = bundle.properties.sorted { $0.position < $1.position }
        s.views = bundle.views.sorted { $0.position < $1.position }
        s.problem = nil
        stored = s
    }

    private func show(rows: [Row], related: [RelatedRef], truncated: Bool) {
        var s = stored
        s.rows = rows.sorted { $0.position < $1.position }
        for r in related { s.related[r.id] = r }
        s.truncated = truncated
        s.loaded = true
        stored = s
    }

    /// Reads the database again. Calls while a read is on its way share it, and one more read follows for them.
    public func load() async {
        if let loading { loadAgain = true; return await loading.value }
        let work = Task { repeat { loadAgain = false; await read() } while loadAgain }
        loading = work
        await work.value
        loading = nil
    }
    public func refresh() { Task { await load() } }

    private func read() async {
        if !stored.loaded, let local {
            let (path, key) = (bundlePath, rowsKey)
            let kept = await Task.detached { () -> (CollectionBundle?, [Row], [RelatedRef], Bool)? in
                guard let bundle = local.read(path).flatMap({ try? JSON(parsing: $0) }).flatMap(CollectionBundle.init), let rows = local.read(key).flatMap({ try? JSON(parsing: $0) }) else { return nil }
                return (bundle, rows.items("rows"), rows.items("related"), rows.flag("truncated"))
            }.value
            if let (bundle, rows, related, cut) = kept, let bundle { show(bundle); show(rows: rows, related: related, truncated: cut) }
        }
        do {
            let answer = try await api.data("GET", bundlePath)
            guard let bundle = (try? JSON(parsing: answer)).flatMap(CollectionBundle.init) else { throw Api.unreadable }
            show(bundle)
            local?.keep(bundlePath, answer)
            var rows: [JSON] = [], related: [String: JSON] = [:], cursor: String?, truncated = false
            repeat {
                let page = try await api.get("\(base)/collections/\(id)/rows?limit=1000" + (cursor.map { "&cursor=" + encode($0) } ?? ""))
                let part = page["rows"].list ?? []
                rows += part
                for r in page["related"].list ?? [] { if let id = r["id"].str { related[id] = r } }
                truncated = truncated || page.flag("truncated")
                let next = page["nextCursor"].str
                cursor = next == cursor || part.isEmpty ? nil : next
            } while cursor != nil && rows.count < Database.MAX_ROWS
            truncated = truncated || cursor != nil
            show(rows: rows.compactMap(Row.init), related: related.values.compactMap(RelatedRef.init), truncated: truncated)
            if let local {
                let all: JSON = ["rows": .array(rows), "related": .array(Array(related.values)), "truncated": .bool(truncated)]
                let key = rowsKey
                Task.detached { local.keep(key, all.data) }
            }
        } catch let e as ApiError {
            if e.status == 403 || e.status == 404 {
                local?.drop(bundlePath)
                local?.drop(rowsKey)
                var s = DatabaseState()
                s.loaded = true
                s.problem = "You can't open this database. It may have been deleted, or you may need access."
                stored = s
            } else if !stored.loaded { stored.problem = e.message }
        } catch {}
    }

    private func remember(_ refs: [RelatedRef]) { if !refs.isEmpty { var s = stored; for r in refs { s.related[r.id] = r }; stored = s } }

    private func put(_ row: Row) {
        if let old = stored.row(row.id), old.version > row.version { return }
        var s = stored
        s.rows.removeAll { $0.id == row.id }
        s.rows.insert(row, at: s.rows.firstIndex { $0.position > row.position } ?? s.rows.count)
        stored = s
    }

    private func take(_ answer: JSON) throws -> Row {
        guard let row: Row = answer.one("row") else { throw Api.unreadable }
        remember(answer.items("related"))
        put(row)
        return row
    }

    /// The server's news about this database.
    func onEvent(_ name: String, _ event: JSON) {
        switch name {
        case "row.created", "row.updated", "row.moved": if let id = event["rowId"].str { refreshRow(id) }
        case "property.created", "property.updated", "property.deleted", "view.created", "view.updated", "view.deleted", "collection.updated": refresh()
        default: break
        }
    }

    func refreshRow(_ rowId: String) {
        Task {
            guard let page = try? await api.get("\(base)/collections/\(id)/rows?ids=\(rowId)") else { return }
            remember(page.items("related"))
            if let row = (page.items("rows") as [Row]).first { put(row) } else { removeRows([rowId]) }
        }
    }
    func removeRows(_ ids: Set<String>) { if stored.rows.contains(where: { ids.contains($0.id) }) { stored.rows.removeAll { ids.contains($0.id) } } }

    // MARK: Changes

    public func setValue(_ rowId: String, _ propertyId: String, _ value: JSON?) { outbox.add(rowId, id, [propertyId: value ?? .null]) }

    func sendRow(_ change: Outbox.Change) async throws { _ = try take(try await api.patch("\(base)/rows/\(change.targetId)", ["props": .object(change.values)])) }

    /// Adds a row the view will show. `values` win over what its filter asks for.
    @discardableResult
    public func addRow(_ view: ViewConfig?, _ ctx: QueryContext, _ values: [String: JSON] = [:], after: String? = nil, templateId: String? = nil) async throws -> Row {
        let wanted = defaultsFromFilter(view?.filter, stored.schema, ctx, under: statusDefaults(stored.defs), over: values).merging(values) { $1 }
        return try take(try await api.post("\(base)/collections/\(id)/rows", .of(["props": .object(wanted), "afterRowId": after.map(JSON.string), "templateId": templateId.map(JSON.string)])))
    }

    public func moveRow(_ rowId: String, after: String?, before: String?) async throws {
        _ = try take(try await api.patch("\(base)/rows/\(rowId)", ["move": ["afterRowId": after.map(JSON.string) ?? .null, "beforeRowId": before.map(JSON.string) ?? .null]]))
    }

    public func trashRow(_ rowId: String) async throws {
        try await api.post("\(base)/pages/\(rowId)/trash")
        removeRows([rowId])
    }

    /// Changes a view on screen now and on the server after. When someone else changed it meanwhile, the change is made again on theirs.
    public func editView(_ viewId: String, _ change: @escaping (ViewConfig) -> ViewConfig) {
        guard let i = stored.views.firstIndex(where: { $0.id == viewId }) else { return }
        stored.views[i].config = change(stored.views[i].config)
        let before = writing
        writing = Task {
            await before?.value
            guard let mine = stored.views.first(where: { $0.id == viewId }) else { return }
            do {
                func save(_ config: ViewConfig, _ version: Int) async throws -> DbView {
                    guard let v: DbView = try await api.put("\(base)/views/\(viewId)", ["config": config.doc], ifMatch: version).one("view") else { throw Api.unreadable }
                    return v
                }
                let saved: DbView
                do { saved = try await save(mine.config, mine.version) } catch let e as ApiError where e.code == "STALE_VERSION" {
                    guard let theirs = CollectionBundle(try await api.get(bundlePath))?.views.first(where: { $0.id == viewId }) else { throw e }
                    saved = try await save(change(theirs.config), theirs.version)
                }
                // Keep edits made while this one was on its way; only the version is new for them.
                if let i = stored.views.firstIndex(where: { $0.id == viewId }) {
                    if stored.views[i].config == mine.config { stored.views[i] = saved } else { stored.views[i].version = saved.version }
                }
            } catch let e as ApiError {
                report(e)
                await load()
            } catch {}
        }
    }

    @discardableResult
    public func addView(_ name: String, _ type: ViewType, _ config: JSON? = nil) async throws -> DbView {
        let last = stored.views.last?.id
        let body: JSON = ["name": .string(name), "type": .string(type.rawValue), "config": config ?? ["visible": .strings(stored.defs.map(\.id))], "afterViewId": last.map(JSON.string) ?? .null]
        guard let v: DbView = try await api.post("\(base)/collections/\(id)/views", body).one("view") else { throw Api.unreadable }
        if !stored.views.contains(where: { $0.id == v.id }) { stored.views.append(v) }
        return v
    }

    @discardableResult
    public func duplicateView(_ viewId: String) async throws -> DbView {
        guard let v: DbView = try await api.post("\(base)/views/\(viewId)/duplicate").one("view") else { throw Api.unreadable }
        stored.views = (stored.views.filter { $0.id != v.id } + [v]).sorted { $0.position < $1.position }
        return v
    }

    public func deleteView(_ viewId: String) async throws {
        try await api.delete("\(base)/views/\(viewId)")
        stored.views.removeAll { $0.id == viewId }
    }

    @discardableResult
    public func addProperty(_ name: String, _ type: PropertyType, _ config: JSON? = nil) async throws -> PropertyDef {
        let answer = try await api.post("\(base)/collections/\(id)/properties", .of(["name": .string(name), "type": .string(type.rawValue), "config": config, "showInViews": true]))
        guard let made: Property = answer.one("property") else { throw Api.unreadable }
        await load()
        return made.def
    }

    public func saveProperty(_ propertyId: String, name: String, type: PropertyType, config: JSON) async throws {
        guard let current = stored.properties.first(where: { $0.def.id == propertyId }) else { return }
        do {
            let answer = try await api.put("\(base)/properties/\(propertyId)", ["name": .string(name), "type": .string(type.rawValue), "config": config], ifMatch: current.version)
            guard let saved: Property = answer.one("property") else { throw Api.unreadable }
            stored.properties = stored.properties.map { $0.def.id == propertyId ? saved : $0 }
            if answer.int("convertedRows") > 0 { await load() }
        } catch {
            await load()
            throw error
        }
    }

    public func deleteProperty(_ propertyId: String) async throws {
        try await api.delete("\(base)/properties/\(propertyId)")
        await load()
    }

    /// Adds an option to a select, multi-select or status, and returns it.
    public func addOption(_ propertyId: String, _ name: String) async throws -> SelectOption {
        guard let def = stored.schema[propertyId] else { throw ApiError("GONE", "This property was deleted.") }
        let used = Set(def.options.map(\.color))
        let color = OPTION_COLORS.first { !used.contains($0) } ?? OPTION_COLORS[def.options.count % OPTION_COLORS.count]
        let option = SelectOption(id: UUID().uuidString.lowercased(), name: String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100)), color: color)
        try await saveOptions(def, def.options + [option])
        return option
    }

    /// Saves the options in this order. A status option keeps its group; a new one goes to the first.
    public func saveOptions(_ def: PropertyDef, _ options: [SelectOption]) async throws {
        var config = def.config.with(["options": .array(options.map(\.json))])
        if def.type == .status {
            let grouped = Set(def.statusGroups.flatMap(\.optionIds))
            let groups = def.statusGroups.enumerated().map { i, g in
                StatusGroup(id: g.id, name: g.name, optionIds: options.filter { g.optionIds.contains($0.id) || (i == 0 && !grouped.contains($0.id)) }.map(\.id))
            }
            config = config.with(["groups": .array(groups.map(\.json))])
            if let d = config["defaultOptionId"].str, !options.contains(where: { $0.id == d }) { config = config.with(["defaultOptionId": nil]) }
        }
        try await saveProperty(def.id, name: def.name, type: def.type, config: config)
    }

    public func setDescription(_ text: String) async throws {
        if let saved = Collection(try await api.patch("\(base)/collections/\(id)", ["description": .string(text)])) { stored.collection = saved }
    }

    public func templates() async throws -> (items: [RowTemplate], defaultId: String?) {
        let answer = try await api.get("\(base)/collections/\(id)/templates")
        return (answer.items("templates"), answer["defaultTemplateId"].str)
    }

    /// Pages of a linked database, for choosing one.
    public func candidates(_ collectionId: String, _ search: String) async throws -> [RelatedRef] {
        let q = search.trimmingCharacters(in: .whitespaces)
        let refs: [RelatedRef] = try await api.get("\(base)/collections/\(collectionId)/row-refs?limit=50" + (q.isEmpty ? "" : "&q=" + encode(q))).items("refs")
        remember(refs)
        return refs
    }

    /// The columns of a linked database, for rollups.
    public func columns(of collectionId: String) async throws -> [PropertyDef] {
        (CollectionBundle(try await api.get("\(base)/collections/\(collectionId)"))?.properties ?? []).sorted { $0.position < $1.position }.map(\.def)
    }
}
