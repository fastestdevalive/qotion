import SwiftUI
import UIKit
import QotionCore

// MARK: What can be inserted

struct Insertable: Identifiable {
    let label: String, icon: Icon, words: String
    let run: @MainActor () -> Void
    var id: String { label }
}

private func level(_ n: Int64, _ toggle: Bool = false) -> [String: PropValue] { ["level": .number(value: n), "isToggleable": .flag(value: toggle)] }
let KINDS: [(label: String, kind: String, props: [String: PropValue])] = [
    ("Text", "paragraph", [:]), ("To-do list", "checkListItem", [:]), ("Heading 1", "heading", level(1)), ("Heading 2", "heading", level(2)), ("Heading 3", "heading", level(3)),
    ("Bulleted list", "bulletListItem", [:]), ("Numbered list", "numberedListItem", [:]), ("Toggle list", "toggleListItem", [:]), ("Quote", "quote", [:]), ("Callout", "callout", [:]), ("Code", "codeBlock", [:]),
    ("Toggle heading 1", "heading", level(1, true)), ("Toggle heading 2", "heading", level(2, true)), ("Toggle heading 3", "heading", level(3, true)),
]
func kindIcon(_ kind: String, _ label: String) -> Icon {
    switch kind {
    case "checkListItem": return .checkbox
    case "bulletListItem", "numberedListItem": return .list
    case "toggleListItem": return .chevronRight
    case "quote": return .comment
    case "callout": return .bell
    case "codeBlock": return .expand
    case "heading": return label.hasPrefix("Toggle") ? .chevronRight : .hash
    default: return .lines
    }
}

@MainActor
func insertables(_ editor: EditorState, onImage: @escaping () -> Void, onFile: @escaping () -> Void, onLinkDatabase: @escaping () -> Void) -> [Insertable] {
    let store = editor.store, pageId = editor.session.pageId
    func database(_ type: ViewType) -> Insertable {
        Insertable(label: "\(type.label) view", icon: icon(of: type), words: "database inline \(type.rawValue)") {
            guard let id = editor.insert("databaseView") else { return }
            editor.uploading.insert(id)
            store.run {
                defer { editor.uploading.remove(id) }
                do {
                    let (made, view) = try await store.createInlineDatabase(pageId, type)
                    editor.edit { _ = $0.setProp(blockId: id, key: "databaseId", value: .text(value: made)); _ = $0.setProp(blockId: id, key: "viewId", value: .text(value: view)) }
                } catch { editor.edit { $0.delete(blockIds: [id]) }; throw error }
            }
        }
    }
    var out = KINDS.map { k in Insertable(label: k.label, icon: kindIcon(k.kind, k.label), words: k.kind) { editor.insert(k.kind, k.props) } }
    out.insert(Insertable(label: "Page", icon: .page, words: "subpage new") {
        store.run {
            guard let team = store.state.page(pageId)?.teamId ?? store.state.teams.first?.id else { return }
            let page = try await store.createPage(team, parent: pageId)
            editor.mention(.page(pageId: page.id))
        }
    }, at: 1)
    out += [
        Insertable(label: "Divider", icon: .menu, words: "line rule") { editor.insert("divider") }, Insertable(label: "Table", icon: .table, words: "simple") { editor.insert("table") },
        Insertable(label: "Image", icon: .page, words: "photo picture media", run: onImage), Insertable(label: "File", icon: .paperclip, words: "upload media", run: onFile),
        database(.table), database(.board), database(.list), database(.calendar), Insertable(label: "Linked view of data source", icon: .arrowUpRight, words: "database linked", run: onLinkDatabase),
    ]
    return out
}

// MARK: The bar over the keyboard

struct EditorBar: View {
    @ObservedObject var editor: EditorState
    @ObservedObject var session: PageSession
    @Binding var sheet: PageSheet?
    @EnvironmentObject private var nav: Navigator

