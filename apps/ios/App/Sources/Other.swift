import SwiftUI
import QotionCore

@MainActor private func ago(_ at: String) -> String { formatAgo(at, Date(), .current) }

// MARK: Comments

/// The page's discussions, or those on one block, with a box to write in.
struct CommentsSheet: View {
    @ObservedObject var model: PageModel
    let blockId: String?
    @State private var resolved: [CommentThread]?
    @State private var replyTo: String?
    @State private var asking: Comment?

    private var store: WorkspaceStore { model.store }
    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        Task {
            await store.attempt(work)
            await model.loadComments()
            if resolved != nil { resolved = await all() ?? resolved }
        }
    }
    private func all() async -> [CommentThread]? { await store.attempt { try await store.comments(model.id, resolved: true) } }
    private func quote(_ t: CommentThread) -> String? {
        if let q = t.quote, !q.isEmpty { return q }
        guard let editor = model.editor, let b = t.blockId.flatMap(editor.find) else { return nil }
        let text = b.runs.map(editor.runText).joined()
        return text.isEmpty ? nil : text
    }

    var body: some View {
        if let c = asking { Confirm(title: "Delete this comment?", text: "It can't be brought back.", label: "Delete", onNo: { asking = nil }) { asking = nil; run { try await store.deleteComment(c.id) } } } else { list }
    }

    private var list: some View {
        let threads = (resolved ?? model.threads).filter { blockId == nil || $0.blockId == blockId }
        return Sheet("Comments", full: true, scroll: false, action: { Chip(resolved == nil ? "Show resolved" : "Hide resolved") { if resolved != nil { resolved = nil } else { Task { resolved = await all() } } } }) {
            ScrollView {
                VStack(spacing: 12) {
                    if threads.isEmpty { Empty(blockId == nil ? "No comments on this page." : "No comments here yet.", .comment) }
                    ForEach(threads) { t in
                        VStack(alignment: .leading, spacing: 10) {
                            if let q = quote(t) { HStack(spacing: 8) { Tint.of("yellow").dot.frame(width: 3, height: 18); T(q, 14, .text2, lines: 2) } }
                            ForEach(t.comments.filter { $0.deletedAt == nil }) { CommentLine(comment: $0, people: store.state.people, onDelete: $0.authorId == store.api.userId ? { [c = $0] in asking = c } : nil) }
                            HStack(spacing: 8) {
                                if t.resolvedAt == nil { Chip(replyTo == t.id ? "Replying below" : "Reply", replyTo == t.id) { replyTo = replyTo == t.id ? nil : t.id } }
                                Chip(t.resolvedAt == nil ? "Resolve" : "Reopen", icon: .check) { run { try await store.resolve(t.id, t.resolvedAt == nil) } }
                            }
                        }.padding(12).frame(maxWidth: .infinity, alignment: .leading).background(Color.hover).clipShape(RoundedRectangle(cornerRadius: 10))
                    }
                }.padding(.horizontal, 16).padding(.vertical, 6)
            }.scrollDismissesKeyboard(.interactively)
            CommentBox(hint: replyTo != nil ? "Reply" : blockId != nil ? "Comment on this block" : "Comment on this page", people: store.state.members) { body in
                let to = replyTo
                replyTo = nil
                run { if let to { try await store.reply(to, body) } else { try await store.startThread(model.id, blockId, body) } }
            }
        }
    }
}

private struct CommentLine: View {
    let comment: Comment, people: [String: String]
    let onDelete: (() -> Void)?

    private var text: Text {
        (comment.body ?? []).reduce(Text("")) { all, s in
            var t = Text(s.type == "mention" ? "@" + (s.userId.flatMap { people[$0] } ?? "Someone") : s.text ?? "").foregroundColor(s.type == "mention" || s.href != nil ? .link : .text)
            if s.bold { t = t.bold() }
            if s.italic { t = t.italic() }
            if s.strike { t = t.strikethrough() }
            if s.code { t = t.font(.system(.subheadline, design: .monospaced)) }
            return all + t
        }
    }
    var body: some View {
        let name = people[comment.authorId] ?? comment.authorName ?? "Someone"
        HStack(alignment: .top, spacing: 10) {
            Avatar(name, 26, seed: comment.authorId)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) { T(name, 14, .text, .semibold, lines: 1); T(ago(comment.createdAt) + (comment.editedAt != nil ? " · edited" : ""), 12, .text3, lines: 1) }
                text.font(.subheadline).textSelection(.enabled)
            }.frame(maxWidth: .infinity, alignment: .leading)
            if let onDelete { IconButton(.trash, "Delete comment", size: 15, color: .text3, area: 32, action: onDelete) }
        }
    }
}

