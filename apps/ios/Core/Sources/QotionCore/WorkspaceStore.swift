import Foundation

public struct WorkspaceState {
    public var workspace: Workspace
    public var teams: [Team] = []
    public var pages: [Page] = [] { didSet { index() } }
    public var favorites: [Favorite] = []
    public var members: [Member] = [] { didSet { people = Dictionary(members.map { ($0.userId, $0.name) }, uniquingKeysWith: { $1 }) } }
    /// Ids of the databases, whose pages open as one.
    public var databaseIds: Set<String> = []
    public var unread = 0
    public var online = true
    public var loaded = false
    public var problem: String?
    public private(set) var people: [String: String] = [:]
    private var byId: [String: Page] = [:]
    private var byParent: [String: [Page]] = [:]

    init(_ workspace: Workspace) { self.workspace = workspace }
    private mutating func index() {
        byId = Dictionary(pages.map { ($0.id, $0) }, uniquingKeysWith: { $1 })
        byParent = Dictionary(grouping: pages.filter { !$0.isTemplate && $0.parentType != "collection" }.sorted { $0.position < $1.position }, by: { $0.parentPageId ?? $0.teamId })
    }
    public func page(_ id: String) -> Page? { byId[id] }
    /// The pages directly under a team or a page, in order.
    public func children(_ parentId: String) -> [Page] { byParent[parentId] ?? [] }
}

/// One workspace as one person sees it, kept up to date while the app is open.
@MainActor
public final class WorkspaceStore: ObservableObject {
    public let api: Api
    public let workspaceId: String
    public let base: String
    public let local: LocalStore?
    public let outbox: Outbox
    private var stored: WorkspaceState { didSet { overlay() } }
    /// What to show, with this person's own title and icon changes already in place.
    @Published public private(set) var state: WorkspaceState
    /// Something that went wrong, or was done, to show for a moment.
    @Published public var message: Message?
    /// Goes up when the inbox changed.
    @Published public private(set) var inboxVersion = 0
    /// Goes up for a page whose comments changed.
    @Published public private(set) var commentVersions: [String: Int] = [:]
    private var databases: [String: Database] = [:]
    private let live: Live
    private var treeWaiting = false
    private var closed = false

    public struct Message: Identifiable {
        public let id = UUID()
        public let text: String
        public var action: String?
        public var run: (() -> Void)?
    }

    public init(_ api: Api, _ workspace: Workspace, _ local: LocalStore?) {
        self.api = api; self.local = local
        workspaceId = workspace.id
        base = "/api/v1/workspaces/\(workspace.id)"
        stored = WorkspaceState(workspace)
        state = WorkspaceState(workspace)
        outbox = Outbox(local)
        live = Live(api, workspace.id)
        outbox.onChange = { [weak self] in self?.overlay(); self?.databases.values.forEach { $0.overlay() } }
        outbox.send = { [weak self] in try await self?.sendChange($0) }
        outbox.refused = { [weak self] change, error in
            guard let self else { return }
            self.report(error)
            if let c = change.collectionId { self.open(c).forEach { $0.refreshRow(change.targetId) } } else { self.refreshTree() }
        }
        live.onEvent = { [weak self] in self?.onEvent($0, $1) }
        live.onNotice = { [weak self] in self?.onNotice($0, $1) }
        live.onRefresh = { [weak self] in
            guard let self else { return }
            Task { await self.load() }
            self.databases.values.forEach { $0.refresh() }
            self.inboxVersion += 1
        }
        live.onConnected = { [weak self] connected in
            guard let self else { return }
            if self.stored.online != connected { self.stored.online = connected }
            if connected { self.outbox.retry(); Task { await self.sendUnsentPages() } }
        }
        overlay()
    }

    private func overlay() {
        var s = stored
        for c in outbox.changes where c.collectionId == nil { if let i = s.pages.firstIndex(where: { $0.id == c.targetId }) { s.pages[i] = s.pages[i].with(c.values) } }
        state = s
    }