    var body: some View {
        let style = editor.activeStyle, block = editor.current, field = editor.currentField
        let selecting = field.map { $0.start != $0.end } == true
        VStack(spacing: 0) {
            if let run = editor.linkAtCaret {
                HStack(spacing: 8) {
                    Chip(run.embed != nil ? "Open \(editor.runText(run))" : "Open link", true, icon: .arrowUpRight) { nav.open(run, editor.store) }
                    if run.style.link != nil { Chip("Edit link") { sheet = .link } }
                    Spacer()
                }.padding(.horizontal, 12).padding(.vertical, 5)
            }
            Rule()
            HStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 0) {
                        if selecting { styles(style, true) }
                        bar(.plus, "Insert block") { sheet = .insert }
                        if block?.hasText == true { bar("Aa", "Turn into") { sheet = .turn } }
                        bar(.at, "Mention") { let before = field.flatMap { f in f.start == 0 ? nil : f.text.utf16[f.text.utf16.index(f.text.utf16.startIndex, offsetBy: f.start - 1)] }; editor.type(before == nil || before == 32 ? "@" : " @") }
                        if !selecting {
                            if editor.focused?.cell == nil, let block {
                                bar(.doubleLeft, "Outdent", enabled: block.depth > 0) { editor.edit { _ = $0.outdent(blockId: block.id) } }
                                bar(.doubleRight, "Indent") { editor.edit { _ = $0.indent(blockId: block.id) } }
                            }
                            styles(style, false)
                        }
                        bar(.undo, "Undo", enabled: session.state.canUndo) { editor.undo() }
                        bar(.redo, "Redo", enabled: session.state.canRedo) { editor.redo() }
                        if let block {
                            bar(.arrowUp, "Move up") { editor.edit { _ = $0.moveByOne(blockId: block.id, down: false) } }
                            bar(.arrowDown, "Move down") { editor.edit { _ = $0.moveByOne(blockId: block.id, down: true) } }
                            bar(.comment, "Comment") { sheet = .comments(block.id) }
                            bar(.more, "Block menu") { sheet = .block(block.id) }
                        }
                    }
                }
                Color.border.frame(width: 1, height: 24)
                bar(.chevronDown, "Hide keyboard") { hideKeyboard() }
            }.frame(height: 46)
        }.background(Color.bg.ignoresSafeArea(edges: .bottom))
    }

    @ViewBuilder private func styles(_ s: Style, _ selecting: Bool) -> some View {
        bar("B", "Bold", s.bold, .bold) { editor.style(.bold(on: !s.bold)) }
        bar("I", "Italic", s.italic, look: { $0.italic() }) { editor.style(.italic(on: !s.italic)) }
        bar("U", "Underline", s.underline, look: { $0.underline() }) { editor.style(.underline(on: !s.underline)) }
        bar("S", "Strikethrough", s.strike, look: { $0.strikethrough() }) { editor.style(.strike(on: !s.strike)) }
        bar("<>", "Code", s.code) { editor.style(.code(on: !s.code)) }
        if selecting { bar(.link, "Link", s.link != nil) { sheet = .link } }
        bar("A", "Color", s.textColor != nil || s.backgroundColor != nil) { sheet = .color }
    }

    private func bar(_ icon: Icon, _ label: String, _ on: Bool = false, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) { Glyph(icon, size: 20, color: !enabled ? .text3.opacity(0.3) : on ? .link : .text).frame(width: 44, height: 40).background(on ? Color.hover : Color.clear).clipShape(RoundedRectangle(cornerRadius: 6)).contentShape(Rectangle()) }
            .buttonStyle(.plain).disabled(!enabled).accessibilityLabel(label)
    }
    private func bar(_ text: String, _ label: String, _ on: Bool = false, _ weight: Font.Weight = .medium, look: (Text) -> Text = { $0 }, action: @escaping () -> Void) -> some View {
        Button(action: action) { look(Text(text)).font(.system(size: 17, weight: weight)).foregroundColor(on ? .link : .text).frame(width: 44, height: 40).background(on ? Color.hover : Color.clear).clipShape(RoundedRectangle(cornerRadius: 6)).contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityLabel(label).accessibilityAddTraits(on ? .isSelected : [])
    }
}

