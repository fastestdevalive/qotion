import XCTest
@testable import QotionCore

/// Runs against a real Qotion server started with TEST_AUTH=1: QOTION_SERVER=http://localhost:4319 swift test
@MainActor
final class ServerTests: XCTestCase {
    private let origin = ProcessInfo.processInfo.environment["QOTION_SERVER"] ?? ""
    private let plain = Style(bold: false, italic: false, underline: false, strike: false, code: false, textColor: nil, backgroundColor: nil, link: nil)

    private func folder() -> URL {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("qotion-" + UUID().uuidString)
        try! FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        return f
    }

    private func signIn(_ name: String) async throws -> WorkspaceStore {
        try XCTSkipIf(origin.isEmpty, "No server given")
        let place = folder()
        try await Server(origin, cookieFile: place.appendingPathComponent("cookies")).testSignIn("\(name)@test.local", name)
        // Another start of the app finds the sign-in again.
        let server = Server(origin, cookieFile: place.appendingPathComponent("cookies"))
        let accounts = try await server.accounts()
        let api = Api(server, try XCTUnwrap(accounts.first))
        let spaces: [Workspace] = try await api.get("/api/v1/workspaces").items("workspaces")
        let made: Workspace? = spaces.isEmpty ? try await api.post("/api/v1/workspaces", ["name": "Native test"]).one("workspace") : spaces.first
        return WorkspaceStore(api, try XCTUnwrap(made), LocalStore(folder()))
    }

    private func until(_ what: String, _ last: @autoclosure () -> Any = "", _ test: () -> Bool) async throws {
        for _ in 0..<500 { if test() { return }; await pause(0.02) }
        XCTFail("Never happened: \(what). \(last())")
        throw ApiError("TEST", what)
    }

    func testAddresses() throws {
        XCTAssertEqual("https://notes.example.com", try parseAddress(" notes.example.com/w/x "))
        XCTAssertEqual("http://localhost:4319", try parseAddress("localhost:4319"))
        XCTAssertEqual("https://a.ts.net:8443", try parseAddress("https://A.ts.net:8443/"))
        for bad in ["", "ftp://x", "http://notes.example.com", "https://a:b@c.com", "https://"] { XCTAssertThrowsError(try parseAddress(bad), bad) }
        XCTAssertEqual(["a=1; Expires=Wed, 09 Jun 2027 10:18:14 GMT", "b=2; Path=/"], splitCookies("a=1; Expires=Wed, 09 Jun 2027 10:18:14 GMT, b=2; Path=/"))
        XCTAssertEqual(1_812_536_294, CookieFile.httpDate("Wed, 09 Jun 2027 10:18:14 GMT"))
        XCTAssertEqual([CommentSpan(text: "Hi "), CommentSpan(userId: "2"), CommentSpan(text: "!")], commentSpans("Hi @Ann Lee! ", ["Ann": "1", "Ann Lee": "2"]))
    }

    func testPagesLiveEditingAndOfflineEdits() async throws {
        let store = try await signIn("nils")
        store.start()
        try await until("workspace loads", store.state.problem ?? "") { store.state.loaded && !store.state.teams.isEmpty }
        let page = try await store.createPage(store.state.teams[0].id, title: "Written on an iPad")
        try await until("page in tree") { store.state.page(page.id)?.title == "Written on an iPad" }

        let phone = store.openPage(page.id, editable: true)
        let tablet = PageSession(store.api, page.id, LocalStore(folder()))
        tablet.open()
        try await until("phone syncs", phone.state) { phone.state.synced && !phone.state.readOnly }
        try await until("tablet syncs") { tablet.state.synced }
        func text(_ s: PageSession) -> String { s.state.blocks.first?.runs.map(\.text).joined() ?? "" }
        let block = phone.state.blocks[0].id
        phone.edit { _ = $0.replaceText(blockId: block, cell: nil, start: 0, end: 0, text: "Hello from Swift", style: plain) }
        try await until("tablet sees the edit", text(tablet)) { text(tablet) == "Hello from Swift" }
        try await until("server confirms") { !phone.state.unsent }

        // An edit made while offline goes out from the copy on the device.
        let kept = LocalStore(folder())
        let offline = PageSession(store.api, page.id, kept)
        offline.open()
        try await until("third device syncs") { offline.state.synced }
        offline.close()
        let again = PageSession(store.api, page.id, kept)
        XCTAssertTrue(again.state.ready)
        again.edit { _ = $0.replaceText(blockId: block, cell: nil, start: 0, end: 5, text: "Bye", style: plain) }
        await pause(0.6)
        XCTAssertEqual([page.id], kept.unsentPages())
        again.open()
        try await until("tablet sees the offline edit", text(tablet)) { text(tablet) == "Bye from Swift" }
        try await until("server confirms the offline edit") { !again.state.unsent }

        store.changePage(page.id, ["title": "Renamed", "icon": "🌱"])
        XCTAssertEqual("Renamed", store.state.page(page.id)?.title)
        try await until("title sent") { store.outbox.changes.isEmpty }
        let hits = try await store.search("Renamed")
        XCTAssertTrue(hits.contains { $0.pageId == page.id })
        try await store.setFavorite(page.id, true)
        XCTAssertTrue(store.state.favorites.contains { $0.pageId == page.id })
        let file = try await store.api.upload(store.workspaceId, page.id, name: "note.txt", mime: "text/plain", Data("hello".utf8))
        XCTAssertEqual("ready", file.status)
        let back = try await store.api.file(file.id)
        XCTAssertEqual("hello", String(decoding: back, as: UTF8.self))
        try await store.startThread(page.id, block, commentSpans("Look @nils!", ["nils": store.api.userId]))
        let threads = try await store.comments(page.id)
        try await store.reply(threads[0].id, commentSpans("Done", [:]))
        let replies = try await store.comments(page.id)
        XCTAssertEqual([2], replies.map(\.comments.count))
        try await store.trashPage(page.id)
        let trash = try await store.trash()
        XCTAssertTrue(trash.items.contains { $0.id == page.id })
        try await store.deleteForever(page.id)
        for s in [phone, tablet, again] { s.close() }
        store.close()
    }