    public func start() {
        Task { await load() }
        live.start()
        outbox.retry()
    }

    /// The app is in front again, or the device has a connection again.
    public func wake() {
        live.wake()
        outbox.retry()
    }

    public func close() {
        closed = true
        live.close()
    }

    public func report(_ e: Error) { if !(e is CancellationError) { message = Message(text: (e as? LocalizedError)?.errorDescription ?? "Something went wrong.") } }
    public func say(_ text: String, _ action: String? = nil, _ run: (() -> Void)? = nil) { message = Message(text: text, action: action, run: run) }

    /// Runs a change that goes on when the screen that asked for it is gone. When it fails, says so.
    public func run(_ work: @escaping @MainActor () async throws -> Void) { Task { await attempt(work) } }

    /// Runs a change; when it fails, says so and returns nil.
    @discardableResult
    public func attempt<T>(_ work: () async throws -> T) async -> T? { do { return try await work() } catch { report(error); return nil } }

    /// Shows the last answer kept on the device, then the server's.
    public func read(_ path: String, _ show: (JSON) -> Void) async throws {
        let kept = local?.read(path).flatMap { try? JSON(parsing: $0) }
        if let kept { show(kept) }
        do {
            let answer = try await api.data("GET", path)
            guard let json = try? JSON(parsing: answer) else { throw Api.unreadable }
            show(json)
            local?.keep(path, answer)
        } catch let e as ApiError {
            if e.status == 403 || e.status == 404 { local?.drop(path) }
            if kept == nil || !e.offline { throw e }
        }
    }

    public func load() async {
        @Sendable @MainActor func tree() async throws { try await read("\(base)/pages/tree") { var s = stored; s.pages = $0.items("pages"); s.loaded = true; s.problem = nil; stored = s } }
        @Sendable @MainActor func detail() async throws { try await read(base) { var s = stored; if let w: Workspace = $0.one("workspace") { s.workspace = w }; s.teams = $0.items("teams"); stored = s } }
        @Sendable @MainActor func members() async throws { try await read("\(base)/members") { stored.members = $0.items("members") } }
        async let a: Void = tree(), b: Void = detail(), c: Void = readFavorites(), d: Void = members()
        async let e: Void? = try? readDatabases()
        do { _ = try await (a, b, c, d) } catch let e as ApiError { if !stored.loaded { stored.problem = e.message } } catch {}
        _ = await e
        if let n = try? await api.get("/api/v1/notifications?workspaceId=\(workspaceId)&limit=1&unreadOnly=true&inviteNotices=true") { stored.unread = n.int("unreadCount") }
    }

    private func readDatabases() async throws { try await read("\(base)/collections") { stored.databaseIds = Set(($0.items("items") as [CollectionRef]).map(\.id)) } }
    private func readFavorites() async throws { try await read("\(base)/favorites") { stored.favorites = ($0.items("items") as [Favorite]).sorted { $0.position < $1.position } } }

    /// Several pages often change together, so the tree is read once for all of them.
    public func refreshTree() {
        guard !treeWaiting else { return }
        treeWaiting = true
        Task {
            await pause(0.15)
            treeWaiting = false
            try? await readDatabases()
            try? await read("\(base)/pages/tree") { var s = stored; s.pages = $0.items("pages"); s.loaded = true; stored = s }
        }
    }

    // MARK: News from the server

    private func open(_ collectionId: String) -> [Database] { databases.values.filter { $0.id == collectionId } }

    private func onEvent(_ name: String, _ event: JSON) {
        if name.hasPrefix("page.") {
            refreshTree()
            if name == "page.restored" { databases.values.forEach { $0.refresh() }; return }
            let gone = Set(event["pageIds"].strings)
            if !gone.isEmpty { databases.values.forEach { $0.removeRows(gone) } }
            if name == "page.updated", let id = event["pageId"].str { databases.values.filter { $0.state.row(id) != nil }.forEach { $0.refreshRow(id) } }
        } else if name.hasPrefix("comment.") {
            if let id = event["pageId"].str { commentVersions[id, default: 0] += 1 }
        } else if let id = event["collectionId"].str { open(id).forEach { $0.onEvent(name, event) } }
    }

