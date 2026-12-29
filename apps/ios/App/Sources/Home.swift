import SwiftUI
import UIKit
import QotionCore

/// A place a page can go: a team, or under a page.
struct Place { let teamId: String; var parent: String? }

private struct TreeItem: Identifiable {
    let page: Page, depth: Int, open: Bool, hasChildren: Bool
    var id: String { page.id }
}

private extension WorkspaceState {
    func rows(_ parent: String, _ open: Set<String>, _ depth: Int = 0) -> [TreeItem] {
        children(parent).flatMap { page -> [TreeItem] in
            let isOpen = open.contains(page.id)
            return [TreeItem(page: page, depth: depth, open: isOpen, hasChildren: !children(page.id).isEmpty)] + (isOpen && depth < 12 ? rows(page.id, open, depth + 1) : [])
        }
    }
}

private enum HomeSheet { case menu(String), add(Place), switcher }

/// The list of pages: the first screen of a phone, the left side of a tablet.
struct Home: View {
    let ready: Ready
    let beside: Bool
    @ObservedObject private var store: WorkspaceStore
    @EnvironmentObject private var nav: Navigator
    @State private var open: Set<String> = []
    @State private var sheet: HomeSheet?

    init(ready: Ready, beside: Bool) { self.ready = ready; self.beside = beside; store = ready.store }

    /// On a tablet the chosen page takes the place of the one beside the list.
    private func show(_ route: Route) { if beside { hideKeyboard(); nav.path = [route] } else { nav.open(route) } }
    private func show(_ id: String) { show(.page(id, block: nil)) }
    private var shownPage: String? { if beside, case .page(let id, _) = nav.path.last { return id }; return nil }

    var body: some View {
        let state = store.state
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                Button { sheet = .switcher } label: {
                    HStack(spacing: 10) {
                        if let icon = state.workspace.icon, !icon.isEmpty { PageIcon(icon, 24) } else { Avatar(state.workspace.name, 28) }
                        T(state.workspace.name, 17, .text, .semibold, lines: 1)
                        Glyph(.chevronDown, size: 14)
                        Spacer(minLength: 0)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("Workspace \(state.workspace.name)")
                IconButton(.search, "Search") { show(.search) }
                IconButton(.inbox, "Inbox") { show(.inbox) }
                    .overlay(alignment: .topTrailing) {
                        if state.unread > 0 { T(state.unread > 99 ? "99+" : "\(state.unread)", 10, .white, .bold).padding(.horizontal, 5).padding(.vertical, 1).background(Color.badge).clipShape(Capsule()).offset(x: -2, y: 5).allowsHitTesting(false) }
                    }
                if beside { IconButton(.compose, "New page", action: newPage) }
            }.padding(.leading, 16).padding(.trailing, 4).frame(height: 52)
            if !state.online && state.loaded { OfflineBar() }
            ScrollView {
                LazyVStack(spacing: 0) {
                    if !state.favorites.isEmpty {
                        section("Favorites")
                        ForEach(state.favorites) { f in
                            let page = state.page(f.pageId)
                            TreeLine(title: page?.title ?? f.title, icon: page?.icon ?? f.icon, database: state.databaseIds.contains(f.pageId), chosen: false, onOpen: { show(f.pageId) }, onMenu: { sheet = .menu(f.pageId) })
                        }
                    }
                    if !state.loaded { if let problem = state.problem { Empty(problem, .warning, action: "Try again") { Task { await store.load() } } } else { Busy() } }
                    ForEach(state.teams.filter { $0.myRole != nil || $0.kind == "personal" }.sorted { $0.kind != "personal" && $1.kind == "personal" }) { team in
                        section(team.shownName, icon: team.icon) { sheet = .add(Place(teamId: team.id)) }
                        let rows = state.rows(team.id, open)
                        if rows.isEmpty && state.loaded { T("No pages yet", 15, .text3).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 20).padding(.vertical, 6) }
                        ForEach(rows) { row in
                            TreeLine(title: row.page.title, icon: row.page.icon, database: state.databaseIds.contains(row.id), depth: row.depth, open: row.hasChildren ? row.open : nil, chosen: row.id == shownPage, onOpen: { show(row.id) }, onMenu: { sheet = .menu(row.id) },
                                     onToggle: { if row.open { open.remove(row.id) } else { open.insert(row.id) } }, onAdd: { sheet = .add(Place(teamId: team.id, parent: row.id)) })
                        }
                    }
                    MenuRow("Trash", .trash) { show(.trash) }.padding(.top, 16)
                    MenuRow("Settings", .settings) { show(.settings) }
                }.padding(.bottom, beside ? 24 : 100)
            }.refreshable { await store.load() }
        }
        .background(Color.sidebar.ignoresSafeArea())
        .overlay(alignment: .bottomTrailing) {
            if !beside {
                Button(action: newPage) { Glyph(.compose, size: 26, color: .onAccent).frame(width: 56, height: 56).background(Color.accent).clipShape(Circle()) }
                    .buttonStyle(.plain).accessibilityLabel("New page").padding(20)
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .panel($sheet) { s in
            switch s {
            case .menu(let id): PageMenu(store: store, id: id, close: { sheet = nil }, onOpen: { show($0) })
            case .add(let place): NewSheet(store: store, place: place, close: { sheet = nil }) { show($0) }
            case .switcher: Switcher(ready: ready) { sheet = nil }
            }
        }
    }

    private func newPage() {
        let teams = store.state.teams
        guard let team = teams.first(where: { $0.kind == "personal" }) ?? teams.first(where: { $0.myRole != nil }) ?? teams.first else { return }
        store.run { let page = try await store.createPage(team.id); PageModel.fresh = page.id; show(page.id) }
    }

    private func section(_ name: String, icon: String? = nil, _ onAdd: (() -> Void)? = nil) -> some View {
        HStack(spacing: 6) {
            if let icon, !icon.isEmpty { PageIcon(icon, 15) }
            T(name, 13, .text3, .medium, lines: 1)
            Spacer(minLength: 0)
            if let onAdd { IconButton(.plus, "Add to \(name)", size: 18, color: .text3, area: 36, action: onAdd) }
        }.padding(.leading, 18).padding(.trailing, 6).padding(.top, 14).frame(minHeight: 36)
    }
}

struct OfflineBar: View {
    var body: some View {
        T("Offline. Changes are kept on this device and sent when you're back.", 13, .text2).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.vertical, 7).background(Tint.of("yellow").pill.opacity(0.5))
    }
}

