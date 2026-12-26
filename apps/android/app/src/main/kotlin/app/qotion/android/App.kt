package app.qotion.android

import android.app.Application
import android.content.Context
import android.icu.text.RuleBasedCollator
import android.net.ConnectivityManager
import android.net.Network
import androidx.compose.runtime.compositionLocalOf
import app.qotion.core.Account
import app.qotion.core.Api
import app.qotion.core.ApiException
import app.qotion.core.AppJson
import app.qotion.core.LocalStore
import app.qotion.core.Server
import app.qotion.core.SignInAttempt
import app.qotion.core.Workspace
import app.qotion.core.WorkspaceStore
import app.qotion.core.Workspaces
import app.qotion.core.textOrder
import coil3.ImageLoader
import coil3.SingletonImageLoader
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import coil3.request.crossfade
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import java.io.File

class QotionApp : Application() {
    val model by lazy { AppModel(this) }
    override fun onCreate() {
        super.onCreate()
        val order = android.icu.text.Collator.getInstance().apply { (this as? RuleBasedCollator)?.numericCollation = true }
        textOrder = Comparator { a, b -> order.compare(a, b) }
        SingletonImageLoader.setSafe { context ->
            // Pictures of the Qotion server need the sign-in; pictures from elsewhere must not get it.
            ImageLoader.Builder(context).components { add(OkHttpNetworkFetcherFactory(callFactory = { model.pictures() })) }.crossfade(true).build()
        }
    }
}

sealed interface Stage {
    data object Starting : Stage
    /** [server] is null until an address was checked. */
    data class SignedOut(val server: Server?, val busy: Boolean = false, val problem: String? = null, val testSignIn: Boolean = false, val canSignIn: Boolean = true) : Stage
    data class NoWorkspace(val account: Account) : Stage
    data class Ready(val store: WorkspaceStore, val workspaces: List<Workspace>, val accounts: List<Account>) : Stage
}

val LocalStage = compositionLocalOf<Stage.Ready> { error("Not signed in") }