    private func onNotice(_ name: String, _ notice: JSON) {
        switch name {
        case "notification.created": stored.unread += 1; inboxVersion += 1
        case "notification.read", "notification.removed": if let n = notice["unreadCount"].num { stored.unread = Int(n) }; inboxVersion += 1
        case "favorites.changed": Task { try? await readFavorites() }
        case "workspace.updated": Task { await load() }
        case "row.derived": if let row = notice["rowId"].str { open(notice.string("collectionId")).forEach { $0.refreshRow(row) } }
        default: break
        }
    }

    // MARK: Pages

    public func readPage(_ id: String, _ show: (PageDetail) -> Void) async throws { try await read("\(base)/pages/\(id)") { if let d = PageDetail($0) { show(d) } } }

    public func database(_ id: String, _ viewId: String? = nil) -> Database {
        let key = id + "/" + (viewId ?? "")
        if let hit = databases[key] { return hit }
        let made = Database(api, workspaceId, id, viewId: viewId, local, outbox) { [weak self] in self?.report($0) }
        databases[key] = made
        made.refresh()
        return made
    }

    private func sendChange(_ change: Outbox.Change) async throws {
        if let c = change.collectionId {
            let all = open(c)
            try await (all.first ?? Database(api, workspaceId, c, viewId: nil, nil, outbox) { _ in }).sendRow(change)
            all.dropFirst().forEach { $0.refreshRow(change.targetId) }
        } else if let page: Page = try await api.patch("\(base)/pages/\(change.targetId)", .object(change.values)).one("page") { put(page) }
    }

    private func put(_ page: Page) {
        if let i = stored.pages.firstIndex(where: { $0.id == page.id }) { stored.pages[i] = page } else if page.parentType != "collection" { stored.pages.append(page) }
    }

    /// Title, icon, cover or width of a page.
    public func changePage(_ id: String, _ values: [String: JSON]) { outbox.add(id, nil, values) }

    /// The address of a page in a browser.
    public func webLink(_ pageId: String) -> String { "\(api.server.origin)/u/0/w/\(state.workspace.slug)/p/\(pageId)" }

    /// The page a link to this Qotion server names.
    public func pageInLink(_ link: String) -> String? {
        guard link.hasPrefix("/") || link.hasPrefix(api.server.origin + "/"), let at = link.range(of: "/p/") else { return nil }
        let id = link[at.upperBound...].prefix(36)
        return UUID(uuidString: String(id)) == nil ? nil : String(id)
    }

    @discardableResult
    public func createPage(_ teamId: String, parent: String? = nil, title: String? = nil) async throws -> Page {
        let last = state.children(parent ?? teamId).last?.id
        let body = JSON.of(["teamId": .string(teamId), "parentPageId": parent.map(JSON.string) ?? .null, "afterId": last.map(JSON.string) ?? .null, "title": title.map(JSON.string)])
        guard let page: Page = try await api.post("\(base)/pages", body).one("page") else { throw Api.unreadable }
        put(page)
        return page
    }

    public func createDatabase(team: String?, page: String?, inline: Bool, title: String = "") async throws -> CollectionBundle {
        let parent: JSON = page.map { ["type": "page", "pageId": .string($0)] } ?? ["type": "team", "teamId": .string(team ?? "")]
        guard let made = CollectionBundle(try await api.post("\(base)/collections", ["parent": parent, "inline": .bool(inline), "title": .string(title)])) else { throw Api.unreadable }
        stored.databaseIds.insert(made.collection.id)
        refreshTree()
        return made
    }