private struct TreeLine: View {
    let title: String, icon: String?, database: Bool
    var depth = 0, open: Bool?
    let chosen: Bool, onOpen: () -> Void, onMenu: () -> Void
    var onToggle: () -> Void = {}, onAdd: (() -> Void)?

    var body: some View {
        let name = title.isEmpty ? "New page" : title
        HStack(spacing: 0) {
            if let open { IconButton(open ? .chevronDown : .chevronRight, open ? "Collapse \(name)" : "Expand \(name)", size: 16, color: .text3, area: 30, action: onToggle) } else { Color.clear.frame(width: 30, height: 30) }
            Button(action: onOpen) {
                HStack(spacing: 8) { PageIcon(icon, 20, database: database); T(name, 16, .text, .medium, lines: 1); Spacer(minLength: 0) }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
            IconButton(.more, "More for \(name)", size: 18, color: .text3, area: 36, action: onMenu)
            if let onAdd { IconButton(.plus, "Add a page inside \(name)", size: 18, color: .text3, area: 36, action: onAdd) }
        }
        .padding(.leading, 6 + CGFloat(depth) * 18).padding(.trailing, 4)
        .background(chosen ? Color.hover : Color.clear)
    }
}

private struct Switcher: View {
    let ready: Ready
    let close: () -> Void
    @EnvironmentObject private var model: AppModel
    var body: some View {
        let api = ready.store.api
        Sheet("Workspaces") {
            ForEach(ready.accounts) { account in
                Heading(account.email)
                if account.userId == api.userId {
                    ForEach(ready.workspaces) { w in
                        MenuRow(w.name, checked: w.id == ready.store.workspaceId) { close(); if w.id != ready.store.workspaceId { later(0.4) { model.switchWorkspace(w) } } } lead: { if let icon = w.icon, !icon.isEmpty { PageIcon(icon, 22) } else { Avatar(w.name, 24) } }
                    }
                } else { MenuRow("Switch to \(account.name)") { close(); later(0.4) { model.switchAccount(account) } } lead: { Avatar(account.name) } }
            }
            Rule().padding(.vertical, 6)
            MenuRow("Add another account", .plus) { close(); later(0.6) { model.signIn(api.server) } }
        }
    }
}

/// What to add: a page, a database or a template.
struct NewSheet: View {
    let store: WorkspaceStore, place: Place
    let close: () -> Void, onMade: (String) -> Void
    @State private var templates: [PageTemplate]?
    @State private var choosing = false

    private func make(_ work: @escaping @MainActor () async throws -> String) { close(); store.run { let id = try await work(); PageModel.fresh = id; onMade(id) } }