private struct CommentBox: View {
    let hint: String, people: [Member]
    let onSend: ([CommentSpan]) -> Void
    @State private var text = ""
    @State private var named: [String: String] = [:]

    /// What follows an `@` that is still being typed.
    private var query: String? {
        guard let at = text.lastIndex(of: "@"), at == text.startIndex || text[text.index(before: at)].isWhitespace else { return nil }
        let rest = text[text.index(after: at)...]
        return rest.contains(where: \.isWhitespace) ? nil : String(rest)
    }
    var body: some View {
        VStack(spacing: 6) {
            if let query {
                ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: 6) { ForEach(people.filter { $0.name.matches(query) }.prefix(8)) { m in Chip(m.name, icon: .person) { text = String(text.dropLast(query.count)) + m.name + " "; named[m.name] = m.userId } } } }
            }
            HStack(alignment: .bottom, spacing: 8) {
                Field($text, hint, growing: true)
                Button { onSend(commentSpans(text, named)); text = "" } label: { Glyph(.arrowUp, color: text.trimmed.isEmpty ? .text3 : .onAccent).frame(width: 44, height: 44).background(text.trimmed.isEmpty ? Color.hover : Color.accent).clipShape(Circle()) }.buttonStyle(.plain).disabled(text.trimmed.isEmpty).accessibilityLabel("Send")
            }
        }.padding(.horizontal, 12).padding(.vertical, 8)
    }
}

// MARK: Search

/// The title and buttons at the top of a screen that isn't a page.
private extension View {
    func screen<Buttons: View>(_ title: String, @ViewBuilder _ buttons: () -> Buttons) -> some View {
        let shown = buttons()
        return background(Color.bg.ignoresSafeArea()).navigationTitle(title).navigationBarTitleDisplayMode(.inline).toolbarBackground(Color.bg, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .navigationBarLeading) { ListToggle() }; ToolbarItemGroup(placement: .navigationBarTrailing) { shown } }
    }
}

struct Search: View {
    @ObservedObject var store: WorkspaceStore
    @EnvironmentObject private var nav: Navigator
    @State private var text = ""
    @State private var hits: [SearchHit] = []
    @State private var busy = false
    @State private var offline = false

    var body: some View {
        let words = text.trimmed, state = store.state
        // Titles known on this device answer at once, and without a connection.
        let near = state.pages.filter { !$0.isTemplate && $0.title.matches(words) }.sorted { $0.updatedAt > $1.updatedAt }.prefix(words.isEmpty ? 20 : 8)
        let more = hits.filter { h in !near.contains { $0.id == h.pageId } || h.snippet != nil }
        VStack(spacing: 0) {
            Field($text, "Search \(state.workspace.name)", icon: .search, focus: text.isEmpty, plain: true).padding(.horizontal, 16).padding(.vertical, 6)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if words.isEmpty { Heading("Recently changed") }
                    ForEach(near) { p in Hit(icon: p.icon, title: p.title, place: p.parentPageId.flatMap { state.page($0)?.title } ?? team(p.teamId), snippet: nil, database: state.databaseIds.contains(p.id)) { nav.page(p.id) } }
                    ForEach(more) { h in Hit(icon: state.page(h.pageId)?.icon, title: h.title, place: h.parentTitle ?? team(h.teamId), snippet: around(h.snippet, words), database: state.databaseIds.contains(h.pageId)) { nav.page(h.pageId) } }
                    if !words.isEmpty && !busy && near.isEmpty && hits.isEmpty { Empty(offline ? "Offline: only titles on this device can be searched." : "Nothing found for “\(words)”.", .search) }
                }.frame(maxWidth: 760).frame(maxWidth: .infinity)
            }.scrollDismissesKeyboard(.immediately)
        }
        .screen("Search") {}
        .task(id: words) {
            if words.isEmpty { hits = []; busy = false; return }
            busy = true
            try? await Task.sleep(nanoseconds: 220_000_000)
            if Task.isCancelled { return }
            do { let found = try await store.search(words); if Task.isCancelled { return }; hits = found; offline = false } catch { if Task.isCancelled { return }; offline = true; hits = [] }
            busy = false
        }
    }
    private func team(_ id: String) -> String? { store.state.teams.first { $0.id == id }?.shownName }
}

