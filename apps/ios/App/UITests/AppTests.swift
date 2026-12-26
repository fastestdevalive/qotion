import XCTest
import QotionCore
import QotionDoc

/// Uses the app the way a person does, against a real Qotion server started with TEST_AUTH=1, and keeps pictures of the screens:
/// TEST_RUNNER_QOTION_SERVER=http://localhost:4319 xcodebuild test -scheme Qotion -destination 'platform=iOS Simulator,name=iPad (10th generation)'
@MainActor
final class AppTests: XCTestCase {
    private var app: XCUIApplication!
    private let origin = ProcessInfo.processInfo.environment["QOTION_SERVER"] ?? ""
    private let plain = Style(bold: false, italic: false, underline: false, strike: false, code: false, textColor: nil, backgroundColor: nil, link: nil)
    private let person = "ada\(Int.random(in: 0..<1_000_000))"
    private var store: WorkspaceStore!
    private var tasks = "", trip = ""
    private var wide: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    // MARK: What another device of the same person put there

    private func until(_ what: String, _ seconds: Double = 15, _ test: () -> Bool) async throws {
        for _ in 0..<Int(seconds * 20) { if test() { return }; try await Task.sleep(nanoseconds: 50_000_000) }
        shot("problem")
        XCTFail("Never happened: \(what)")
        throw ApiError("TEST", what)
    }

    private func fill() async throws {
        let server = Server(origin, cookieFile: nil)
        try await server.testSignIn("\(person)@test.local", "Ada Byron")
        let api = Api(server, try await server.accounts()[0])
        let spaces: [Workspace] = try await api.get("/api/v1/workspaces")["workspaces"].list?.compactMap(Workspace.init) ?? []
        var space = spaces.first
        if space == nil { space = try await api.post("/api/v1/workspaces", ["name": "Analytical Engines"])["workspace"].flatMap(Workspace.init) }
        store = WorkspaceStore(api, try XCTUnwrap(space), nil)
        store.start()
        try await until("the workspace loads") { store.state.loaded && !store.state.teams.isEmpty }
        let team = store.state.teams[0].id
        let made = try await store.createDatabase(team: team, page: nil, inline: false, title: "Launch tasks")
        tasks = made.collection.id
        let db = store.database(tasks)
        await db.load()
        let status = try await db.addProperty("Status", .status), area = try await db.addProperty("Area", .multiSelect, ["options": .array([])])
        let due = try await db.addProperty("Due", .date), cost = try await db.addProperty("Cost", .number), who = try await db.addProperty("Owner", .person)
        let options = db.state.schema[status.id]!.options
        var areas: [String] = []
        for a in ["Design", "Build", "Writing"] { areas.append(try await db.addOption(area.id, a).id) }
        let title = db.state.titleDef!.id
        let ctx = QueryContext(now: Date(), zone: .current)
        for (i, text) in ["Draft the welcome page", "Pick launch colours", "Fix the sync bug", "Record a short demo", "Write release notes", "Invite the first testers", "Plan the launch call"].enumerated() {
            _ = try await db.addRow(nil, ctx, [
                title: richText(text), status.id: .string(options[i % options.count].id), area.id: .strings([areas[i % 3]]), due.id: DateValue(ctx.today.adding(days: i * 2 - 3).description).json, cost.id: .number(Double(40 * i + 15)), who.id: .strings([api.userId]),
            ])
        }
        _ = try await db.addView("Board", .board, ["visible": .strings([title, area.id, due.id, who.id]), "group": ["propertyId": .string(status.id), "hideEmpty": false, "sort": "manual"]])
        _ = try await db.addView("Calendar", .calendar, ["visible": .strings([title]), "calendarBy": .string(due.id)])
        let page = try await store.createPage(team, title: "Trip to Lisbon")
        trip = page.id
        _ = try await store.createPage(team, parent: page.id, title: "Packing list")
        store.changePage(page.id, ["icon": "🌍", "cover": ["v": 1, "kind": "gallery", "id": "ocean"]])
        let session = store.openPage(page.id, editable: true)
        try await until("the page syncs") { session.state.synced }
        let editor = EditorState(session, store)
        @discardableResult func block(_ kind: String, _ text: String, _ props: [String: PropValue] = [:]) -> String {
            let id = editor.edit { $0.insertAfter(blockId: editor.blocks.last?.id, kind: kind, props: props) }!
            if !text.isEmpty { editor.edit { _ = $0.replaceText(blockId: id, cell: nil, start: 0, end: 0, text: text, style: plain) } }
            return id
        }
        let first = editor.blocks[0].id
        let intro = block("paragraph", "Four days in May, with plenty of time to walk. Check the ferry times before booking.")
        editor.edit { doc in
            _ = doc.format(blockId: intro, cell: nil, start: 0, end: 16, change: .bold(on: true))
            _ = doc.format(blockId: intro, cell: nil, start: 57, end: 68, change: .link(href: "https://example.com/ferry"))
            _ = doc.insertEmbed(blockId: intro, cell: nil, offset: 84, embed: .user(userId: api.userId))
            doc.delete(blockIds: [first])
        }
        block("heading", "Before we go", ["level": .number(value: 2)])
        block("checkListItem", "Book the flights", ["checked": .flag(value: true)])
        block("checkListItem", "Reserve the guest house")
        block("bulletListItem", "Bring the good camera")
        let lenses = block("bulletListItem", "and both lenses")
        editor.edit { _ = $0.indent(blockId: lenses) }
        block("numberedListItem", "Walk to the castle")
        block("numberedListItem", "Tram 28 to the river")
        block("callout", "Shops close early on Sunday.")
        block("quote", "Not all who wander are lost.")
        block("codeBlock", "for day in trip:\n    walk(day)", ["language": .text(value: "python")])
        block("toggleListItem", "Restaurants")
        block("divider", "")
        let table = block("table", "")
        editor.edit { doc in
            _ = doc.replaceText(blockId: table, cell: CellRef(row: 0, column: 0), start: 0, end: 0, text: "Day", style: plain)
            _ = doc.replaceText(blockId: table, cell: CellRef(row: 0, column: 1), start: 0, end: 0, text: "Plan", style: plain)
        }
        let inline = try await store.createInlineDatabase(page.id, .table)
        block("databaseView", "", ["databaseId": .text(value: inline.0), "viewId": .text(value: inline.1)])
        block("paragraph", "See you there.")
        try await until("everything is sent") { !session.state.unsent && store.outbox.changes.isEmpty }
        store.closePage(session)
    }