    var body: some View {
        if choosing {
            Sheet("Templates", full: true) {
                if let templates {
                    if templates.isEmpty { Empty("No templates here.") }
                    ForEach(Dictionary(grouping: templates, by: \.category).sorted { $0.key < $1.key }, id: \.key) { category, group in
                        Heading(category.capitalized)
                        ForEach(group) { t in
                            Button { make { try await store.applyTemplate(t.id, place.teamId, parent: place.parent).id } } label: {
                                HStack(spacing: 14) {
                                    PageIcon(t.icon, 24)
                                    VStack(alignment: .leading, spacing: 2) { T(t.title); if !t.description.isEmpty { T(t.description, 13, .text3, lines: 2).multilineTextAlignment(.leading) } }
                                    Spacer(minLength: 0)
                                }.padding(.horizontal, 20).padding(.vertical, 10)
                            }.buttonStyle(RowButton())
                        }
                    }
                } else { Busy() }
            }.task { templates = await store.attempt { try await store.templates() } ?? [] }
        } else {
            Sheet("New") {
                MenuRow("Page", .page) { make { try await store.createPage(place.teamId, parent: place.parent).id } }
                MenuRow("Database", .database) { make { try await store.createDatabase(team: place.teamId, page: place.parent, inline: false).collection.id } }
                MenuRow("From a template", .templates) { choosing = true }
            }
        }
    }
}

/// Things to do with a page, from the list or its own screen.
struct PageMenu<Extra: View>: View {
    @ObservedObject var store: WorkspaceStore
    let id: String, isRow: Bool
    let close: () -> Void, onOpen: (String) -> Void, onTrashed: () -> Void
    let extra: Extra
    @State private var part: Part?
    private enum Part { case rename, move }

    init(store: WorkspaceStore, id: String, isRow: Bool = false, close: @escaping () -> Void, onOpen: @escaping (String) -> Void, onTrashed: @escaping () -> Void = {}, @ViewBuilder extra: () -> Extra) {
        self.store = store; self.id = id; self.isRow = isRow; self.close = close; self.onOpen = onOpen; self.onTrashed = onTrashed; self.extra = extra()
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) { close(); store.run(work) }

    var body: some View {
        let page = store.state.page(id)
        let favorite = store.state.favorites.contains { $0.pageId == id }
        switch part {
        case .rename: Prompt("Rename", page?.title ?? "", "Save", hint: "New page", allowEmpty: true) { store.changePage(id, ["title": .string($0)]); close() }
        case .move: PlacePicker(store: store, exclude: id) { place in run { try await store.movePage(id, place.teamId, parent: place.parent); store.say("Moved") } }
        case nil:
            Sheet(page?.shownTitle ?? "Page") {
                extra
                MenuRow(favorite ? "Remove from Favorites" : "Add to Favorites", .star) { run { try await store.setFavorite(id, !favorite) } }
                if page != nil && !isRow {
                    MenuRow("Rename", .compose) { part = .rename }
                    MenuRow("Duplicate", .copy) { run { onOpen(try await store.duplicatePage(id).id) } }
                    MenuRow("Move to", .arrowUpRight) { part = .move }
                }
                MenuRow("Copy link", .link) { close(); UIPasteboard.general.string = store.webLink(id); store.say("Link copied") }
                MenuRow("Move to trash", .trash, danger: true) {
                    run {
                        try await store.trashPage(id)
                        onTrashed()
                        store.say("Moved to trash", "Undo") { store.run { try await store.restorePage(id) } }
                    }
                }
            }
        }
    }
}
extension PageMenu where Extra == EmptyView {
    init(store: WorkspaceStore, id: String, close: @escaping () -> Void, onOpen: @escaping (String) -> Void) { self.init(store: store, id: id, close: close, onOpen: onOpen, extra: { EmptyView() }) }
}

/// Finds a team or page to put something in.
struct PlacePicker: View {
    @ObservedObject var store: WorkspaceStore
    let exclude: String?
    let onPick: (Place) -> Void
    @State private var text = ""

    var body: some View {
        let state = store.state, words = text.trimmed
        Sheet("Move to", full: true, scroll: false) {
            Field($text, "Search pages", icon: .search).padding(.horizontal, 16).padding(.vertical, 4)
            ScrollView {
                LazyVStack(spacing: 0) {
                    if words.isEmpty { ForEach(state.teams.filter { $0.myRole != nil || $0.kind == "personal" }) { team in MenuRow(team.shownName, .teamspace) { onPick(Place(teamId: team.id)) } } }
                    ForEach(state.pages.filter { $0.id != exclude && $0.parentPageId != exclude && !$0.isTemplate && !state.databaseIds.contains($0.id) && $0.parentType != "collection" && $0.title.matches(words) }.sorted { $0.updatedAt > $1.updatedAt }.prefix(100)) { page in
                        MenuRow(page.shownTitle, detail: page.parentPageId.flatMap { state.page($0)?.title }) { onPick(Place(teamId: page.teamId, parent: page.id)) } lead: { PageIcon(page.icon) }
                    }
                }
            }
        }
    }
}

extension String {
    /// Whether these words are in the text, whatever the case or accents. No words are in every text.
    func matches(_ words: String) -> Bool { words.isEmpty || localizedStandardContains(words) }
}