struct PickedBar: View {
    let editor: EditorState, picked: Set<String>
    var body: some View {
        VStack(spacing: 0) {
            Rule()
            HStack(spacing: 2) {
                T(picked.isEmpty ? "Tap blocks to select" : "\(picked.count) selected", 15, .text2)
                Spacer()
                if !picked.isEmpty {
                    IconButton(.copy, "Copy") { UIPasteboard.general.string = editor.asText(picked); editor.picked = nil; editor.store.say("Copied") }
                    IconButton(.trash, "Delete", color: .danger) { editor.picked = nil; editor.edit { $0.endUndoStep(); $0.delete(blockIds: Array(picked)) }; editor.store.say("Deleted", "Undo") { editor.undo() } }
                }
                Chip("Done", true) { editor.picked = nil }
            }.padding(.horizontal, 12).frame(height: 54)
        }.background(Color.bg.ignoresSafeArea(edges: .bottom))
    }
}

/// What fits the typed `/` or `@`, over the keyboard.
struct Suggestions: View {
    let editor: EditorState, s: Suggesting, items: [Insertable]
    var body: some View {
        let words = s.query.trimmed, state = editor.store.state
        VStack(spacing: 0) {
            Rule()
            ScrollView {
                LazyVStack(spacing: 0) {
                    if s.sign == "/" { ForEach(items.filter { $0.label.matches(words) || $0.words.matches(words) }) { i in line(i.label, action: i.run) { Glyph(i.icon) } } } else {
                        ForEach([("Today", 0), ("Tomorrow", 1), ("Yesterday", -1)].filter { words.isEmpty || $0.0.lowercased().hasPrefix(words.lowercased()) }, id: \.0) { name, away in
                            line(name) { editor.mention(.date(date: Day(Date(), .current).adding(days: away).description)) } lead: { Glyph(.calendar) }
                        }
                        ForEach(state.members.filter { $0.name.matches(words) }.prefix(8)) { m in line(m.name) { editor.mention(.user(userId: m.userId)) } lead: { Avatar(m.name, 22, seed: m.userId) } }
                        ForEach(state.pages.filter { !$0.isTemplate && $0.id != editor.session.pageId && $0.title.matches(words) }.sorted { $0.updatedAt > $1.updatedAt }.prefix(12)) { p in
                            line(p.shownTitle) { editor.mention(.page(pageId: p.id)) } lead: { PageIcon(p.icon, 20, database: state.databaseIds.contains(p.id)) }
                        }
                    }
                }
            }.frame(maxHeight: 210).fixedSize(horizontal: false, vertical: false)
        }.background(Color.raised)
    }
    private func line<Lead: View>(_ label: String, action: @escaping @MainActor () -> Void, @ViewBuilder lead: () -> Lead) -> some View {
        Button(action: action) { HStack(spacing: 12) { lead(); T(label, 15, lines: 1); Spacer(minLength: 0) }.padding(.horizontal, 16).frame(minHeight: 44) }.buttonStyle(RowButton())
    }
}

// MARK: The editor's sheets

struct EditorSheet: View {
    @Binding var sheet: PageSheet?
    let shown: PageSheet, editor: EditorState
    let onImage: () -> Void, onFile: () -> Void, onReplace: (String, PickKind) -> Void
    /// The spot the caret was in when the sheet opened; the sheet takes the keyboard away.
    @State private var at: (spot: Spot, from: Int, to: Int)?
    @State private var asked = false
    @State private var part: Part?
    private enum Part { case turn, color, caption }

    private func close() { sheet = nil }
    /// Puts the caret back where it was, and then changes the page.
    private func back(_ work: @escaping @MainActor () -> Void) {
        let place = at
        close()
        later(0.45) { if let place { editor.placeCaret(place.spot, place.from, place.to) }; work() }
    }

    var body: some View {
        content.onAppear { if !asked { asked = true; if let spot = editor.focused, let f = editor.currentField { at = (spot, f.start, f.end) } else { at = editor.left } } }
    }

