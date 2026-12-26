import SwiftUI
import UIKit
import QotionCore

/// What a block's tap or menu asks the page screen to do.
@MainActor
struct BlockActions {
    let open: (Run) -> Void, menu: (Block) -> Void, icon: (Block) -> Void, language: (Block) -> Void, comments: (String) -> Void, file: (Block) -> Void
}

/// Everything that decides how one block looks, so that a row is drawn again only when that changes.
struct BlockLine: Identifiable, Equatable {
    let block: Block
    var callout: Block?, startsCallout = false, endsCallout = false
    var above: CGFloat = 0
    var small = false, comments = 0, open = false, uploading = false, focused = false, only = false, canEdit = false
    /// Nil when blocks are not being picked.
    var picked: Bool?
    var names: [String] = []
    var id: String { block.id }

    @MainActor
    static func all(_ editor: EditorState, small: Bool, comments: [String: Int]) -> [BlockLine] {
        let blocks = editor.visible
        return blocks.enumerated().map { i, b in
            var line = BlockLine(block: b)
            line.callout = editor.callout(of: b)
            line.startsCallout = line.callout?.id == b.id
            line.endsCallout = line.callout != nil && (i + 1 == blocks.count || editor.callout(of: blocks[i + 1])?.id != line.callout?.id)
            line.above = b.kind == "heading" && i > 0 ? [22, 16, 12][min(max(b.level, 1), 3) - 1] : line.startsCallout ? 5 : 0
            line.small = small; line.comments = comments[b.id] ?? 0; line.open = editor.open[b.id] == true; line.uploading = editor.uploading.contains(b.id)
            line.focused = editor.focused?.blockId == b.id; line.only = editor.blocks.count == 1; line.canEdit = editor.canEdit
            line.picked = editor.picked.map { $0.contains(b.id) }
            line.names = (b.runs + (b.table ?? []).flatMap { $0.flatMap(\.runs) }).filter { $0.embed != nil }.map(editor.runText)
            return line
        }
    }
}

struct BlockRow: View, Equatable {
    let editor: EditorState, line: BlockLine, actions: BlockActions
    nonisolated static func == (a: BlockRow, b: BlockRow) -> Bool { a.line == b.line && a.editor === b.editor }

    private var block: Block { line.block }

    var body: some View {
        let base = Int(line.callout?.depth ?? 0)
        let wide = block.kind == "databaseView"
        content
            .padding(.leading, CGFloat(Int(block.depth) - base) * 24)
            .modifier(CalloutBox(line: line))
            .padding(.leading, CGFloat(base) * 24)
            .padding(.horizontal, wide ? 0 : 20)
            .background(line.picked == true ? Color.link.opacity(0.16) : Color.clear)
            .overlay { if line.picked != nil { Color.clear.contentShape(Rectangle()).onTapGesture { flip() }.accessibilityLabel("Select block").accessibilityAddTraits(line.picked == true ? [.isButton, .isSelected] : .isButton) } }
            .padding(.top, line.above)
            .frame(maxWidth: wide ? .infinity : 760).frame(maxWidth: .infinity)
    }

    private func flip() { if editor.picked?.contains(block.id) == true { editor.picked?.remove(block.id) } else { editor.picked?.insert(block.id) } }

    private var content: some View {
        let look = TextLook.of(block, small: line.small)
        let ink = inkText(block.props["textColor"]) ?? .text
        return HStack(alignment: .top, spacing: 0) {
            lead(look, ink)
            main(look).background(block.kind == "callout" ? Color.clear : inkBack(block.props["backgroundColor"]) ?? Color.clear).frame(maxWidth: .infinity, alignment: .leading)
            if line.comments > 0 {
                Button { actions.comments(block.id) } label: { HStack(spacing: 2) { Glyph(.comment, size: 16, color: .text3); T("\(line.comments)", 12, .text3) }.padding(.horizontal, 4).padding(.vertical, 5) }
                    .buttonStyle(.plain).accessibilityLabel("\(line.comments) comments")
            }
        }
    }