/** Which server, account and workspace the app is in. */
class AppModel(private val context: Context) {
    private val settings = context.getSharedPreferences("qotion", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val flow = MutableStateFlow<Stage>(Stage.Starting)
    val stage: StateFlow<Stage> = flow.asStateFlow()
    private val themeFlow = MutableStateFlow(settings.getString("theme", "system")!!)
    val theme: StateFlow<String> = themeFlow.asStateFlow()
    private var server: Server? = null
    private var started = false

    fun setTheme(value: String) {
        settings.edit().putString("theme", value).apply()
        themeFlow.value = value
    }

    var showFinished: Boolean
        get() = settings.getBoolean("seen", false)
        set(value) { settings.edit().putBoolean("seen", value).apply() }

    fun pictures(): okhttp3.OkHttpClient = server?.http ?: okhttp3.OkHttpClient()

    fun start() {
        if (started) return
        started = true
        context.getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) { (flow.value as? Stage.Ready)?.store?.wake() }
        })
        val origin = settings.getString("server", null)
        if (origin == null) { flow.value = Stage.SignedOut(null); return }
        val known = serverAt(origin)
        // The last account and workspace open at once, also without a connection.
        val account = kept<Account>("account")
        val workspaces = kept<Workspaces>("workspaces")?.workspaces.orEmpty()
        val workspace = workspaces.find { it.id == settings.getString("workspace", null) } ?: workspaces.firstOrNull()
        if (account != null && workspace != null) {
            enter(known, account, workspace, workspaces, listOf(account))
            scope.launch { refreshAccounts() }
        } else scope.launch { afterSignIn(known, null) }
    }

    private fun serverAt(origin: String): Server = server?.takeIf { it.origin == origin } ?: Server(origin, File(context.filesDir, "servers/${origin.hashCode().toUInt()}")).also { server = it }

    private inline fun <reified T> kept(key: String): T? = settings.getString(key, null)?.let { runCatching { AppJson.decodeFromString<T>(it) }.getOrNull() }

    private fun storeFor(account: Account) = LocalStore(File(context.filesDir, "people/${account.userId}").apply { mkdirs() })

    private fun enter(server: Server, account: Account, workspace: Workspace, workspaces: List<Workspace>, accounts: List<Account>) {
        (flow.value as? Stage.Ready)?.store?.close()
        val store = WorkspaceStore(Api(server, account), workspace, storeFor(account))
        settings.edit().putString("server", server.origin).putString("account", AppJson.encodeToString(account)).putString("workspaces", AppJson.encodeToString(Workspaces(workspaces))).putString("workspace", workspace.id).apply()
        store.start()
        flow.value = Stage.Ready(store, workspaces, accounts)
    }

    private suspend fun refreshAccounts() {
        val ready = flow.value as? Stage.Ready ?: return
        try {
            val accounts = ready.store.api.server.accounts()
            if (accounts.none { it.userId == ready.store.api.userId }) return leave(ready.store.api.server, "You were signed out. Sign in again.")
            val list = ready.store.api.get<Workspaces>("/api/v1/workspaces").workspaces
            settings.edit().putString("workspaces", AppJson.encodeToString(Workspaces(list))).apply()
            (flow.value as? Stage.Ready)?.takeIf { it.store === ready.store }?.let { flow.value = it.copy(workspaces = list, accounts = accounts) }
        } catch (e: ApiException) {
            if (e.status == 401) leave(ready.store.api.server, "You were signed out. Sign in again.")
        }
    }

    private fun leave(server: Server, problem: String?) {
        (flow.value as? Stage.Ready)?.store?.close()
        settings.edit().remove("account").remove("workspaces").remove("workspace").apply()
        flow.value = Stage.SignedOut(server, problem = problem)
        scope.launch { check(server, problem) }
    }

    /** Asks the server how people sign in there. */
    private suspend fun check(server: Server, problem: String? = null) {
        flow.value = Stage.SignedOut(server, busy = true)
        flow.value = try {
            val can = server.meta().capabilities
            settings.edit().putString("server", server.origin).apply()
            Stage.SignedOut(server, problem = problem ?: if (can.appSignIn || can.testAuth) null else "This server is older than the app. Update Qotion on the server first.", testSignIn = can.testAuth, canSignIn = can.appSignIn)
        } catch (e: ApiException) {
            Stage.SignedOut(server.takeIf { e.offline && settings.getString("server", null) == server.origin }, problem = e.message)
        }
    }

    fun connect(origin: String) { scope.launch { check(serverAt(origin)) } }

    fun forgetServer() {
        settings.edit().remove("server").apply()
        flow.value = Stage.SignedOut(null)
    }

    /** The page to open in the browser, for signing in there. */
    fun beginSignIn(server: Server): String = SignInAttempt.create().also { settings.edit().putString("attempt", it.secret).apply() }.url(server.origin)

    fun finishSignIn(link: String) {
        val code = SignInAttempt.codeIn(link) ?: return
        val secret = settings.getString("attempt", null) ?: return
        settings.edit().remove("attempt").apply()
        val target = server ?: settings.getString("server", null)?.let(::serverAt) ?: return
        scope.launch {
            val before = flow.value
            if (before !is Stage.Ready) flow.value = Stage.SignedOut(target, busy = true)
            try {
                val index = target.redeem(code, secret)
                afterSignIn(target, index)
            } catch (e: ApiException) {
                if (before is Stage.Ready) before.store.report(e) else check(target, e.message)
            }
        }
    }

    /** Test servers only: sign in as anyone. */
    fun testSignIn(server: Server, email: String) {
        scope.launch {
            flow.value = Stage.SignedOut(server, busy = true, testSignIn = true)
            try {
                val answer = server.text("POST", "/api/test/sign-in", app.qotion.core.jsonOf("email" to app.qotion.core.js(email), "name" to app.qotion.core.js(email.substringBefore('@').replaceFirstChar { it.uppercase() })))
                afterSignIn(server, AppJson.decodeFromString<app.qotion.core.AppSignInAnswer>(answer).accountIndex)
            } catch (e: ApiException) {
                check(server, e.message)
            }
        }
    }

    private suspend fun afterSignIn(server: Server, index: Int?) {
        try {
            val accounts = server.accounts()
            val account = accounts.find { it.index == index } ?: accounts.firstOrNull() ?: return check(server)
            openAccount(server, account, accounts)
        } catch (e: ApiException) {
            if (e.status == 401) check(server) else flow.value = Stage.SignedOut(server, problem = e.message)
        }
    }

    private suspend fun openAccount(server: Server, account: Account, accounts: List<Account>) {
        val answer = Api(server, account).get<Workspaces>("/api/v1/workspaces")
        val workspace = answer.workspaces.find { it.id == answer.lastWorkspaceId } ?: answer.workspaces.firstOrNull()
        if (workspace == null) { flow.value = Stage.NoWorkspace(account); return }
        enter(server, account, workspace, answer.workspaces, accounts)
    }

    fun switchWorkspace(workspace: Workspace) {
        val ready = flow.value as? Stage.Ready ?: return
        enter(ready.store.api.server, ready.store.api.account, workspace, ready.workspaces, ready.accounts)
        scope.launch { runCatching { ready.store.api.text("PUT", "/api/v1/me/last-workspace", app.qotion.core.jsonOf("workspaceId" to app.qotion.core.js(workspace.id))) } }
    }

    fun switchAccount(account: Account) {
        val ready = flow.value as? Stage.Ready ?: return
        scope.launch { ready.store.attempt { openAccount(ready.store.api.server, account, ready.accounts) } }
    }

    fun retry() { server?.let { s -> scope.launch { afterSignIn(s, null) } } }

    fun wake() {
        val ready = flow.value as? Stage.Ready ?: return
        ready.store.wake()
        scope.launch { refreshAccounts() }
    }

    /** Signs this person out here and removes what the app kept of them. */
    fun signOut() {
        val ready = flow.value as? Stage.Ready ?: return
        val api = ready.store.api
        scope.launch {
            try {
                api.server.text("POST", "/api/v1/me/sign-out", null, api.fileHeaders())
            } catch (e: ApiException) {
                if (e.status != 401) return@launch ready.store.report(e)
            }
            ready.store.close()
            storeFor(api.account).clear()
            settings.edit().remove("account").remove("workspaces").remove("workspace").apply()
            flow.value = Stage.SignedOut(api.server, busy = true)
            afterSignIn(api.server, null)
        }
    }
}