/// The part of a found text that holds what was searched for, on one line.
private func around(_ snippet: String?, _ words: String) -> String? {
    guard let snippet else { return nil }
    let text = snippet.replacingOccurrences(of: "</?(b|mark|em)>", with: "", options: .regularExpression).replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmed
    guard let first = words.split(separator: " ").first, let at = text.range(of: first, options: .caseInsensitive), text.distance(from: text.startIndex, to: at.lowerBound) >= 50 else { return text }
    let from = text.index(at.lowerBound, offsetBy: -30)
    return "…" + text[(text[from...].firstIndex(of: " ") ?? from)...]
}

private struct Hit: View {
    let icon: String?, title: String, place: String?, snippet: String?, database: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 12) {
                PageIcon(icon, 21, database: database)
                VStack(alignment: .leading, spacing: 2) {
                    T(title.isEmpty ? "New page" : title, 16, .text, .medium, lines: 1)
                    if let snippet, !snippet.isEmpty { T(snippet, 14, .text2, lines: 2).multilineTextAlignment(.leading) }
                    if let place, !place.isEmpty { T(place, 13, .text3, lines: 1) }
                }
                Spacer(minLength: 0)
            }.padding(.horizontal, 18).padding(.vertical, 9)
        }.buttonStyle(RowButton())
    }
}

// MARK: Inbox

private func words(_ n: Notice) -> String {
    let who = n.actorName ?? "Someone", page = n.pageTitle.map { $0.isEmpty ? "New page" : $0 } ?? "a page", team = n.teamName ?? "a team"
    switch n.type {
    case "mention": return "\(who) mentioned you in \(page)"
    case "comment": return "\(who) commented in \(page)"
    case "status_change": return n.statusProperty.map { "\(who) changed \($0) to \(n.statusTo ?? "empty") in \(page)" } ?? "Status changed in \(page)"
    case "person_assigned": return "\(who) assigned you to \(page)"
    case "team_join_request": return "\(who) asked to join \(team)"
    case "team_join_approved": return "\(who) approved your request to join \(team)"
    case "team_added": return "\(who) added you to \(team)"
    case "role_changed": return "\(who) made you \(n.teamRole == "owner" ? "an owner" : "a member") of \(team)"
    case "invite_accepted", "invite_declined": return "\(n.inviteName ?? "Someone") \(n.type.dropFirst(7)) your invitation"
    default: return "Something new in \(page)"
    }
}

struct Inbox: View {
    @ObservedObject var store: WorkspaceStore
    @EnvironmentObject private var nav: Navigator
    @State private var list: [Notice]?
    @State private var next: String?
    @State private var archived = false
    @State private var problem: String?

    private func load() async {
        do { let n = try await store.notices(archived: archived); if Task.isCancelled { return }; list = n.items; next = n.next; problem = nil } catch { if !Task.isCancelled { problem = (error as? ApiError)?.message ?? "Something went wrong." } }
    }
    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let list {
                    if list.isEmpty { Empty(archived ? "Nothing archived." : "You're all caught up.", .inbox) }
                    ForEach(list) { line($0) }
                    if let from = next { MenuRow("Load more", .arrowDown) { Task { if let n = await store.attempt({ try await store.notices(from, archived: archived) }) { self.list = list + n.items; next = n.next } } } }
                } else if let problem { Empty(problem, .warning, action: "Try again") { Task { await load() } } } else { Busy() }
            }.frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        .refreshable { await load() }
        .screen("Inbox") {
            Chip(archived ? "Archived" : "All", archived) { archived.toggle(); list = nil }
            IconButton(.checkbox, "Mark all as read", area: 36) { Task { await store.attempt { try await store.markRead(nil) }; await load() } }
        }
        .task(id: "\(store.inboxVersion) \(archived)") { await load() }
    }

    private func line(_ n: Notice) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Button {
                if n.readAt == nil {
                    list = list?.map { var x = $0; if x.id == n.id { x.readAt = n.createdAt }; return x }
                    store.run { try await store.markRead([n.id]) }
                }
                if let id = n.pageId { nav.page(id, block: n.blockId) }
            } label: {
                HStack(alignment: .top, spacing: 8) {
                    Circle().fill(n.readAt == nil ? Color.link : Color.clear).frame(width: 7, height: 7).padding(.top, 10).accessibilityLabel(n.readAt == nil ? "Unread" : "Read")
                    Avatar(n.actorName ?? n.inviteName, 28, seed: n.actorId)
                    VStack(alignment: .leading, spacing: 3) {
                        T(words(n), 15, lines: 3)
                        if let e = n.excerpt, !e.trimmed.isEmpty { T(e, 14, .text2, lines: 3) }
                        T(ago(n.createdAt), 12, .text3)
                    }.multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                }.padding(.leading, 10).padding(.vertical, 11)
            }.buttonStyle(RowButton())
            if !archived { IconButton(.close, "Archive", size: 15, color: .text3) { list = list?.filter { $0.id != n.id }; store.run { try await store.archive([n.id]) } } }
        }
    }
}

