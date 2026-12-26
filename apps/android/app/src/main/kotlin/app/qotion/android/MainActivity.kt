package app.qotion.android

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.imePadding
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val model get() = (application as QotionApp).model

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        model.start()
        if (savedInstanceState == null) intent?.dataString?.let(model::finishSignIn)
        setContent {
            val theme by model.theme.collectAsStateWithLifecycle()
            QotionTheme(theme) { Root(model) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let(model::finishSignIn)
    }

    override fun onStart() {
        super.onStart()
        model.wake()
    }
}

/** Moving between screens, and short messages at the bottom. */
class Navigator(private val nav: NavHostController, private val bar: SnackbarHostState, private val scope: CoroutineScope) {
    fun back() { nav.popBackStack() }
    fun page(id: String, block: String? = null) = nav.navigate("page/$id" + (block?.let { "?block=$it" } ?: ""))
    /** Opens a page in place of this screen. */
    fun replaceWithPage(id: String) = nav.navigate("page/$id") { popUpTo("home") }
    fun home() { nav.popBackStack("home", false) }
    fun open(route: String) = nav.navigate(route) { launchSingleTop = true }
    fun say(text: String, action: String? = null, onAction: () -> Unit = {}) {
        scope.launch {
            bar.currentSnackbarData?.dismiss()
            if (bar.showSnackbar(text, action) == SnackbarResult.ActionPerformed) onAction()
        }
    }
}

val LocalNav = compositionLocalOf<Navigator> { error("No navigator") }
val LocalModel = compositionLocalOf<AppModel> { error("No model") }

fun Context.openWeb(url: String) {
    val target = Uri.parse(url)
    runCatching {
        if (target.scheme == "http" || target.scheme == "https") CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(this, target)
        else if (target.scheme == "mailto" || target.scheme == "tel") startActivity(Intent(Intent.ACTION_VIEW, target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
}

@Composable fun Root(model: AppModel) {
    val stage by model.stage.collectAsStateWithLifecycle()
    CompositionLocalProvider(LocalModel provides model) {
        Box(Modifier.fillMaxSize().background(colors.bg)) {
            when (val s = stage) {
                Stage.Starting -> Unit
                is Stage.SignedOut -> SignIn(s)
                is Stage.NoWorkspace -> NoWorkspace(s)
                is Stage.Ready -> key(s.store) { CompositionLocalProvider(LocalStage provides s) { Screens(s) } }
            }
        }
    }
}

@Composable private fun Screens(stage: Stage.Ready) {
    val nav = rememberNavController()
    val bar = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()
    val navigator = remember(nav) { Navigator(nav, bar, scope) }
    LaunchedEffect(stage.store) { stage.store.messages.collect { navigator.say(it) } }
    CompositionLocalProvider(LocalNav provides navigator) {
        Box(Modifier.fillMaxSize()) {
            NavHost(
                nav, "home",
                enterTransition = { slideInHorizontally(tween(220)) { it / 4 } + fadeIn(tween(160)) }, exitTransition = { fadeOut(tween(120)) },
                popEnterTransition = { EnterTransition.None }, popExitTransition = { slideOutHorizontally(tween(200)) { it / 4 } + fadeOut(tween(140)) },
            ) {
                composable("home") { Home() }
                composable("page/{id}?block={block}", listOf(navArgument("block") { type = NavType.StringType; nullable = true })) { entry ->
                    PageScreen(entry.arguments?.getString("id").orEmpty(), entry.arguments?.getString("block"))
                }
                composable("search") { Search() }
                composable("inbox") { Inbox() }
                composable("trash") { Trash() }
                composable("settings") { Settings() }
            }
            SnackbarHost(bar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding()) { Snackbar(it, containerColor = colors.text, contentColor = colors.bg, actionColor = colors.link) }
        }
    }
}