    func testDatabases() async throws {
        let store = try await signIn("otto")
        store.start()
        try await until("workspace loads") { store.state.loaded && !store.state.teams.isEmpty }
        let made = try await store.createDatabase(team: store.state.teams[0].id, page: nil, inline: false, title: "Tasks")
        let db = store.database(made.collection.id)
        try await until("database loads") { db.state.loaded && !db.state.views.isEmpty }
        let price = try await db.addProperty("Price", .number)
        try await db.addProperty("Status", .status)
        let kind = try await db.addProperty("Kind", .select, ["options": .array([])])
        let option = try await db.addOption(kind.id, "Big")
        try await db.addProperty("Double", .formula, ["formulaVersion": 1, "expression": .string("prop(\"\(price.id)\") * 2")])
        XCTAssertEqual(["Price", "Status", "Kind", "Double"], db.state.defs.filter { $0.type != .title }.map(\.name))

        let ctx = QueryContext(now: Date(), zone: TimeZone(identifier: "America/Denver")!)
        let view = db.state.views[0]
        db.editView(view.id) { $0.with(filter: FilterGroup(any: false, [.rule(FilterRule(kind.id, "enum_is", ["type": "option", "optionId": .string(option.id)]))])) }
        let filtered = db.state.view(view.id)!.config
        XCTAssertNotNil(filtered.filter)
        let row = try await db.addRow(filtered, ctx, [db.state.titleDef!.id: richText("First")])
        XCTAssertEqual(option.id, row.props[kind.id].str)
        db.setValue(row.id, price.id, 21)
        XCTAssertEqual(21, db.state.row(row.id)?.props[price.id].num)
        try await until("value sent") { store.outbox.changes.isEmpty }
        try await until("value kept") { db.state.row(row.id)?.props[price.id].num == 21 && db.state.row(row.id)!.version > row.version }
        XCTAssertEqual(42, cellValue(db.state.row(row.id)!, db.state.defs.first { $0.name == "Double" }!.id, db.state.schema).num)

        // The view was saved: another device reads the same filter.
        try await until("view saved") { db.state.view(view.id)!.version > view.version }
        let second = WorkspaceStore(store.api, store.state.workspace, nil)
        let other = second.database(made.collection.id)
        try await until("second device") { other.state.loaded && !other.state.views.isEmpty }
        XCTAssertEqual(filtered.filter, other.state.views[0].config.filter)
        let board = try await db.addView("Board", .board, ["group": ["propertyId": .string(kind.id), "hideEmpty": false, "sort": "manual"]])
        XCTAssertEqual(.board, board.config.type)
        XCTAssertEqual(["table", "board"], db.state.views.map(\.config.type.rawValue))
        try await db.trashRow(row.id)
        XCTAssertNil(db.state.row(row.id))
        let page = try await store.createPage(store.state.teams[0].id, title: "Host")
        for type in [ViewType.table, .board, .calendar] {
            let (id, viewId) = try await store.createInlineDatabase(page.id, type)
            XCTAssertEqual([viewId], store.database(id).state.views.map(\.id))
            XCTAssertEqual(type == .table ? 3 : 0, store.database(id).state.rows.count)
        }
        try await store.trashPage(page.id)
        try await store.trashPage(made.collection.id)
        store.close()
    }
}
