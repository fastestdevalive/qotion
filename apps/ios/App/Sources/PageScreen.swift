import SwiftUI
import UIKit
import QuickLook
import QotionCore

/// An open page: what the server says about it, its body, and its comments.
@MainActor
final class PageModel: ObservableObject {
    /// The page that was just made here, so its title gets the keyboard.
    static var fresh: String?
    let store: WorkspaceStore, id: String
    @Published var detail: PageDetail?
    @Published var problem: String?
    @Published var threads: [CommentThread] = []
    @Published private(set) var editor: EditorState?

    init(_ store: WorkspaceStore, _ id: String) { self.store = store; self.id = id; load() }

    func load() {
        Task {
            do {
                try await store.readPage(id) { d in
                    problem = nil
                    detail = d
                    if !d.isDatabase, editor == nil {
                        let session = store.openPage(id, editable: d.canEdit)
                        editor = EditorState(session, store)
                        leave = { [store] in store.closePage(session) }
                    }
                }
            } catch {
                let e = error as? ApiError
                problem = e?.status == 403 || e?.status == 404 ? "This page doesn't exist, or you don't have access to it." : e?.message ?? "Something went wrong."
            }
        }
        Task { await loadComments() }
    }

    func loadComments() async { if let t = try? await store.comments(id) { threads = t } }

    private var leave: (@MainActor () -> Void)?
    deinit { if let leave { Task { @MainActor in leave() } } }
}

enum PageSheet {
    case menu, icon, cover, comments(String?), value(PropertyDef), newProperty
    case insert, turn, color, link, linkDatabase, block(String), calloutIcon(String), language(String)
}

struct PageScreen: View {
    let id: String, blockId: String?
    @ObservedObject var store: WorkspaceStore
    @StateObject private var model: PageModel

    init(store: WorkspaceStore, id: String, blockId: String?) { self.store = store; self.id = id; self.blockId = blockId; _model = StateObject(wrappedValue: PageModel(store, id)) }

    /// The page with changes that are newer than the server's answer.
    private var page: Page? {
        guard let live = store.state.page(id) else { return model.detail?.page }
        guard var p = model.detail?.page else { return live }
        p.title = live.title; p.icon = live.icon; p.cover = live.cover; p.smallText = live.smallText; p.fullWidth = live.fullWidth
        return p
    }

    var body: some View {
        Group {
            if let page {
                if page.parentType == "collection", let c = page.collectionId { RowPage(model: model, page: page, blockId: blockId, rows: store.database(c)) }
                else { PageBody(model: model, page: page, blockId: blockId, rows: nil, rowState: nil) }
            } else if let problem = model.problem { Empty(problem, .page, action: "Try again") { model.load() }.frame(maxHeight: .infinity) } else { Busy().frame(maxHeight: .infinity, alignment: .top) }
        }
        .background(Color.bg.ignoresSafeArea())
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.bg, for: .navigationBar)
        .onChange(of: store.commentVersions[id]) { _ in Task { await model.loadComments() } }
        .onChange(of: store.state.online) { if $0, model.problem != nil { model.load() } }
    }
}

/// A page that is a row of a database: its values belong to it too.
private struct RowPage: View {
    @ObservedObject var model: PageModel
    let page: Page, blockId: String?
    @ObservedObject var rows: Database
    var body: some View { PageBody(model: model, page: page, blockId: blockId, rows: rows, rowState: rows.state) }
}

private struct PageBody: View {
    @ObservedObject var model: PageModel
    let page: Page, blockId: String?
    let rows: Database?, rowState: DatabaseState?
    @EnvironmentObject private var nav: Navigator
    @Environment(\.scenePhase) private var phase
    @State private var sheet: PageSheet?
    @State private var picking: PickKind?
    @State private var onPicked: (Picked) -> Void = { _ in }
    @State private var preview: URL?
    @State private var past = false

    private var store: WorkspaceStore { model.store }
    private var id: String { model.id }
    private var canEdit: Bool { model.detail?.canEdit == true }
    private var isDatabase: Bool { model.detail?.isDatabase == true || store.state.databaseIds.contains(id) }
    private var row: Row? { rowState?.row(id) }
    private var title: String { row.flatMap { r in rowState?.title(r) } ?? page.title }
    private var icon: String? { let i = row != nil ? row?.icon ?? page.icon : page.icon; return i?.isEmpty == true ? nil : i }

