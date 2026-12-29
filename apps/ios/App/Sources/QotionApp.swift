import SwiftUI
import QotionCore

@main
struct QotionApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    init() {
        // Names sort as they do in Files: "Page 2" before "Page 10".
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-fresh") { UserDefaults.standard.removePersistentDomain(forName: Bundle.main.bundleIdentifier ?? "") }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            Root().environmentObject(model)
                .preferredColorScheme(model.theme == "light" ? .light : model.theme == "dark" ? .dark : nil)
                .onAppear { model.start() }
                .onChange(of: phase) { if $0 == .active { model.wake() } }
        }
    }
}

enum Route: Hashable { case page(String, block: String?), search, inbox, trash, settings }

/// Moving between screens.
@MainActor
final class Navigator: ObservableObject {
    @Published var path: [Route] = []
    /// The page list beside the page, on a wide screen.
    @Published var showsList = true

    func page(_ id: String, block: String? = nil) { hideKeyboard(); if path.last != .page(id, block: block) { path.append(.page(id, block: block)) } }
    func open(_ route: Route) { hideKeyboard(); if path.last != route { path.append(route) } }
    func back() { _ = path.popLast() }
    func home() { path = [] }
}

struct Root: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        ZStack {
            Color.bg.ignoresSafeArea()
            switch model.stage {
            case .starting: EmptyView()
            case .signedOut(let s): SignIn(stage: s)
            case .noWorkspace(let account): NoWorkspace(account: account)
            case .ready(let r): Screens(ready: r).id(ObjectIdentifier(r.store))
            }
        }.tint(.link)
    }
}

private struct Screens: View {
    let ready: Ready
    @StateObject private var nav = Navigator()
    @Environment(\.horizontalSizeClass) private var width

    var body: some View {
        HStack(spacing: 0) {
            if width == .regular && nav.showsList {
                Home(ready: ready, beside: true).frame(width: 320)
                Color.border.frame(width: 1).ignoresSafeArea()
            }
            NavigationStack(path: $nav.path) {
                Group { if width == .regular { Welcome() } else { Home(ready: ready, beside: false) } }
                    .navigationDestination(for: Route.self) { route in
                        switch route {
                        case .page(let id, let block): PageScreen(store: ready.store, id: id, blockId: block).id(id)
                        case .search: Search(store: ready.store)
                        case .inbox: Inbox(store: ready.store)
                        case .trash: Trash(store: ready.store)
                        case .settings: Settings(store: ready.store)
                        }
                    }
            }
        }
        .environmentObject(nav)
        .overlay(alignment: .bottom) { Toast(store: ready.store) }
    }
}

/// The empty side of a wide screen before a page is chosen.
private struct Welcome: View {
    var body: some View {
        Empty("Choose a page from the list.", .page).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.bg.ignoresSafeArea()).toolbar { ToolbarItem(placement: .navigationBarLeading) { ListToggle() } }
    }
}

/// Shows or hides the page list on a wide screen.
struct ListToggle: View {
    @EnvironmentObject private var nav: Navigator
    @Environment(\.horizontalSizeClass) private var width
    var body: some View { if width == .regular { IconButton(.menu, nav.showsList ? "Hide the page list" : "Show the page list", area: 36) { withAnimation { nav.showsList.toggle() } } } }
}

/// Short messages at the bottom.
private struct Toast: View {
    @ObservedObject var store: WorkspaceStore
    var body: some View {
        if let m = store.message {
            HStack(spacing: 14) {
                T(m.text, 15, .bg)
                if let action = m.action { Button { store.message = nil; m.run?() } label: { T(action, 15, .bg, .semibold).underline() } }
            }
            .padding(.horizontal, 16).padding(.vertical, 12).background(Color.text).clipShape(RoundedRectangle(cornerRadius: 10)).padding(16)
            .transition(.move(edge: .bottom).combined(with: .opacity))
            .task(id: m.id) { try? await Task.sleep(nanoseconds: m.action == nil ? 3_500_000_000 : 6_000_000_000); if !Task.isCancelled, store.message?.id == m.id { store.message = nil } }
        }
    }
}