    /// A database made inside a page, with the columns and empty rows the web app gives one. Returns its id and its view's.
    public func createInlineDatabase(_ pageId: String, _ type: ViewType) async throws -> (String, String) {
        let made = try await createDatabase(team: nil, page: pageId, inline: true)
        let db = database(made.collection.id)
        await db.load()
        let ctx = QueryContext(now: Date(), zone: .current)
        var view = db.state.views.first?.id ?? ""
        switch type {
        case .board:
            let status = try await db.addProperty("Status", .status)
            view = try await replaceView(db, type, ["group": ["propertyId": .string(status.id), "hideEmpty": false, "sort": "manual"]])
        case .calendar:
            let date = try await db.addProperty("Date", .date)
            view = try await replaceView(db, type, ["calendarBy": .string(date.id)])
        default:
            _ = try await db.addProperty("Tags", .multiSelect, ["options": .array([])])
            view = try await replaceView(db, type, [:])
            for _ in 0..<3 { try await db.addRow(nil, ctx) }
        }
        return (made.collection.id, view)
    }

    private func replaceView(_ db: Database, _ type: ViewType, _ config: JSON) async throws -> String {
        let old = db.state.views.first?.id
        let made = try await db.addView(type.label, type, config.with(["visible": .strings(db.state.defs.map(\.id))]))
        if let old { try await db.deleteView(old) }
        return made.id
    }

    public func movePage(_ id: String, _ teamId: String, parent: String?) async throws {
        let last = state.children(parent ?? teamId).last { $0.id != id }?.id
        try await api.post("\(base)/pages/\(id)/move", ["teamId": .string(teamId), "parentPageId": parent.map(JSON.string) ?? .null, "afterId": last.map(JSON.string) ?? .null])
        refreshTree()
    }

    @discardableResult
    public func duplicatePage(_ id: String) async throws -> Page {
        guard let page: Page = try await api.post("\(base)/pages/\(id)/duplicate", ["includeChildren": true]).one("page") else { throw Api.unreadable }
        refreshTree()
        return page
    }

    public func trashPage(_ id: String) async throws {
        try await api.post("\(base)/pages/\(id)/trash")
        var s = stored
        s.pages.removeAll { $0.id == id }
        s.favorites.removeAll { $0.pageId == id }
        stored = s
        databases.values.forEach { $0.removeRows([id]) }
        refreshTree()
    }

    public func restorePage(_ id: String) async throws { try await api.post("\(base)/pages/\(id)/restore"); refreshTree() }
    public func deleteForever(_ id: String) async throws { try await api.delete("\(base)/pages/\(id)"); local?.dropPage(id) }
    public func trash(_ cursor: String? = nil) async throws -> Part<TrashItem> { Part(try await api.get("\(base)/trash?limit=50" + (cursor.map { "&cursor=" + encode($0) } ?? ""))) }

    public func setFavorite(_ id: String, _ on: Bool) async throws {
        if on { try await api.put("\(base)/favorites/\(id)") } else { try await api.delete("\(base)/favorites/\(id)") }
        try await readFavorites()
    }

    public func search(_ text: String) async throws -> [SearchHit] { try await api.get("\(base)/search?q=\(encode(text))&limit=30").items("hits") }
    public func collections() async throws -> [CollectionRef] { try await api.get("\(base)/collections?limit=50").items("items") }
    public func templates() async throws -> [PageTemplate] { try await api.get("\(base)/page-templates?zone=\(encode(TimeZone.current.identifier))").items("templates") }

    public func applyTemplate(_ templateId: String, _ teamId: String, parent: String?) async throws -> Page {
        let body: JSON = ["teamId": .string(teamId), "parentPageId": parent.map(JSON.string) ?? .null, "afterId": .null, "zone": .string(TimeZone.current.identifier)]
        guard let page: Page = try await api.post("\(base)/page-templates/\(templateId)/pages", body).one("page") else { throw Api.unreadable }
        refreshTree()
        return page
    }

    // MARK: Page bodies