    /// Waits until the other device has this text on the page, as `kind: text` lines.
    private func waitOnServer(_ what: String, _ test: ([String]) -> Bool) async throws {
        let session = store.openPage(trip, editable: false)
        defer { store.closePage(session) }
        func lines() -> [String] { session.state.blocks.map { b in b.kind + ": " + b.runs.map { $0.embed == nil ? $0.text : "\u{FFFC}" }.joined() } }
        for _ in 0..<200 { if session.state.synced && test(lines()) { return }; try await Task.sleep(nanoseconds: 50_000_000) }
        shot("problem")
        XCTFail("\(what). The page has:\n" + lines().joined(separator: "\n"))
    }

    // MARK: Hands and eyes

    private func shot(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = "\(wide ? "ipad" : "iphone")-\(name)"
        picture.lifetime = .keepAlways
        add(picture)
    }
    private func has(_ text: String) -> NSPredicate { NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text) }
    private func thing(_ text: String) -> XCUIElement { app.descendants(matching: .any).matching(has(text)).firstMatch }
    @discardableResult private func see(_ element: XCUIElement, _ what: String, _ seconds: Double = 15) -> Bool {
        if element.waitForExistence(timeout: seconds) { return true }
        shot("problem")
        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "missing-\(what)"
        tree.lifetime = .keepAlways
        add(tree)
        XCTFail("“\(what)” isn't on the screen")
        return false
    }
    private func see(_ text: String) { see(thing(text), text) }
    private func button(_ label: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch }
    private func press(_ label: String) { let b = button(label); if see(b, label) { b.tap() } }
    /// A button whose words hold this text, such as a row of a list.
    private func tap(_ text: String) { let b = app.buttons.matching(has(text)).firstMatch; if see(b, text) { b.tap() } }
    private func write(_ text: String) { app.typeText(text) }
    private func pause(_ seconds: Double) async { try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
    private func closeSheet() async {
        // A sheet goes away when it is pulled down by its title.
        let window = app.windows.firstMatch
        for _ in 0..<3 {
            guard app.otherElements["PopoverDismissRegion"].exists || app.buttons["Sheet Grabber"].exists else { return }
            if app.otherElements["PopoverDismissRegion"].exists { app.otherElements["PopoverDismissRegion"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02)).tap() } else { app.buttons["Sheet Grabber"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.1, thenDragTo: window.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98))) }
            await pause(0.8)
        }
    }
    private func back() { app.navigationBars.buttons.matching(NSPredicate(format: "identifier == 'BackButton' OR label == 'Back' OR label == 'Home'")).firstMatch.tap() }

    private func start(wideList: Bool = true) async throws {
        try XCTSkipIf(origin.isEmpty, "No server given")
        continueAfterFailure = true
        try await fill()
        app = XCUIApplication()
        app.launchArguments = ["-fresh"]
        app.launch()
        see("Connect to Qotion")
        shot("01-connect")
        app.textFields.firstMatch.tap()
        write(origin.replacingOccurrences(of: "http://", with: ""))
        press("Continue")
        see(button("Test sign-in"), "Test sign-in")
        shot("02-sign-in")
        app.textFields.firstMatch.tap()
        write("\(person)@test.local")
        press("Test sign-in")
        see("Trip to Lisbon")
        shot("03-home")
    }

    // MARK: Tests

    func testWriting() async throws {
        try await start()
        tap("Trip to Lisbon")
        see("Reserve the guest house")
        shot("04-page")
        let line = app.textViews.matching(has("Reserve the guest house")).firstMatch
        guard see(line, "Reserve the guest house") else { return }
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.5)).tap()
        see(button("Hide keyboard"), "Hide keyboard")
        write(" today\nAsk about breakfast")
        try await waitOnServer("Enter makes another to-do") { l in l.firstIndex(of: "checkListItem: Reserve the guest house today").map { l[$0 + 1] == "checkListItem: Ask about breakfast" } == true }
        write("\n\n## Food")
        try await waitOnServer("## makes a heading") { $0.contains("heading: Food") }
        shot("05-editing")
        write("\nTry the ")
        press("Bold")
        write("custard @")
        see("Tomorrow")
        shot("06-mention")
        tap("Tomorrow")
        try await waitOnServer("a mention") { $0.contains { $0.hasPrefix("paragraph: Try the custard \u{FFFC}") } }
        write("\n/")
        see("To-do list")
        shot("07-slash")
        write("quo")
        tap("Quote")
        write("Said the waiter")
        try await waitOnServer("a quote from the menu") { $0.contains("quote: Said the waiter") }
        press("Insert block")
        see("Bulleted list")
        await pause(0.6)
        shot("08-insert")
        app.swipeUp()
        tap("Divider")
        try await waitOnServer("a divider") { l in l.firstIndex(of: "quote: Said the waiter").map { l[$0 + 1].hasPrefix("divider") } == true }
        await pause(0.8)
        shot("09-after-insert")
        if button("Hide keyboard").exists { press("Hide keyboard") }
        await pause(0.5)
        for _ in 0..<3 { app.swipeUp() }
        shot("10-page-end")
        press("Comments")
        see("No comments on this page")
        let box = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == 'Comment on this page'")).firstMatch
        if see(box, "the comment box") { box.tap(); write("Shall we add a day?"); press("Send"); see("Shall we add a day?") }
        await pause(0.5)
        shot("11-comments")
        await closeSheet()
        shot("12-page-again")
    }

    func testDatabase() async throws {
        try await start()
        tap("Launch tasks")
        see("Fix the sync bug")
        await pause(1)
        shot("13-table")
        press("Filter")
        tap("Add a filter")
        await pause(0.6)
        tap("Area")
        see("is not empty")
        shot("14-filter")
        tap("Design")
        await pause(0.8)
        XCTAssertFalse(thing("Fix the sync bug").exists, "The filter hides the other pages")
        await closeSheet()
        shot("15-filtered")
        tap("Table")
        see("Add a view")
        shot("16-views")
        tap("Board")
        see("Fix the sync bug")
        await pause(0.8)
        shot("17-board")
        tap("Board")
        see("Add a view")
        tap("Calendar")
        see(button("Today"), "Today")
        await pause(0.8)
        shot("18-calendar")
        tap("Calendar")
        see("Add a view")
        tap("Board")
        await pause(0.8)
        let card = thing("Fix the sync bug")
        if see(card, "Fix the sync bug") { card.tap() }
        see("Owner")
        await pause(0.8)
        shot("19-row")
        tap("Cost")
        await pause(1)
        let field = app.textFields.matching(NSPredicate(format: "placeholderValue == 'Empty'")).firstMatch
        if see(field, "the number") {
            field.tap()
            write(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5) + "99.5")
            press("Done")
        }
        see("99.5")
        tap("Due")
        see("Include time")
        await pause(0.6)
        shot("20-date")
        press("Done")
        let db = store.database(tasks)
        try await until("the number arrives") { db.state.rows.contains { db.state.title($0) == "Fix the sync bug" && $0.props.values.contains { $0.num == 99.5 } } }
    }

    func testOtherScreens() async throws {
        try await start()
        press("Search")
        see("Recently changed")
        // The server indexes a page's text a little after it is written.
        for _ in 0..<50 { if try await !store.search("lenses").isEmpty { break }; await pause(0.2) }
        app.textFields.firstMatch.tap()
        write("lenses")
        see("both")
        shot("21-search")
        if !wide { back() }
        press("Inbox")
        see("caught up")
        shot("22-inbox")
        if !wide { back() }
        tap("Settings")
        press("Dark")
        await pause(0.5)
        shot("23-settings-dark")
        if !wide { back() }
        tap("Trip to Lisbon")
        see("Before we go")
        await pause(0.8)
        shot("24-page-dark")
        if !wide { back() }
        tap("Launch tasks")
        see("Record a short demo")
        await pause(0.8)
        shot("25-table-dark")
        if wide {
            XCUIDevice.shared.orientation = .landscapeLeft
            await pause(1.5)
            shot("26-landscape")
            XCUIDevice.shared.orientation = .portrait
        }
    }
}
