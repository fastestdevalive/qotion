import XCTest
@testable import QotionCore

@MainActor
private final class FakeView: SpotView {
    let editor: EditorState, spot: Spot
    var field: SpotField { editor.field(spot) }
    init(_ editor: EditorState, _ spot: Spot) { self.editor = editor; self.spot = spot; field.view = self; editor.shown(spot) }
    func render() {}
    func takeFocus() -> Bool { editor.began(spot); return true }
    /// Types letter by letter, as a keyboard does.
    func type(_ text: String) {
        for c in text {
            let f = field
            if c == "\n" { editor.replace(f, f.start, f.end, "\n"); return }
            var units = Array(f.text.utf16)
            units.replaceSubrange(f.start..<f.end, with: String(c).utf16)
            editor.typed(f, String(decoding: units, as: UTF16.self), f.start + String(c).utf16.count)
        }
    }
}

@MainActor
final class EditorTests: XCTestCase {
    /// An editor on a page that needs no server.
    private func make() throws -> EditorState {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let id = UUID().uuidString.lowercased()
        let file = URL(fileURLWithPath: #filePath).appendingPathComponent("../../../../../server/src/modules/content/docs/__golden__/cases/mention.json").standardized
        let doc = try PageDoc(pageId: id, saved: Data(base64Encoded: try JSON(parsing: Data(contentsOf: file))["update"].str!))
        let old = doc.blocks().map(\.id)
        _ = doc.insertAfter(blockId: nil, kind: "paragraph", props: [:])
        doc.delete(blockIds: old)
        let local = LocalStore(folder)
        local.keepPage(id, doc.save(), unsent: false)
        let api = Api(Server("http://localhost:1", cookieFile: nil), Account(["userId": "u1", "name": "Ada", "email": "a@test.local"])!)
        let session = PageSession(api, id, local)
        XCTAssertTrue(session.canEdit)
        XCTAssertEqual(session.state.blocks.count, 1)
        return EditorState(session, WorkspaceStore(api, Workspace(["id": "w1", "name": "W"])!, local))
    }

    private func view(_ e: EditorState) -> FakeView { FakeView(e, e.focused ?? Spot(e.blocks[0].id)) }

    func testWritingAndShortcuts() throws {
        let e = try make()
        e.writeAtEnd()
        view(e).type("# Plan\n")
        XCTAssertEqual(e.blocks.map(\.kind), ["heading", "paragraph"])
        XCTAssertEqual(e.blocks[0].text, "Plan")
        FakeView(e, Spot(e.blocks[1].id)).type("- one 👍🏽\n")
        FakeView(e, Spot(e.blocks[2].id)).type("two")
        XCTAssertEqual(e.blocks.map(\.text), ["Plan", "one 👍🏽", "two"])
        XCTAssertEqual(e.blocks[2].kind, "bulletListItem")
        // Backspace at the start of an item first makes it plain text, then joins it to the one before.
        let v = view(e)
        v.field.select(0)
        e.backspaceAtStart(v.field)
        XCTAssertEqual(e.blocks[2].kind, "paragraph")
        let now = e.blocks
        e.undo()
        XCTAssertNotEqual(e.blocks, now)
        e.redo()
        XCTAssertEqual(e.blocks, now)
    }

    func testStylesMentionsAndPasting() throws {
        let e = try make()
        e.writeAtEnd()
        let v = view(e)
        v.type("Hi there")
        e.moved(v.field, 3, 8)
        e.style(.bold(on: true))
        XCTAssertEqual(e.blocks[0].runs.map(\.text), ["Hi ", "there"])
        XCTAssertTrue(e.activeStyle.bold)
        e.moved(v.field, 8, 8)
        e.style(.bold(on: false))
        v.type(" @tod")
        XCTAssertEqual(e.suggesting, Suggesting(sign: "@", from: 9, query: "tod"))
        XCTAssertFalse(e.blocks[0].runs.last!.style.bold)
        e.mention(.date(date: Day(Date(), .current).description))
        XCTAssertEqual(e.asText([e.blocks[0].id]), "Hi there @Today ")
        XCTAssertEqual(v.field.start, 11)
        e.replace(v.field, 11, 11, "a\r\nb\nc")
        XCTAssertEqual(e.blocks.count, 3)
        XCTAssertEqual(e.blocks.map(\.text).suffix(2), ["b", "c"])
    }

    func testInserting() throws {
        let e = try make()
        e.writeAtEnd()
        view(e).type("/tab")
        XCTAssertEqual(e.suggesting?.query, "tab")
        let id = e.insert("table")
        XCTAssertEqual(e.blocks.map(\.kind), ["table", "paragraph"])
        XCTAssertEqual(e.focused ?? Spot(id!, CellRef(row: 0, column: 0)), Spot(id!, CellRef(row: 0, column: 0)))
        let cell = FakeView(e, Spot(id!, CellRef(row: 0, column: 0)))
        cell.type("x")
        XCTAssertEqual(e.blocks[0].table?[0][0].runs.first?.text, "x")
        e.insert("toggleListItem")
        XCTAssertEqual(e.blocks.filter(\.isToggle).count, 1)
        XCTAssertEqual(e.visible.count, 3)
    }

    /// Someone else changes the text around the caret.
    func testFollowing() throws {
        let e = try make()
        e.writeAtEnd()
        let v = view(e)
        v.type("one two")
        v.field.select(4)
        e.session.edit { $0.replaceText(blockId: v.spot.blockId, cell: nil, start: 0, end: 0, text: "zero ", style: .plain) }
        XCTAssertEqual(v.field.start, 9)
    }

    func testIconPaths() {
        XCTAssertEqual(pathSteps("M1 2h3v-1.5l-1-.5z"), [.move(CGPoint(x: 1, y: 2)), .line(CGPoint(x: 4, y: 2)), .line(CGPoint(x: 4, y: 0.5)), .line(CGPoint(x: 3, y: 0)), .close])
        let circle = pathSteps("M8 12a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z")
        XCTAssertEqual(circle.count, 6)
        for case .curve(_, _, let p) in circle { XCTAssertEqual(hypot(p.x - 12, p.y - 12), 4, accuracy: 0.001) }
        guard case .curve(_, _, let bottom) = circle[1] else { return XCTFail() }
        XCTAssertEqual(bottom.y, 16, accuracy: 0.001)
        XCTAssertEqual(pathSteps("M4.5 20.5a7.5 7.5 0 0115 0").count, 3)
    }

    func testSignInLinks() {
        XCTAssertEqual(SignInAttempt.code(in: URL(string: "qotion://auth?code=abc_-1")!), "abc_-1")
        XCTAssertNil(SignInAttempt.code(in: URL(string: "https://auth?code=abc")!))
        let link = SignInAttempt(secret: "x").url("https://a.b", hash: Data([0xFB, 0xFF, 0x01]))
        XCTAssertEqual(link.absoluteString, "https://a.b/app-sign-in?code_challenge=-_8B&redirect_uri=qotion%3A%2F%2Fauth")
        XCTAssertEqual(SignInAttempt().secret.count, 64)
    }
}