    private var openPages: [String: Int] = [:]
    public func openPage(_ id: String, editable: Bool) -> PageSession {
        openPages[id, default: 0] += 1
        let session = PageSession(api, id, local, editable: editable)
        session.open()
        return session
    }
    public func closePage(_ session: PageSession) {
        session.close()
        openPages[session.pageId, default: 1] -= 1
    }

    private var sendingPages = false
    /// Sends page edits made offline, for pages that are not on screen.
    private func sendUnsentPages() async {
        guard !sendingPages else { return }
        sendingPages = true
        defer { sendingPages = false }
        for id in local?.unsentPages() ?? [] where openPages[id, default: 0] == 0 {
            let session = PageSession(api, id, local)
            session.open()
            for _ in 0..<100 where session.state.reason == nil && !(session.state.synced && !session.state.unsent) && !closed { await pause(0.2) }
            session.close()
        }
    }

    // MARK: Comments

    public func comments(_ pageId: String, resolved: Bool = false) async throws -> [CommentThread] { try await api.get("/api/v1/comments?pageId=\(pageId)&includeResolved=\(resolved)").items("threads") }

    private func body(_ spans: [CommentSpan]) -> JSON { ["v": 1, "spans": .array(spans.map(\.json))] }
    public func startThread(_ pageId: String, _ blockId: String?, _ spans: [CommentSpan]) async throws {
        let anchor: JSON = blockId.map { ["v": 1, "kind": "block", "blockId": .string($0)] } ?? ["v": 1, "kind": "page"]
        try await api.post("/api/v1/comments/threads", ["pageId": .string(pageId), "anchor": anchor, "body": body(spans)])
    }
    public func reply(_ threadId: String, _ spans: [CommentSpan]) async throws { try await api.post("/api/v1/comments/threads/\(threadId)/replies", ["body": body(spans)]) }
    public func resolve(_ threadId: String, _ on: Bool) async throws { try await api.post("/api/v1/comments/threads/\(threadId)/resolve", ["resolved": .bool(on)]) }
    public func deleteComment(_ id: String) async throws { try await api.delete("/api/v1/comments/\(id)") }

    // MARK: Inbox

    public func notices(_ cursor: String? = nil, archived: Bool = false) async throws -> Part<Notice> {
        let answer = try await api.get("/api/v1/notifications?workspaceId=\(workspaceId)&limit=30&inviteNotices=true&archived=\(archived)" + (cursor.map { "&cursor=" + encode($0) } ?? ""))
        stored.unread = answer.int("unreadCount")
        return Part(answer)
    }

    /// Marks these as read; nil means all.
    public func markRead(_ ids: [String]?) async throws {
        var body: JSON = ["workspaceId": .string(workspaceId)]
        if let ids { body["ids"] = .strings(ids) } else { body["all"] = true }
        stored.unread = try await api.post("/api/v1/notifications/read", body).int("unreadCount")
    }
    public func archive(_ ids: [String]) async throws { stored.unread = try await api.post("/api/v1/notifications/archive", ["workspaceId": .string(workspaceId), "ids": .strings(ids)]).int("unreadCount") }
}

/// A comment as typed, with `@Name` of the picked people turned into mentions.
public func commentSpans(_ text: String, _ mentions: [String: String]) -> [CommentSpan] {
    var out: [CommentSpan] = []
    var rest = Substring(text.trimmingCharacters(in: .whitespacesAndNewlines))
    while !rest.isEmpty {
        let next = mentions.compactMap { name, id in rest.range(of: "@" + name).map { ($0, id) } }.min { a, b in
            a.0.lowerBound != b.0.lowerBound ? a.0.lowerBound < b.0.lowerBound : a.0.upperBound > b.0.upperBound
        }
        guard let (range, id) = next else { out.append(CommentSpan(text: String(rest))); break }
        if range.lowerBound > rest.startIndex { out.append(CommentSpan(text: String(rest[..<range.lowerBound]))) }
        out.append(CommentSpan(userId: id))
        rest = rest[range.upperBound...]
    }
    return out
}