    @ViewBuilder private var content: some View {
        switch shown {
        case .insert:
            Sheet("Insert") { ForEach(insertables(editor, onImage: onImage, onFile: onFile, onLinkDatabase: { sheet = .linkDatabase })) { i in MenuRow(i.label, i.icon) { if i.label.hasPrefix("Linked") { i.run() } else { back(i.run) } } } }
        case .linkDatabase:
            DatabasePicker(store: editor.store, title: "Show a database") { c in
                back {
                    guard let id = editor.insert("databaseView") else { return }
                    let store = editor.store
                    Task {
                        let made: DbView? = await store.attempt {
                            guard let bundle = CollectionBundle(try await store.api.get("\(store.base)/collections/\(c.id)")),
                                  let view = try await store.api.post("\(store.base)/collections/\(c.id)/views", ["name": "Table", "type": "table", "hostPageId": .string(editor.session.pageId), "config": ["visible": .strings(bundle.properties.map(\.def.id))]])["view"].flatMap(DbView.init) else { throw ApiError("UNREADABLE", "This database couldn't be shown.") }
                            return view
                        }
                        guard let made else { editor.edit { $0.delete(blockIds: [id]) }; return }
                        editor.edit { _ = $0.setProp(blockId: id, key: "databaseId", value: .text(value: c.id)); _ = $0.setProp(blockId: id, key: "viewId", value: .text(value: made.id)) }
                    }
                }
            }
        case .turn: turn(editor.find(at?.spot.blockId ?? editor.focused?.blockId))
        case .color: ColorSheet(title: "Color", text: editor.activeStyle.textColor, back: editor.activeStyle.backgroundColor) { isText, color in back { editor.style(isText ? .textColor(color: color) : .backgroundColor(color: color)) } }
        case .link:
            Prompt("Link", editor.linkAtCaret?.style.link ?? editor.activeStyle.link ?? "", "Save", hint: "https://", keyboard: .URL, plain: true, allowEmpty: true) { url in
                back {
                    if let (from, to) = editor.linkRange(), let f = editor.currentField { editor.placeCaret(f.spot, from, to) }
                    editor.style(.link(href: url.isEmpty ? nil : url.contains("://") || url.hasPrefix("mailto:") || url.hasPrefix("/") ? url : "https://" + url))
                }
            }
        case .calloutIcon(let id): EmojiSheet(canRemove: true) { emoji in close(); editor.edit { $0.setProp(blockId: id, key: "icon", value: .text(value: emoji ?? "")) } }
        case .language(let id):
            Sheet("Code language") { ForEach(LANGUAGES, id: \.self) { l in MenuRow(l.capitalized, checked: editor.find(id)?.props["language"] == l) { close(); editor.edit { $0.setProp(blockId: id, key: "language", value: .text(value: l)) } } } }
        case .block(let id): if let block = editor.find(id) { menu(block) } else { Empty("This block was deleted.") }
        default: EmptyView()
        }
    }

    private func turn(_ block: Block?) -> some View {
        Sheet("Turn into") {
            ForEach(KINDS, id: \.label) { k in
                MenuRow(k.label, kindIcon(k.kind, k.label), checked: block.map { b in b.kind == k.kind && (k.kind != "heading" || (k.props["level"] == .number(value: Int64(b.level)) && k.props["isToggleable"] == .flag(value: b.isToggle))) } == true) {
                    back { if let block { editor.turnInto([block.id], k.kind, k.props) } }
                }
            }
        }
    }

