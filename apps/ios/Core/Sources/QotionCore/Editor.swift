import Foundation

public extension Style { static let plain = Style(bold: false, italic: false, underline: false, strike: false, code: false, textColor: nil, backgroundColor: nil, link: nil) }

public let TEXT_KINDS: Set<String> = ["paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "callout", "codeBlock"]
/// A mention is this one letter in the text.
public let MENTION = "\u{FFFC}"

public extension Block {
    var text: String { runs.map(\.text).joined() }
    var hasText: Bool { TEXT_KINDS.contains(kind) }
    var isToggle: Bool { kind == "toggleListItem" || (kind == "heading" && props["isToggleable"] == "true") }
    var level: Int { props["level"].flatMap(Double.init).map { Int($0) } ?? 1 }
    var isChecked: Bool { props["checked"] == "true" }
}

/// Where the caret is: a block, and for a table the cell.
public struct Spot: Hashable {
    public let blockId: String
    public var cell: CellRef?
    public init(_ blockId: String, _ cell: CellRef? = nil) { self.blockId = blockId; self.cell = cell }
}

/// The text view on screen for one spot.
@MainActor
public protocol SpotView: AnyObject {
    /// Shows the page's text and the field's selection.
    func render()
    func takeFocus() -> Bool
}

/// What the text view of one spot holds. Places are counted in UTF-16 letters, as in the page document.
@MainActor
public final class SpotField {
    public let spot: Spot
    public private(set) var text = ""
    public private(set) var start = 0
    public private(set) var end = 0
    public weak var view: SpotView?
    init(_ spot: Spot) { self.spot = spot }

    public func select(_ from: Int, _ to: Int? = nil) {
        let length = text.utf16.count
        start = min(max(from, 0), length)
        end = min(max(to ?? from, start), length)
    }

    fileprivate func set(_ text: String, _ from: Int, _ to: Int) { self.text = text; select(from, to) }

    /// Takes over the page's text; the caret stays with the letters around it.
    public func follow(_ next: String) {
        if next == text { return }
        let old = Array(text.utf16), new = Array(next.utf16)
        let prefix = sameStart(old, new), suffix = sameEnd(old.dropFirst(prefix), new.dropFirst(prefix))
        func move(_ o: Int) -> Int { o <= prefix ? o : o >= old.count - suffix ? new.count - (old.count - o) : new.count - suffix }
        set(next, move(start), move(end))
    }
}

private func isLow(_ c: UInt16) -> Bool { (0xDC00...0xDFFF).contains(c) }
/// How many letters two texts share at the start, never cutting an emoji in half.
private func sameStart(_ a: [UInt16], _ b: [UInt16]) -> Int {
    var n = 0
    while n < a.count, n < b.count, a[n] == b[n] { n += 1 }
    if n > 0, (n < a.count && isLow(a[n])) || (n < b.count && isLow(b[n])) { n -= 1 }
    return n
}
private func sameEnd(_ a: ArraySlice<UInt16>, _ b: ArraySlice<UInt16>) -> Int {
    var n = 0
    while n < a.count, n < b.count, a[a.endIndex - 1 - n] == b[b.endIndex - 1 - n] { n += 1 }
    if n > 0, isLow(a[a.endIndex - n]), n < a.count || n < b.count { n -= 1 }
    return n
}

/// The list over the keyboard after typing `/` or `@`.
public struct Suggesting: Equatable {
    public let sign: Character
    public let from: Int
    public let query: String
}

/// The page body on screen: its blocks, the caret, and every way to change them.
@MainActor
public final class EditorState: ObservableObject {
    public let session: PageSession
    public let store: WorkspaceStore
    @Published public private(set) var blocks: [Block]
    @Published public var focused: Spot?
    @Published public var suggesting: Suggesting?
    /// Styles for the next typed letters, set while nothing is selected.
    @Published public private(set) var nextStyle: Style?
    /// Blocks picked for doing something with several at once; nil when not picking.
    @Published public var picked: Set<String>?
    @Published public var open: [String: Bool] = [:]
    @Published public var uploading: Set<String> = []
    /// Goes up when the caret moves.
    @Published public private(set) var moves = 0
    private var fields: [Spot: SpotField] = [:]
    private var waiting: (spot: Spot, offset: Int)?
    private var index: [String: Int] = [:]

    public init(_ session: PageSession, _ store: WorkspaceStore) {
        self.session = session; self.store = store
        blocks = session.state.blocks
        reindex()
        session.onChange = { [weak self] in self?.sync() }
    }

    public var canEdit: Bool { session.canEdit }

    private func reindex() { index = Dictionary(blocks.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { $1 }) }

    private func sync() {
        let now = session.state.blocks
        guard now != blocks else { return }
        blocks = now
        reindex()
        if let id = focused?.blockId, index[id] == nil { focused = nil; suggesting = nil }
        if let p = picked { picked = p.filter { index[$0] != nil } }
    }

    /// The blocks to draw: without those inside closed toggles.
    public var visible: [Block] {
        var hidden = Set<String>()
        return blocks.filter { b in
            guard let parent = b.parentId else { return true }
            if hidden.contains(parent) || find(parent).map({ $0.isToggle && open[$0.id] != true }) == true { hidden.insert(b.id); return false }
            return true
        }
    }

    public func find(_ id: String?) -> Block? { id.flatMap { index[$0] }.map { blocks[$0] } }
    public var current: Block? { find(focused?.blockId) }
    public var currentField: SpotField? { focused.flatMap { fields[$0] } }
    /// The outermost callout a block is in, or the block itself.
    public func callout(of block: Block) -> Block? {
        var found: Block?, at: Block? = block
        while let b = at { if b.kind == "callout" { found = b }; at = find(b.parentId) }
        return found
    }

    // MARK: Fields on screen

    /// The field of a spot, holding the page's text for it.
    public func field(_ spot: Spot) -> SpotField {
        let f = fields[spot] ?? SpotField(spot)
        fields[spot] = f
        f.follow(runs(spot).map(\.text).joined())
        if let w = waiting, w.spot == spot { f.select(w.offset) }
        return f
    }

    /// The field is on screen now; gives it the caret if that is where the caret should go.
    public func shown(_ spot: Spot) {
        guard let w = waiting, w.spot == spot, let f = fields[spot] else { return }
        f.view?.render()
        if f.view?.takeFocus() == true { waiting = nil }
    }

    public func forget(_ spot: Spot, _ view: SpotView) { if focused != spot, fields[spot]?.view === view || fields[spot]?.view == nil { fields[spot] = nil } }

    public func began(_ spot: Spot) {
        guard focused != spot else { return }
        focused = spot; nextStyle = nil; suggesting = nil
    }
    /// Where the caret was when the keyboard went away, such as for a sheet.
    public private(set) var left: (spot: Spot, from: Int, to: Int)?
    public func ended(_ spot: Spot) {
        guard focused == spot else { return }
        if let f = fields[spot] { left = (spot, f.start, f.end) }
        focused = nil; suggesting = nil
    }

    public func placeCaret(_ caret: Caret?) { if let caret { placeCaret(Spot(caret.blockId), Int(caret.offset)) } }

    public func placeCaret(_ spot: Spot, _ from: Int, _ to: Int? = nil) {
        waiting = (spot, from)
        guard let f = fields[spot] else { return }
        f.follow(runs(spot).map(\.text).joined())
        f.select(from, to)
        f.view?.render()
        if f.view?.takeFocus() == true { waiting = nil }
        moves += 1
    }

    // MARK: Changing the page

    @discardableResult
    public func edit<T>(_ change: (PageDoc) -> T) -> T {
        let result = session.edit(change)
        sync()
        return result
    }

    public func runs(_ spot: Spot) -> [Run] {
        guard let block = find(spot.blockId) else { return [] }
        guard let cell = spot.cell else { return block.runs }
        guard let table = block.table, table.indices.contains(Int(cell.row)), table[Int(cell.row)].indices.contains(Int(cell.column)) else { return [] }
        return table[Int(cell.row)][Int(cell.column)].runs
    }

    private func styleBefore(_ runs: [Run], _ offset: Int) -> Style {
        var at = 0
        for r in runs {
            at += r.text.utf16.count
            if at >= offset, r.embed == nil, offset > 0 { var s = r.style; if at <= offset { s.link = nil }; return s }
        }
        return .plain
    }

    /// The caret or the selection moved without a change of the text.
    public func moved(_ f: SpotField, _ start: Int, _ end: Int) {
        guard f.start != start || f.end != end else { return }
        f.select(start, end)
        nextStyle = nil
        if let s = suggesting, f.start <= s.from { suggesting = nil }
        moves += 1
    }

    /// Backspace with the caret in front of the first letter.
    public func backspaceAtStart(_ f: SpotField) {
        guard canEdit, f.spot.cell == nil else { return }
        placeCaret(edit { $0.endUndoStep(); return $0.backspaceAtStart(blockId: f.spot.blockId) })
    }

    /// The keyboard changed a field: it now holds `now`, with the caret at `caret`.
    public func typed(_ f: SpotField, _ next: String, _ caret: Int) {
        let spot = f.spot
        guard let block = find(spot.blockId), canEdit else { f.view?.render(); return }
        let before = Array(f.text.utf16), now = Array(next.utf16)
        if before == now { return moved(f, caret, caret) }
        // What follows the caret did not change, so of two equal letters the one at the caret is the new one.
        let tail = now[min(caret, now.count)...]
        let suffix = before.count >= tail.count && before.suffix(tail.count).elementsEqual(tail) ? tail.count : sameEnd(before[...], now[...])
        let prefix = sameStart(Array(before.dropLast(suffix)), Array(now.dropLast(suffix)))
        let added = String(decoding: now[prefix..<(now.count - suffix)], as: UTF16.self).replacingOccurrences(of: "\r", with: "")
        replace(f, block, prefix, before.count - suffix, added)
    }

    /// Puts text in place of a part of a field, as typing or pasting does.
    public func replace(_ f: SpotField, _ from: Int, _ to: Int, _ text: String) {
        guard canEdit, let block = find(f.spot.blockId) else { return }
        replace(f, block, from, to, text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n"))
    }

    private func replace(_ f: SpotField, _ block: Block, _ from: Int, _ to: Int, _ added: String) {
        let spot = f.spot
        let style = nextStyle ?? styleBefore(runs(spot), from == 0 && to > 0 ? 1 : from)
        var added = added
        if added.contains("\n"), block.kind != "codeBlock" {
            if spot.cell == nil { return newLines(block, from, to, added, style) }
            added = added.trimmingCharacters(in: .newlines).replacingOccurrences(of: "\n", with: " ")
        }
        let caret = from + added.utf16.count
        let letters = Array(f.text.utf16)
        f.set(String(decoding: letters[..<from] + Array(added.utf16) + letters[to...], as: UTF16.self), caret, caret)
        edit { $0.replaceText(blockId: block.id, cell: spot.cell, start: UInt32(from), end: UInt32(to), text: added, style: style) }
        moves += 1
        f.view?.render()
        if spot.cell == nil, [" ", "`", "-"].contains(added), caret <= 6, let at = edit({ $0.applyShortcut(blockId: block.id) }) { placeCaret(at) }
        suggest(f)
    }

    private func suggest(_ f: SpotField) {
        suggesting = nil
        guard find(f.spot.blockId)?.kind != "codeBlock" else { return }
        let letters = Array(f.text.utf16.prefix(f.start))
        guard let at = letters.lastIndex(where: { $0 == 47 || $0 == 64 }) else { return }
        let sign: Character = letters[at] == 47 ? "/" : "@"
        let query = String(decoding: letters[(at + 1)...], as: UTF16.self)
        guard at == 0 || [32, 10, 0xA0].contains(letters[at - 1]), query.count <= 24, !query.hasPrefix(" "), query.filter({ $0 == " " }).count <= 1, !query.contains(MENTION) else { return }
        if sign == "/" && f.spot.cell != nil { return }
        suggesting = Suggesting(sign: sign, from: at, query: query)
    }

    private func newLines(_ block: Block, _ from: Int, _ to: Int, _ added: String, _ style: Style) {
        suggesting = nil
        let lines = added.components(separatedBy: "\n")
        edit {
            $0.endUndoStep()
            if from != to || !lines[0].isEmpty { _ = $0.replaceText(blockId: block.id, cell: nil, start: UInt32(from), end: UInt32(to), text: lines[0], style: style) }
        }
        var id = block.id, offset = from + lines[0].utf16.count
        for line in lines.dropFirst() {
            let folded = find(id).map { $0.isToggle && open[$0.id] != true } == true
            guard let caret = edit({ $0.enter(blockId: id, start: UInt32(offset), end: UInt32(offset), collapsed: folded) }) else { break }
            id = caret.blockId
            offset = Int(caret.offset)
            if !line.isEmpty {
                edit { $0.replaceText(blockId: id, cell: nil, start: UInt32(offset), end: UInt32(offset), text: line, style: .plain) }
                offset += line.utf16.count
            }
        }
        placeCaret(Spot(id), offset)
    }

    /// Takes the typed `/query` or `@query` out of the text again.
    private func clearQuery() -> SpotField? {
        guard let f = currentField else { return nil }
        guard let s = suggesting else { return f }
        suggesting = nil
        edit { $0.replaceText(blockId: f.spot.blockId, cell: f.spot.cell, start: UInt32(s.from), end: UInt32(max(f.start, s.from)), text: "", style: .plain) }
        f.follow(runs(f.spot).map(\.text).joined())
        f.select(s.from)
        f.view?.render()
        return f
    }

    /// Types something for the person, such as the `@` of a mention.
    public func type(_ text: String) { if let f = currentField { replace(f, f.start, f.end, text) } }

    public func mention(_ embed: Embed) {
        guard let f = clearQuery() else { return }
        let at = UInt32(f.start)
        edit {
            _ = $0.insertEmbed(blockId: f.spot.blockId, cell: f.spot.cell, offset: at, embed: embed)
            _ = $0.replaceText(blockId: f.spot.blockId, cell: f.spot.cell, start: at + 1, end: at + 1, text: " ", style: .plain)
        }
        placeCaret(f.spot, Int(at) + 2)
    }

    /// Puts a block of this kind at the caret: text kinds change an empty block, others go below.
    @discardableResult
    public func insert(_ kind: String, _ props: [String: PropValue] = [:]) -> String? {
        _ = clearQuery()
        let here = current ?? blocks.last
        let empty = here.map { $0.kind == "paragraph" && $0.runs.isEmpty && !$0.hasChildren } == true
        edit { $0.endUndoStep() }
        if TEXT_KINDS.contains(kind), let here, empty {
            edit { $0.turnInto(blockId: here.id, kind: kind, props: props) }
            if find(here.id)?.isToggle == true { open[here.id] = true }
            placeCaret(Spot(here.id), 0)
            return here.id
        }
        guard let id = edit({ $0.insertAfter(blockId: here?.id, kind: kind, props: props) }) else { return nil }
        if TEXT_KINDS.contains(kind) {
            if find(id)?.isToggle == true { open[id] = true }
            placeCaret(Spot(id), 0)
            return id
        }
        if empty, let here { edit { $0.delete(blockIds: [here.id]) } }
        if index[id] == blocks.count - 1, let next = edit({ $0.insertAfter(blockId: id, kind: "paragraph", props: [:]) }), kind == "divider" { placeCaret(Spot(next), 0) }
        if kind == "table" { placeCaret(Spot(id, CellRef(row: 0, column: 0)), 0) }
        return id
    }

    public func turnInto(_ ids: [String], _ kind: String, _ props: [String: PropValue]) {
        let at = currentField?.start ?? 0
        for id in ids where find(id)?.hasText == true {
            edit { $0.turnInto(blockId: id, kind: kind, props: props) }
            if find(id)?.isToggle == true { open[id] = true }
        }
        if ids.count == 1, focused?.blockId == ids[0] { placeCaret(Spot(ids[0]), at) }
    }

    // MARK: Styles

    /// The style shared by everything selected, or of the next letters.
    public var activeStyle: Style {
        guard let f = currentField else { return .plain }
        if f.start == f.end { return nextStyle ?? styleBefore(runs(f.spot), f.start) }
        var at = 0
        let inside = runs(f.spot).filter { r in let from = at; at += r.text.utf16.count; return from < f.end && at > f.start }.map(\.style)
        return Style(bold: inside.allSatisfy(\.bold), italic: inside.allSatisfy(\.italic), underline: inside.allSatisfy(\.underline), strike: inside.allSatisfy(\.strike), code: inside.allSatisfy(\.code),
                     textColor: inside.first?.textColor, backgroundColor: inside.first?.backgroundColor, link: inside.lazy.compactMap(\.link).first)
    }

    public func style(_ change: StyleChange) {
        guard let f = currentField else { return }
        if f.start != f.end {
            edit { $0.format(blockId: f.spot.blockId, cell: f.spot.cell, start: UInt32(f.start), end: UInt32(f.end), change: change) }
            f.view?.render()
            return
        }
        var s = activeStyle
        switch change {
        case .bold(let on): s.bold = on
        case .italic(let on): s.italic = on
        case .underline(let on): s.underline = on
        case .strike(let on): s.strike = on
        case .code(let on): s.code = on
        case .textColor(let c): s.textColor = c
        case .backgroundColor(let c): s.backgroundColor = c
        case .link(let href): s.link = href
        }
        nextStyle = s
        f.view?.render()
    }

    /// The link or page mention touching the caret.
    public var linkAtCaret: Run? {
        guard let f = currentField, f.start == f.end else { return nil }
        var at = 0
        for r in runs(f.spot) {
            let from = at
            at += r.text.utf16.count
            var isPage = false
            if case .page = r.embed { isPage = true }
            if (from...at).contains(f.start), r.style.link != nil || isPage { return r }
        }
        return nil
    }

    /// The whole link around the caret, or what is selected.
    public func linkRange() -> (Int, Int)? {
        guard let f = currentField else { return nil }
        if f.start != f.end { return (f.start, f.end) }
        var at = 0
        for r in runs(f.spot) {
            let from = at
            at += r.text.utf16.count
            if r.style.link != nil, (from...at).contains(f.start) { return (from, at) }
        }
        return nil
    }

    public func undo() { edit { $0.undo() } }
    public func redo() { edit { $0.redo() } }

    /// Starts writing at the end of the page.
    public func writeAtEnd() {
        guard canEdit else { return }
        let last = blocks.last { $0.depth == 0 }
        if let last, last.kind == "paragraph", last.runs.isEmpty, !last.hasChildren { placeCaret(Spot(last.id), 0) }
        else if let id = edit({ $0.insertAfter(blockId: last?.id, kind: "paragraph", props: [:]) }) { placeCaret(Spot(id), 0) }
    }

    public func writeAtStart(_ text: String = "") {
        guard canEdit else { return }
        let first = blocks.first.flatMap { $0.kind == "paragraph" && $0.runs.isEmpty ? $0.id : nil }
        guard let id = first ?? edit({ $0.insertAfter(blockId: nil, kind: "paragraph", props: [:]) }) else { return }
        if !text.isEmpty { edit { $0.replaceText(blockId: id, cell: nil, start: 0, end: 0, text: text, style: .plain) } }
        placeCaret(Spot(id), 0)
    }

    // MARK: Words

    /// The picked blocks as text, for copying elsewhere.
    public func asText(_ ids: Set<String>) -> String {
        blocks.filter { ids.contains($0.id) }.map { b in
            let lead: String
            switch b.kind {
            case "bulletListItem", "toggleListItem": lead = "- "
            case "numberedListItem": lead = "\(b.number ?? 1). "
            case "checkListItem": lead = b.isChecked ? "[x] " : "[ ] "
            case "heading": lead = String(repeating: "#", count: b.level) + " "
            case "quote": lead = "> "
            case "divider": lead = "---"
            default: lead = ""
            }
            let body = b.table.map { $0.map { $0.map { $0.runs.map(runText).joined() }.joined(separator: "\t") }.joined(separator: "\n") } ?? b.runs.map(runText).joined()
            return String(repeating: "  ", count: Int(b.depth)) + lead + body
        }.joined(separator: "\n")
    }

    /// A run as read: a mention written out.
    public func runText(_ run: Run) -> String {
        switch run.embed {
        case .user(let id): return "@" + (store.state.people[id] ?? "Someone")
        case .page(let id): return store.state.page(id)?.shownTitle ?? "Page"
        case .date(let date): return "@" + dateWords(date)
        case nil: return run.text
        }
    }
}

public func dateWords(_ date: String, today: Day = Day(Date(), .current)) -> String {
    guard let day = Day(String(date.prefix(10))) else { return date }
    switch day.number - today.number {
    case 0: return "Today"
    case 1: return "Tomorrow"
    case -1: return "Yesterday"
    default: return formatDay(day)
    }
}