    private func setTitle(_ text: String) {
        if let rows, let def = rowState?.titleDef { rows.setValue(id, def.id, richText(text)) } else { store.changePage(id, ["title": .string(text)]) }
    }
    private func setIcon(_ emoji: String?) {
        store.changePage(id, ["icon": emoji.map(JSON.string) ?? .null])
        model.detail = model.detail.map { $0.with(icon: emoji) }
    }
    private func setCover(_ cover: JSON?) {
        store.changePage(id, ["cover": cover ?? .null])
        model.detail = model.detail.map { $0.with(cover: cover) }
    }

    var body: some View {
        VStack(spacing: 0) {
            if let editor = model.editor { EditorPart(editor: editor, session: editor.session, comments: Dictionary(grouping: model.threads.filter { $0.blockId != nil }) { $0.blockId! }.mapValues(\.count), page: page, blockId: blockId, actions: actions(editor), head: { head }, sheet: $sheet, onImage: { insertFile(editor, .photo) }, onFile: { insertFile(editor, .file) }) } else {
                note(nil)
                ScrollView {
                    VStack(spacing: 0) {
                        head
                        if isDatabase { DatabasePane(store: store, db: store.database(id), viewId: nil, embedded: false, canEdit: canEdit) } else if model.problem != nil { Empty(model.problem!, .page, action: "Try again") { model.load() } } else { Busy() }
                    }.padding(.bottom, 40)
                }.scrollDismissesKeyboard(.interactively)
            }
        }
        .toolbar { toolbar }
        .panel($sheet) { sheetView($0) }
        .picking($picking) { onPicked($0) }
        .quickLookPreview($preview)
        .onChange(of: phase) { if $0 != .active { model.editor?.session.save() } }
    }

    @ViewBuilder private func note(_ reason: String?) -> some View {
        let text = page.trashedAt != nil || reason == "trashed" ? "This page is in the trash." : reason == "editor-outdated" ? "Update the app to edit this page." : reason == "too-large" ? "This page is too large to edit." : nil
        if let text { PageNote(text: text, onRestore: page.trashedAt == nil ? nil : { store.run { try await store.restorePage(id); model.load() } }) }
    }