    @ViewBuilder private func lead(_ look: TextLook, _ ink: Color) -> some View {
        let height = look.lineHeight + 6
        switch block.kind {
        case "bulletListItem": T(["•", "◦", "▪"][Int(block.depth) % 3], 18, ink).frame(width: 26, height: height)
        case "numberedListItem": T("\(block.number ?? 1).", look.size, ink, lines: 1).fixedSize().frame(minWidth: 26, minHeight: height, maxHeight: height)
        case "checkListItem":
            Button { let on = block.isChecked; editor.edit { $0.setProp(blockId: block.id, key: "checked", value: .flag(value: !on)) } } label: { Tick(on: block.isChecked, size: 18).frame(width: 28, height: height, alignment: .leading).contentShape(Rectangle()) }
                .buttonStyle(.plain).disabled(!line.canEdit).accessibilityLabel("Done").accessibilityValue(block.isChecked ? "On" : "Off")
        case "quote": ink.frame(width: 3).padding(.vertical, 3).padding(.trailing, 14)
        case "callout":
            if let icon = block.props["icon"], !icon.isEmpty {
                Button { actions.icon(block) } label: { Text(icon).font(.system(size: 18)).frame(width: 26, height: height) }.buttonStyle(.plain).disabled(!line.canEdit).padding(.trailing, 6).accessibilityLabel("Change icon")
            }
        default:
            if block.isToggle { Button { editor.open[block.id] = !line.open } label: { Glyph(line.open ? .chevronDown : .chevronRight, size: 18, color: ink).frame(width: 26, height: height, alignment: .leading).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(line.open ? "Close" : "Open") }
        }
    }

    @ViewBuilder private func main(_ look: TextLook) -> some View {
        switch block.kind {
        case "codeBlock":
            VStack(alignment: .leading, spacing: 6) {
                Button { actions.language(block) } label: { T((block.props["language"] ?? "text").capitalized, 12, .text3) }.buttonStyle(.plain).disabled(!line.canEdit)
                text(Spot(block.id), block.runs, look, "Code")
            }.padding(14).background(Color.sidebar).clipShape(RoundedRectangle(cornerRadius: 6)).padding(.vertical, 4)
        case "divider": Button { actions.menu(block) } label: { Rule().padding(.vertical, 12).contentShape(Rectangle()) }.buttonStyle(.plain).disabled(!line.canEdit).accessibilityLabel("Divider")
        case "image": ImageBlock(editor: editor, line: line, actions: actions)
        case "file": card(.paperclip, block.props["name"].flatMap { $0.isEmpty ? nil : $0 } ?? "Add a file")
        case "table": TableBlock(editor: editor, line: line, actions: actions)
        case "databaseView":
            if line.uploading { Busy() } else if let id = block.props["databaseId"], !id.isEmpty {
                EmbeddedDatabase(store: editor.store, id: id, viewId: block.props["viewId"].flatMap { $0.isEmpty ? nil : $0 }, canEdit: line.canEdit).id(id + (block.props["viewId"] ?? "")).padding(.vertical, 4)
            } else { T("This database isn't set up yet.", 14, .text3).padding(.horizontal, 20) }
        case _ where block.hasText: text(Spot(block.id), block.runs, look, line.only && block.kind == "paragraph" ? "Tap here to start writing" : hint)
        default: T("This block can't be shown in the app yet.", 14, .text3).padding(.vertical, 8)
        }
    }

    private func card(_ icon: Icon, _ label: String) -> some View {
        Button { actions.file(block) } label: { HStack(spacing: 12) { Glyph(icon, color: .text3); T(label, 15, .text2, lines: 1); Spacer(minLength: 0) }.padding(14).background(Color.sidebar).clipShape(RoundedRectangle(cornerRadius: 6)) }
            .buttonStyle(.plain).padding(.vertical, 4).contextMenu { Button("Block menu") { actions.menu(block) } }
    }

    private func text(_ spot: Spot, _ runs: [Run], _ look: TextLook, _ hint: String) -> some View {
        SpotText(editor: editor, spot: spot, runs: runs, look: look, label: hint, mode: "\(line.canEdit)\(line.picked == nil)\(line.names)", onOpen: actions.open)
            .background(alignment: .topLeading) { if runs.isEmpty && (line.focused || look.mono || !hint.hasPrefix("Write")) { T(hint, look.size, .text3.opacity(0.7), look.weight == .semibold ? .semibold : .regular, lines: 1).frame(height: look.lineHeight).allowsHitTesting(false).accessibilityHidden(true) } }
            .padding(.vertical, 3)
    }

    private var hint: String {
        switch block.kind {
        case "heading": return block.isToggle ? "Toggle heading \(block.level)" : "Heading \(block.level)"
        case "bulletListItem", "numberedListItem": return "List"
        case "checkListItem": return "To-do"
        case "toggleListItem": return "Toggle"
        case "quote": return "Empty quote"
        case "callout": return "Type something"
        default: return "Write, or type / for blocks"
        }
    }
}

/// The coloured box behind a callout and everything in it.
private struct CalloutBox: ViewModifier {
    let line: BlockLine
    func body(content: Content) -> some View {
        if let callout = line.callout {
            let shape = Ends(top: line.startsCallout, bottom: line.endsCallout)
            content.padding(.horizontal, 12).padding(.top, line.startsCallout ? 8 : 0).padding(.bottom, line.endsCallout ? 8 : 0)
                .background(shape.fill(inkBack(callout.props["backgroundColor"].flatMap { $0 == "default" ? nil : $0 } ?? "gray") ?? .hover))
        } else { content }
    }
}

/// A box with round corners at its ends only.
private struct Ends: Shape {
    let top: Bool, bottom: Bool
    func path(in rect: CGRect) -> Path {
        var corners: UIRectCorner = []
        if top { corners.formUnion([.topLeft, .topRight]) }
        if bottom { corners.formUnion([.bottomLeft, .bottomRight]) }
        return Path(UIBezierPath(roundedRect: rect, byRoundingCorners: corners, cornerRadii: CGSize(width: 8, height: 8)).cgPath)
    }
}

struct Tick: View {
    let on: Bool, size: CGFloat
    var body: some View {
        RoundedRectangle(cornerRadius: 3).fill(on ? Color.link : Color.clear).overlay(RoundedRectangle(cornerRadius: 3).strokeBorder(on ? Color.link : Color.text2, lineWidth: 1.5))
            .overlay { if on { Glyph(.check, size: size * 0.75, color: .white) } }.frame(width: size, height: size)
    }
}

private struct ImageBlock: View {
    let editor: EditorState, line: BlockLine, actions: BlockActions
    var body: some View {
        let props = line.block.props, url = props["url"] ?? ""
        VStack(alignment: .leading, spacing: 4) {
            if line.uploading { HStack(spacing: 12) { ProgressView(); T("Uploading", 15, .text2); Spacer() }.padding(16).background(Color.sidebar).clipShape(RoundedRectangle(cornerRadius: 6)) } else {
                Button { actions.file(line.block) } label: {
                    if url.isEmpty { HStack(spacing: 12) { Glyph(.page, color: .text3); T("Add an image", 15, .text2); Spacer() }.padding(14).background(Color.sidebar).clipShape(RoundedRectangle(cornerRadius: 6)) } else { RemoteImage(store: editor.store, url: url, fill: false).clipShape(RoundedRectangle(cornerRadius: 4)) }
                }.buttonStyle(.plain).accessibilityLabel(url.isEmpty ? "Add an image" : "Image \(props["name"] ?? "")")
                    .contextMenu { Button("Block menu") { actions.menu(line.block) } }
            }
            if let caption = props["caption"], !caption.isEmpty { T(caption, 13, .text2) }
        }.padding(.vertical, 4)
    }
}

private struct TableBlock: View {
    let editor: EditorState, line: BlockLine, actions: BlockActions
    var body: some View {
        let block = line.block, rows = block.table ?? [], columns = rows.map(\.count).max() ?? 0
        VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(spacing: 0) {
                    ForEach(rows.indices, id: \.self) { r in
                        HStack(alignment: .top, spacing: 0) {
                            ForEach(rows[r].indices, id: \.self) { c in
                                let cell = rows[r][c]
                                SpotText(editor: editor, spot: Spot(block.id, CellRef(row: UInt32(r), column: UInt32(c))), runs: cell.runs, look: TextLook(size: 15, weight: cell.header ? .medium : .regular), label: "Row \(r + 1), column \(c + 1)", mode: "\(line.canEdit)\(line.picked == nil)\(line.names)", onOpen: actions.open)
                                    .padding(.horizontal, 9).padding(.vertical, 7).frame(width: 150).frame(maxHeight: .infinity, alignment: .top)
                                    .background(cell.header ? Color.sidebar : Color.clear).overlay(alignment: .trailing) { Color.border.frame(width: 1) }
                            }
                        }.fixedSize(horizontal: false, vertical: true).overlay(alignment: .bottom) { Color.border.frame(height: 1) }
                    }
                }.overlay(alignment: .leading) { Color.border.frame(width: 1) }.overlay(alignment: .top) { Color.border.frame(height: 1) }
            }
            if line.focused && line.canEdit {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        Chip("Row", icon: .plus) { let at = editor.focused?.cell?.row ?? UInt32(rows.count - 1); editor.edit { $0.insertRow(blockId: block.id, at: at + 1) } }
                        Chip("Column", icon: .plus) { let at = editor.focused?.cell?.column ?? UInt32(columns - 1); editor.edit { $0.insertColumn(blockId: block.id, at: at + 1) } }
                        if rows.count > 1 { Chip("Delete row") { if let at = editor.focused?.cell { editor.edit { $0.deleteRow(blockId: block.id, at: at.row) } } } }
                        if columns > 1 { Chip("Delete column") { if let at = editor.focused?.cell { editor.edit { $0.deleteColumn(blockId: block.id, at: at.column) } } } }
                    }
                }
            }
        }.padding(.vertical, 6)
    }
}
