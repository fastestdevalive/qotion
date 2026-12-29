import SwiftUI
import QotionCore

private struct Front<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        GeometryReader { area in
            ScrollView {
                VStack(spacing: 14) {
                    Image("Front").resizable().scaledToFit().frame(width: 112, height: 112).accessibilityHidden(true)
                    content
                }.frame(maxWidth: 400).padding(28).frame(maxWidth: .infinity, minHeight: area.size.height)
            }
        }
    }
}

struct SignIn: View {
    let stage: SignedOut
    @EnvironmentObject private var model: AppModel
    @State private var address = ""
    @State private var email = ""
    @State private var wrong: String?

    private func go() { do { model.connect(try parseAddress(address)); wrong = nil } catch { wrong = (error as? ApiError)?.message } }

    var body: some View {
        Front {
            if let server = stage.server {
                T("Sign in to Qotion", 24, .text, .bold)
                T(server.origin.components(separatedBy: "://").last ?? "", 15, .text2)
                if let problem = stage.problem { T(problem, 14, .danger).multilineTextAlignment(.center) }
                if stage.canSignIn { PrimaryButton("Sign in with your browser", busy: stage.busy, wide: true) { model.signIn(server) } }
                if stage.testSignIn {
                    T("This is a test server: any @test.local address signs in.", 13, .text3).multilineTextAlignment(.center)
                    Field($email, "you@test.local", keyboard: .emailAddress, plain: true) { if email.contains("@") { model.testSignIn(server, email.trimmed) } }
                    PrimaryButton("Test sign-in", enabled: email.contains("@"), busy: stage.busy, wide: true) { model.testSignIn(server, email.trimmed) }
                }
                if !stage.canSignIn && !stage.testSignIn { PrimaryButton("Try again", busy: stage.busy, wide: true) { model.connect(server.origin) } }
                Button { model.forgetServer() } label: { T("Use another address", 15, .text2).padding(12) }
            } else {
                T("Connect to Qotion", 24, .text, .bold)
                T("Enter the address you use for Qotion in a browser.", 15, .text2).multilineTextAlignment(.center)
                Field($address, "notes.example.com", keyboard: .URL, plain: true) { go() }
                if let problem = wrong ?? stage.problem { T(problem, 14, .danger).multilineTextAlignment(.center) }
                PrimaryButton("Continue", enabled: !address.trimmed.isEmpty, busy: stage.busy, wide: true) { go() }
            }
        }
    }
}

struct NoWorkspace: View {
    let account: Account
    @EnvironmentObject private var model: AppModel
    var body: some View {
        Front {
            T("No workspace yet", 22, .text, .bold)
            T("\(account.email) isn't in a workspace. Create or join one in Qotion in a browser, then come back.", 15, .text2).multilineTextAlignment(.center)
            PrimaryButton("Try again", wide: true) { model.retry() }
            Button { model.forgetServer() } label: { T("Use another address", 15, .text2).padding(12) }
        }
    }
}