    // MARK: The bar at the top

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .navigationBarLeading) { ListToggle() }
        ToolbarItem(placement: .principal) {
            let parent = page.collectionId.flatMap { c in rowState?.collection?.title ?? store.state.page(c)?.title } ?? page.parentPageId.flatMap { store.state.page($0)?.title }
            Button { if let up = page.collectionId ?? page.parentPageId { nav.page(up) } else { nav.home() } } label: {
                T(parent.map { $0.isEmpty ? "New page" : $0 } ?? store.state.teams.first { $0.id == page.teamId }?.shownName ?? "", 14, .text2, lines: 1)
            }.buttonStyle(.plain)
        }
        ToolbarItemGroup(placement: .navigationBarTrailing) {
            if let editor = model.editor { PeersBar(session: editor.session, store: store) }
            Button { sheet = .comments(nil) } label: { HStack(spacing: 2) { Glyph(.comment, size: 21); if !model.threads.isEmpty { T("\(model.threads.count)", 12, .text2) } } }.accessibilityLabel("Comments")
            Button { sheet = .menu } label: { Glyph(.more, size: 21) }.accessibilityLabel("Page menu")
        }
    }

    // MARK: Icon, cover, title and values

    private var head: some View {
        let cover = Cover(page.cover)
        return VStack(alignment: .leading, spacing: 0) {
            if let cover {
                Button { sheet = .cover } label: { CoverView(store: store, cover: cover).frame(maxWidth: .infinity).frame(height: 150).clipped().contentShape(Rectangle()) }.buttonStyle(.plain).disabled(!canEdit).accessibilityLabel("Change cover")
            }
            VStack(alignment: .leading, spacing: 0) {
                if let icon {
                    Button { sheet = .icon } label: { Text(icon).font(.system(size: 58)) }.buttonStyle(.plain).disabled(!canEdit).accessibilityLabel("Change icon").padding(.top, cover == nil ? 14 : -36)
                }
                if canEdit && (icon == nil || cover == nil) {
                    HStack(spacing: 4) {
                        if icon == nil { QuietButton(.sun, "Add icon") { sheet = .icon } }
                        if cover == nil { QuietButton(.page, "Add cover") { sheet = .cover } }
                    }.padding(.leading, -6).padding(.top, 6)
                }
                TitleField(title: title, canEdit: canEdit && page.trashedAt == nil, fresh: PageModel.fresh == id, hint: isDatabase ? "New database" : "New page", onChange: setTitle) { model.editor?.writeAtStart($0) }
                if let rows, let rowState, let row { RowProperties(store: store, db: rows, state: rowState, row: row, canEdit: canEdit, onEdit: { sheet = .value($0) }, onAdd: { sheet = .newProperty }) }
            }.padding(.horizontal, 20).frame(maxWidth: isDatabase ? .infinity : 760, alignment: .leading).frame(maxWidth: .infinity)
        }
    }

    // MARK: Files and links

    private func pick(_ kind: PickKind, _ work: @escaping (Picked) -> Void) { onPicked = work; picking = kind }

    private func pickInto(_ editor: EditorState, _ block: String, _ kind: PickKind) {
        pick(kind) { file in
            editor.uploading.insert(block)
            Task {
                if let made = await store.attempt({ try await store.upload(id, file) }) {
                    editor.edit { _ = $0.setProp(blockId: block, key: "url", value: .text(value: store.fileUrl(made.id))); _ = $0.setProp(blockId: block, key: "name", value: .text(value: made.name)) }
                }
                editor.uploading.remove(block)
            }
        }
    }
    private func insertFile(_ editor: EditorState, _ kind: PickKind) { if let made = editor.insert(kind == .photo ? "image" : "file") { hideKeyboard(); pickInto(editor, made, kind) } }

    private func actions(_ editor: EditorState) -> BlockActions {
        BlockActions(open: { nav.open($0, store) }, menu: { sheet = .block($0.id) }, icon: { sheet = .calloutIcon($0.id) }, language: { sheet = .language($0.id) }, comments: { sheet = .comments($0) }, file: { block in
            let url = block.props["url"] ?? ""
            if url.isEmpty { if editor.canEdit { pickInto(editor, block.id, block.kind == "image" ? .photo : .file) } } else { Task { preview = await store.fetch(url, block.props["name"] ?? "") } }
        })
    }

    // MARK: Sheets

    @ViewBuilder private func sheetView(_ s: PageSheet) -> some View {
        let close = { sheet = nil }
        switch s {
        case .menu:
            PageMenu(store: store, id: id, isRow: page.parentType == "collection", close: close, onOpen: { nav.page($0) }, onTrashed: { nav.back() }) {
                if let editor = model.editor, editor.canEdit {
                    MenuRow("Undo", .reset) { editor.undo() }
                    if !editor.blocks.isEmpty { MenuRow("Select blocks", .checkbox) { close(); hideKeyboard(); editor.picked = [] } }
                    SwitchRow("Small text", page.smallText, .lines) { store.changePage(id, ["smallText": .bool($0)]) }
                }
            }
        case .icon: EmojiSheet(canRemove: icon != nil) { close(); setIcon($0) }
        case .cover:
            CoverSheet(has: page.cover != nil, onPhoto: {
                close()
                later(0.6) { pick(.photo) { file in store.run { let made = try await store.upload(id, file); setCover(["v": 1, "kind": "file", "fileId": .string(made.id), "positionY": 50]) } } }
            }) { close(); setCover($0) }
        case .comments(let block): CommentsSheet(model: model, blockId: block)
        case .value(let def): if let rows { ValueEditor(store: store, db: rows, def: def, rowId: id, close: close) }
        case .newProperty: if let rows { NewPropertySheet(store: store, state: rows.state) { name, type, config in close(); store.run { _ = try await rows.addProperty(name, type, config) } } }
        default: if let editor = model.editor { EditorSheet(sheet: $sheet, shown: s, editor: editor, onImage: { later(0.6) { insertFile(editor, .photo) } }, onFile: { later(0.6) { insertFile(editor, .file) } }, onReplace: { block, kind in later(0.6) { pickInto(editor, block, kind) } }) }
        }
    }
}

