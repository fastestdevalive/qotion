import SwiftUI
import UIKit
import Network
import AuthenticationServices
import QotionCore

/// Signed in, in one workspace.
struct Ready {
    let store: WorkspaceStore
    var workspaces: [Workspace]
    var accounts: [Account]
}

struct SignedOut {
    /// Nil until an address was checked.
    var server: Server?
    var busy = false, problem: String?, testSignIn = false, canSignIn = true
}

enum Stage {
    case starting, signedOut(SignedOut), noWorkspace(Account), ready(Ready)
}

/// Which server, account and workspace the app is in.
@MainActor
final class AppModel: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    @Published private(set) var stage = Stage.starting
    @Published var theme: String { didSet { settings.set(theme, forKey: "theme") } }
    private let settings = UserDefaults.standard
    private let folder: URL
    private var server: Server?
    private var network: NWPathMonitor?
    private var browser: ASWebAuthenticationSession?

    override init() {
        theme = UserDefaults.standard.string(forKey: "theme") ?? "system"
        var base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Qotion", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        // Sign-ins and pages stay on this device; a backup should not carry them elsewhere.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? base.setResourceValues(values)
        folder = base
        super.init()
    }

    var ready: Ready? { if case .ready(let r) = stage { return r }; return nil }

    func start() {
        guard case .starting = stage else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in if path.status == .satisfied { Task { @MainActor in self?.ready?.store.wake() } } }
        monitor.start(queue: .main)
        network = monitor
        guard let origin = settings.string(forKey: "server") else { stage = .signedOut(SignedOut()); return }
        let known = serverAt(origin)
        // The last account and workspace open at once, also without a connection.
        let workspaces = kept("workspaces")?.list?.compactMap(Workspace.init) ?? []
        if let account = kept("account").flatMap(Account.init), let workspace = workspaces.first(where: { $0.id == settings.string(forKey: "workspace") }) ?? workspaces.first {
            enter(known, account, workspace, workspaces, [account])
            Task { await refreshAccounts() }
        } else { Task { await afterSignIn(known, nil) } }
    }

    private func serverAt(_ origin: String) -> Server {
        if let server, server.origin == origin { return server }
        let name = String(origin.map { $0.isLetter || $0.isNumber ? $0 : "-" })
        let made = Server(origin, cookieFile: folder.appendingPathComponent("server-\(name).json"))
        server = made
        return made
    }

    private func kept(_ key: String) -> JSON? { settings.string(forKey: key).flatMap { try? JSON(parsing: $0) } }
    private func keep(_ workspaces: [Workspace]) {
        settings.set(JSON.array(workspaces.map { .of(["id": .string($0.id), "slug": .string($0.slug), "name": .string($0.name), "icon": $0.icon.map(JSON.string), "kind": .string($0.kind), "role": .string($0.role)]) }).description, forKey: "workspaces")
    }
    private func forgetPerson() { for key in ["account", "workspaces", "workspace"] { settings.removeObject(forKey: key) } }
    private func localFor(_ account: Account) -> LocalStore { LocalStore(folder.appendingPathComponent("people/\(account.userId)", isDirectory: true)) }

    private func enter(_ server: Server, _ account: Account, _ workspace: Workspace, _ workspaces: [Workspace], _ accounts: [Account]) {
        ready?.store.close()
        let store = WorkspaceStore(Api(server, account), workspace, localFor(account))
        settings.set(server.origin, forKey: "server")
        settings.set(JSON.of(["index": .number(Double(account.index)), "userId": .string(account.userId), "email": .string(account.email), "name": .string(account.name)]).description, forKey: "account")
        settings.set(workspace.id, forKey: "workspace")
        keep(workspaces)
        store.start()
        stage = .ready(Ready(store: store, workspaces: workspaces, accounts: accounts))
    }

    private func refreshAccounts() async {
        guard let now = ready else { return }
        let api = now.store.api
        do {
            let accounts = try await api.server.accounts()
            guard accounts.contains(where: { $0.userId == api.userId }) else { return leave(api.server) }
            let list = try await api.get("/api/v1/workspaces")["workspaces"].list?.compactMap(Workspace.init) ?? []
            guard var next = ready, next.store === now.store else { return }
            keep(list)
            next.workspaces = list; next.accounts = accounts
            stage = .ready(next)
        } catch let e as ApiError { if e.status == 401 { leave(api.server) } } catch {}
    }

    private func leave(_ server: Server) {
        ready?.store.close()
        forgetPerson()
        Task { await check(server, "You were signed out. Sign in again.") }
    }

    /// Asks the server how people sign in there.
    private func check(_ server: Server, _ problem: String? = nil) async {
        stage = .signedOut(SignedOut(server: server, busy: true))
        do {
            let meta = try await server.meta()
            settings.set(server.origin, forKey: "server")
            let old = "This server is older than the app. Update Qotion on the server first."
            stage = .signedOut(SignedOut(server: server, problem: problem ?? (meta.appSignIn || meta.testAuth ? nil : old), testSignIn: meta.testAuth, canSignIn: meta.appSignIn))
        } catch {
            let known = (error as? ApiError)?.offline == true && settings.string(forKey: "server") == server.origin
            stage = .signedOut(SignedOut(server: known ? server : nil, problem: words(error)))
        }
    }
    private func words(_ error: Error) -> String { (error as? ApiError)?.message ?? "Something went wrong." }

    func connect(_ origin: String) { Task { await check(serverAt(origin)) } }

    func forgetServer() {
        settings.removeObject(forKey: "server")
        stage = .signedOut(SignedOut())
    }

    /// Opens the server's sign-in page in the browser, and signs in with the code it sends back.
    func signIn(_ target: Server) {
        let attempt = SignInAttempt()
        let session = ASWebAuthenticationSession(url: attempt.url(target.origin), callbackURLScheme: "qotion") { [weak self] link, _ in
            Task { @MainActor in
                guard let self else { return }
                self.browser = nil
                guard let link, let code = SignInAttempt.code(in: link) else { return }
                await self.finish(target, code, attempt.secret)
            }
        }
        session.presentationContextProvider = self
        browser = session
        session.start()
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated { UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first { $0.isKeyWindow } }.first ?? ASPresentationAnchor() }
    }

    private func finish(_ target: Server, _ code: String, _ secret: String) async {
        let before = ready
        if before == nil { stage = .signedOut(SignedOut(server: target, busy: true)) }
        do { await afterSignIn(target, try await target.redeem(code, secret)) } catch {
            if let before { before.store.report(error) } else { await check(target, words(error)) }
        }
    }

    /// Test servers only: sign in as anyone.
    func testSignIn(_ target: Server, _ email: String) {
        stage = .signedOut(SignedOut(server: target, busy: true, testSignIn: true))
        Task {
            do {
                try await target.testSignIn(email, email.prefix { $0 != "@" }.capitalized)
                await afterSignIn(target, nil, email)
            } catch { await check(target, words(error)) }
        }
    }

    private func afterSignIn(_ server: Server, _ index: Int?, _ email: String? = nil) async {
        do {
            let accounts = try await server.accounts()
            guard let account = accounts.first(where: { $0.index == index || $0.email == email }) ?? accounts.first else { return await check(server) }
            try await open(server, account, accounts)
        } catch {
            if (error as? ApiError)?.status == 401 { await check(server) } else { stage = .signedOut(SignedOut(server: server, problem: words(error))) }
        }
    }

    private func open(_ server: Server, _ account: Account, _ accounts: [Account]) async throws {
        let answer = try await Api(server, account).get("/api/v1/workspaces")
        let list = answer["workspaces"].list?.compactMap(Workspace.init) ?? []
        guard let workspace = list.first(where: { $0.id == answer["lastWorkspaceId"].str }) ?? list.first else { stage = .noWorkspace(account); return }
        enter(server, account, workspace, list, accounts)
    }

    func switchWorkspace(_ workspace: Workspace) {
        guard let now = ready else { return }
        let api = now.store.api
        enter(api.server, api.account, workspace, now.workspaces, now.accounts)
        Task { _ = try? await api.put("/api/v1/me/last-workspace", ["workspaceId": .string(workspace.id)]) }
    }

    func switchAccount(_ account: Account) {
        guard let now = ready else { return }
        now.store.run { try await self.open(now.store.api.server, account, now.accounts) }
    }

    func retry() { if let server { Task { await afterSignIn(server, nil) } } }

    /// The app is in front again.
    func wake() {
        guard let now = ready else { return }
        now.store.wake()
        Task { await refreshAccounts() }
    }

    /// Signs this person out here and removes what the app kept of them.
    func signOut() {
        guard let now = ready else { return }
        let api = now.store.api
        Task {
            do { _ = try await api.post("/api/v1/me/sign-out") } catch { if (error as? ApiError)?.status != 401 { return now.store.report(error) } }
            now.store.close()
            localFor(api.account).clear()
            forgetPerson()
            stage = .signedOut(SignedOut(server: api.server, busy: true))
            await afterSignIn(api.server, nil)
        }
    }
}