// MARK: Trash and settings

struct Trash: View {
    @ObservedObject var store: WorkspaceStore
    @EnvironmentObject private var nav: Navigator
    @State private var list: [TrashItem]?
    @State private var next: String?
    @State private var deleting: TrashItem?

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let list {
                    if list.isEmpty { Empty("The trash is empty.", .trash) }
                    ForEach(list) { line($0) }
                    if let from = next { MenuRow("Load more", .arrowDown) { Task { if let p = await store.attempt({ try await store.trash(from) }) { self.list = list + p.items; next = p.next } } } }
                } else { Busy() }
            }.frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        .screen("Trash") {}
        .panel($deleting) { item in
            Confirm(title: "Delete forever?", text: "“\(item.title.isEmpty ? "New page" : item.title)” and everything in it will be gone for good.", label: "Delete", onNo: { deleting = nil }) {
                deleting = nil
                store.run { try await store.deleteForever(item.id); list = list?.filter { $0.id != item.id } }
            }
        }
        .task { let p = await store.attempt { try await store.trash() }; list = p?.items ?? list ?? []; next = p?.next }
    }

    private func line(_ item: TrashItem) -> some View {
        HStack(spacing: 0) {
            Button { nav.page(item.id) } label: {
                HStack(spacing: 10) {
                    PageIcon(nil, 20, database: item.isDatabase)
                    VStack(alignment: .leading, spacing: 2) { T(item.title.isEmpty ? "New page" : item.title, lines: 1); T([item.parentTitle, "deleted \(ago(item.trashedAt).lowercased())"].compactMap { $0 }.joined(separator: " · "), 13, .text3, lines: 1) }
                    Spacer(minLength: 0)
                }.padding(.leading, 18).padding(.vertical, 8)
            }.buttonStyle(RowButton())
            IconButton(.reset, "Restore") { store.run { try await store.restorePage(item.id); list = list?.filter { $0.id != item.id }; store.say("Restored", "Open") { nav.page(item.id) } } }
            IconButton(.trash, "Delete forever", color: .danger) { deleting = item }
        }
    }
}

struct Settings: View {
    @ObservedObject var store: WorkspaceStore
    @EnvironmentObject private var model: AppModel
    @State private var leaving = false

    var body: some View {
        let me = store.api.account, origin = store.api.server.origin
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 14) { Avatar(me.name, 46, seed: me.userId); VStack(alignment: .leading) { T(me.name, 18, .text, .semibold); T(me.email, 14, .text2) } }.padding(20)
                Heading("Appearance")
                ForEach([("system", "Same as the device", Icon.sliders), ("light", "Light", .sun), ("dark", "Dark", .moon)], id: \.0) { key, name, icon in MenuRow(name, icon, checked: model.theme == key) { model.theme = key } }
                Heading("Server")
                MenuRow(origin.components(separatedBy: "://").last ?? origin, .plug) { openWeb(origin) }
                Heading("Account")
                MenuRow("Sign out", .person, danger: true) { leaving = true }
                T("Qotion for iPhone and iPad \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "")", 13, .text3).padding(20)
            }.frame(maxWidth: 760).frame(maxWidth: .infinity)
        }
        .screen("Settings") {}
        .panel(isPresented: $leaving) {
            Confirm(title: "Sign out?", text: store.outbox.changes.isEmpty && (store.local?.unsentPages() ?? []).isEmpty ? "Pages kept on this device are removed." : "Some changes haven't reached the server yet. Signing out now loses them.", label: "Sign out", onNo: { leaving = false }) { leaving = false; model.signOut() }
        }
    }
}