private struct PageNote: View {
    let text: String, onRestore: (() -> Void)?
    var body: some View {
        HStack { T(text, 13, .text2); Spacer(); if let onRestore { Button(action: onRestore) { T("Restore", 13, .link, .medium) } } }.padding(.horizontal, 16).padding(.vertical, 8).background(Tint.of("yellow").pill.opacity(0.5))
    }
}

/// Who else is on the page, and whether edits still wait on this device.
private struct PeersBar: View {
    @ObservedObject var session: PageSession
    @ObservedObject var store: WorkspaceStore
    var body: some View {
        HStack(spacing: 2) {
            if session.state.unsent && (!session.state.connected || !store.state.online) { T("Saved here", 12, .text3, lines: 1) }
            ForEach(Dictionary(session.state.peers.map { ($0.userId, $0.name) }, uniquingKeysWith: { a, _ in a }).sorted { $0.key < $1.key }.prefix(3), id: \.key) { Avatar($0.value, 24, seed: $0.key) }
        }
    }
}

/// The text of a page, with the bar over the keyboard.
private struct EditorPart<Head: View>: View {
    @ObservedObject var editor: EditorState
    @ObservedObject var session: PageSession
    let comments: [String: Int], page: Page, blockId: String?, actions: BlockActions
    @ViewBuilder let head: Head
    @Binding var sheet: PageSheet?
    let onImage: () -> Void, onFile: () -> Void
    @State private var lazy: Bool?
    @State private var jumped = false

    init(editor: EditorState, session: PageSession, comments: [String: Int], page: Page, blockId: String?, actions: BlockActions, @ViewBuilder head: () -> Head, sheet: Binding<PageSheet?>, onImage: @escaping () -> Void, onFile: @escaping () -> Void) {
        self.editor = editor; self.session = session; self.comments = comments; self.page = page; self.blockId = blockId; self.actions = actions; self.head = head(); _sheet = sheet; self.onImage = onImage; self.onFile = onFile
    }

    var body: some View {
        let state = session.state
        let text = page.trashedAt != nil || state.reason == "trashed" ? "This page is in the trash." : state.reason == "editor-outdated" ? "Update the app to edit this page." : state.reason == "too-large" ? "This page is too large to edit." : nil
        if let text { PageNote(text: text, onRestore: page.trashedAt == nil ? nil : { editor.store.run { try await editor.store.restorePage(page.id) } }) }
        ScrollViewReader { scroll in
            ScrollView {
                VStack(spacing: 0) {
                    head
                    if state.ready {
                        let lines = BlockLine.all(editor, small: page.smallText, comments: comments)
                        // Long pages are drawn as they scroll by. Which way is chosen once, so that the caret never loses its text.
                        if lazy ?? (lines.count > 250) { LazyVStack(spacing: 0) { rows(lines) } } else { VStack(spacing: 0) { rows(lines) } }
                        Color.clear.frame(height: 320).contentShape(Rectangle()).onTapGesture { if editor.focused == nil { editor.writeAtEnd() } else { hideKeyboard() } }.accessibilityLabel("Write at the end").accessibilityAddTraits(.isButton)
                            .onAppear {
                                if lazy == nil { lazy = lines.count > 250 }
                                if let blockId, !jumped { jumped = true; later(0.2) { scroll.scrollTo(blockId, anchor: .top) } }
                            }
                    } else if state.reason == "permission" { Empty("You don't have access to this page's text.") }
                    else if !editor.store.state.online { Empty("This page hasn't been opened on this device before, so it needs a connection.") } else { Busy() }
                }
            }.scrollDismissesKeyboard(.interactively)
        }
        if let picked = editor.picked { PickedBar(editor: editor, picked: picked) } else if editor.focused != nil && editor.canEdit {
            if let s = editor.suggesting { Suggestions(editor: editor, s: s, items: insertables(editor, onImage: onImage, onFile: onFile, onLinkDatabase: { sheet = .linkDatabase })) }
            EditorBar(editor: editor, session: session, sheet: $sheet)
        }
    }

    private func rows(_ lines: [BlockLine]) -> some View { ForEach(lines) { BlockRow(editor: editor, line: $0, actions: actions).equatable().id($0.id) } }
}