    @ViewBuilder private func menu(_ block: Block) -> some View {
        switch part {
        case .turn: turn(block)
        case .color:
            ColorSheet(title: "Block color", text: block.props["textColor"].flatMap { $0 == "default" ? nil : $0 }, back: block.props["backgroundColor"].flatMap { $0 == "default" ? nil : $0 }) { isText, color in
                close()
                editor.edit { $0.setProp(blockId: block.id, key: isText ? "textColor" : "backgroundColor", value: .text(value: color ?? "default")) }
            }
        case .caption: Prompt("Caption", block.props["caption"] ?? "", "Save", allowEmpty: true) { text in close(); editor.edit { $0.setProp(blockId: block.id, key: "caption", value: .text(value: text)) } }
        case nil:
            Sheet("Block") {
                if editor.canEdit {
                    if block.hasText { MenuRow("Turn into", .reset) { part = .turn }; MenuRow("Color", .sun) { part = .color } }
                    if block.kind == "image" || block.kind == "file" { MenuRow("Replace", .import) { close(); onReplace(block.id, block.kind == "image" ? .photo : .file) }; MenuRow("Caption", .lines) { part = .caption } }
                    MenuRow("Duplicate", .copy) { close(); editor.edit { $0.duplicate(blockId: block.id) } }
                    MenuRow("Move up", .arrowUp) { editor.edit { _ = $0.moveByOne(blockId: block.id, down: false) } }
                    MenuRow("Move down", .arrowDown) { editor.edit { _ = $0.moveByOne(blockId: block.id, down: true) } }
                    MenuRow("Select blocks", .checkbox) { close(); hideKeyboard(); editor.picked = [block.id] }
                }
                MenuRow("Comment", .comment) { sheet = .comments(block.id) }
                MenuRow("Copy link to block", .link) { close(); UIPasteboard.general.string = editor.store.webLink(editor.session.pageId) + "#" + block.id; editor.store.say("Link copied") }
                if editor.canEdit { MenuRow("Delete", .trash, danger: true) { close(); editor.edit { $0.endUndoStep(); $0.delete(blockIds: [block.id]) }; editor.store.say("Deleted", "Undo") { editor.undo() } } }
            }
        }
    }
}

private let LANGUAGES = ["text", "bash", "c", "cpp", "csharp", "css", "diff", "go", "graphql", "html", "java", "javascript", "json", "kotlin", "markdown", "php", "powershell", "python", "ruby", "rust", "sql", "swift", "typescript", "xml", "yaml"]

private struct ColorSheet: View {
    let title: String, text: String?, back: String?
    let onPick: (Bool, String?) -> Void
    var body: some View {
        Sheet(title) {
            ForEach([true, false], id: \.self) { isText in
                Heading(isText ? "Text" : "Background")
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 5), spacing: 10) {
                    ForEach(["default"] + INK_NAMES, id: \.self) { name in
                        let on = ((isText ? text : back) ?? "default") == name
                        Button { onPick(isText, name == "default" ? nil : name) } label: {
                            T("A", 18, isText ? inkText(name) ?? .text : .text, .medium).frame(maxWidth: .infinity).frame(height: 44).background(isText ? .hover : inkBack(name) ?? .hover).clipShape(RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(on ? Color.link : Color.clear, lineWidth: 2))
                        }.buttonStyle(.plain).accessibilityLabel(name.capitalized).accessibilityAddTraits(on ? .isSelected : [])
                    }
                }.padding(.horizontal, 20)
            }
        }
    }
}

struct EmojiSheet: View {
    let canRemove: Bool
    let onPick: (String?) -> Void
    @State private var text = ""
    var body: some View {
        let words = text.trimmed.lowercased()
        Sheet("Icon", full: true, scroll: false, action: { if canRemove { Chip("Remove") { onPick(nil) } } }) {
            Field($text, "Search emoji", icon: .search).padding(.horizontal, 16).padding(.vertical, 6)
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 48), spacing: 0)], spacing: 0) {
                    ForEach(words.isEmpty ? EMOJI : EMOJI.filter { $0.words.contains(words) }, id: \.emoji) { e in Button { onPick(e.emoji) } label: { Text(e.emoji).font(.system(size: 29)).frame(width: 48, height: 48) }.buttonStyle(.plain).accessibilityLabel(e.words) }
                }.padding(.horizontal, 10)
            }
        }
    }
}

struct CoverSheet: View {
    let has: Bool
    let onPhoto: () -> Void, onPick: (JSON?) -> Void
    var body: some View {
        Sheet("Cover", action: { if has { Chip("Remove") { onPick(nil) } } }) {
            MenuRow("Choose a photo", .import, action: onPhoto)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 12), count: 3), spacing: 12) {
                ForEach(COVERS, id: \.id) { c in Button { onPick(["v": 1, "kind": "gallery", "id": .string(c.id)]) } label: { GalleryCover(id: c.id).frame(height: 64).clipShape(RoundedRectangle(cornerRadius: 8)) }.buttonStyle(.plain).accessibilityLabel(c.id.capitalized) }
            }.padding(.horizontal, 20)
        }
    }
}