struct QuietButton: View {
    let icon: Icon, label: String, action: () -> Void
    init(_ icon: Icon, _ label: String, action: @escaping () -> Void) { self.icon = icon; self.label = label; self.action = action }
    var body: some View { Button(action: action) { HStack(spacing: 5) { Glyph(icon, size: 15, color: .text3); T(label, 14, .text3) }.padding(.horizontal, 6).padding(.vertical, 8).contentShape(Rectangle()) }.buttonStyle(.plain) }
}

private struct TitleField: View {
    let title: String, canEdit: Bool, fresh: Bool, hint: String
    let onChange: (String) -> Void, onEnter: (String) -> Void
    @State private var text = ""
    @FocusState private var typing: Bool
    @ScaledMetric private var size: CGFloat = 30

    var body: some View {
        TextField(hint, text: $text, axis: .vertical).font(.system(size: size, weight: .bold)).foregroundColor(.text).tint(.link).focused($typing).disabled(!canEdit)
            .padding(.top, 6).padding(.bottom, 10).accessibilityLabel("Title")
            .onAppear { text = title; if fresh { PageModel.fresh = nil; later(0.6) { typing = true } } }
            .onChange(of: title) { if !typing { text = $0 } }
            .onChange(of: typing) { if !$0 { text = title } }
            .onChange(of: text) { next in
                guard typing else { return }
                if let at = next.firstIndex(of: "\n") {
                    let first = String(next[..<at]), rest = String(next[next.index(after: at)...])
                    text = first
                    onChange(first)
                    typing = false
                    onEnter(rest)
                } else if next != title { onChange(String(next.prefix(500))) }
            }
    }
}

private struct RowProperties: View {
    let store: WorkspaceStore, db: Database, state: DatabaseState, row: Row, canEdit: Bool
    let onEdit: (PropertyDef) -> Void, onAdd: () -> Void
    @State private var all = false

    var body: some View {
        let ctx = queryContext(store, state)
        let defs = state.defs.filter { $0.type != .title }
        let shown = all || defs.count <= 8 ? defs : defs.enumerated().filter { $0.offset < 6 || !isEmptyValue($0.element, cellValue(row, $0.element.id, state.schema)) }.map(\.element)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(shown) { def in
                let value = cellValue(row, def.id, state.schema)
                Button { tap(def, value) } label: {
                    HStack(alignment: .top, spacing: 8) {
                        HStack(spacing: 7) { Glyph(icon(of: def.type), size: 16, color: .text3); T(def.name, 15, .text2, lines: 1) }.frame(width: 132, alignment: .leading)
                        Group { if def.type != .checkbox && isEmptyValue(def, value) { T("Empty", 15, .text3.opacity(0.6)) } else { ValueView(store: store, def: def, value: value, state: state, ctx: ctx, wrap: true) } }.frame(maxWidth: .infinity, alignment: .leading)
                    }.padding(.vertical, 9).frame(minHeight: 40).contentShape(Rectangle())
                }.buttonStyle(.plain).contextMenu { if canEdit && !def.type.computed && def.type != .unknown { Button("Edit") { onEdit(def) } } }
            }
            if shown.count < defs.count { QuietButton(.chevronDown, "\(defs.count - shown.count) more properties") { all = true }.padding(.leading, -6) }
            if canEdit { QuietButton(.plus, "Add a property", action: onAdd).padding(.leading, -6) }
            Rule().padding(.top, 8).padding(.bottom, 10)
        }
    }

    private func tap(_ def: PropertyDef, _ value: JSON?) {
        if def.type == .url, let link = value.str, !link.isEmpty { return openWeb(link.contains("://") ? link : "https://" + link) }
        guard canEdit, !def.type.computed, def.type != .unknown else { return }
        if def.type == .checkbox { db.setValue(row.id, def.id, .bool(value.bool != true)) } else { onEdit(def) }
    }
}

extension Navigator {
    /// Opens what a link or a page mention leads to.
    func open(_ run: Run, _ store: WorkspaceStore) {
        if case .page(let id) = run.embed { page(id) } else if let link = run.style.link { if let id = store.pageInLink(link) { page(id) } else { openWeb(link) } }
    }
}

private extension PageDetail {
    func with(icon: String?) -> PageDetail { var d = self; d.page.icon = icon; return d }
    func with(cover: JSON?) -> PageDetail { var d = self; d.page.cover = cover; return d }
}
