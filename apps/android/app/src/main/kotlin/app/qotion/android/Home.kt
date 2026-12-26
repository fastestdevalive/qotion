package app.qotion.android

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.toMutableStateList
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.qotion.core.Favorite
import app.qotion.core.Page
import app.qotion.core.Team
import app.qotion.core.WorkspaceState
import app.qotion.core.WorkspaceStore
import kotlinx.coroutines.launch

/** Places a page can go: a team, or under a page. */
data class Place(val teamId: String, val parentPageId: String?)

private data class TreeRow(val page: Page, val depth: Int, val open: Boolean, val hasChildren: Boolean)

private fun WorkspaceState.rows(parentId: String, open: Collection<String>, depth: Int = 0): List<TreeRow> = children(parentId).flatMap { page ->
    val isOpen = page.id in open
    listOf(TreeRow(page, depth, isOpen, children(page.id).isNotEmpty())) + if (isOpen && depth < 12) rows(page.id, open, depth + 1) else emptyList()
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Home() {
    val stage = LocalStage.current
    val store = stage.store
    val nav = LocalNav.current
    val scope = rememberCoroutineScope()
    val state by store.state.collectAsStateWithLifecycle()
    val open = rememberSaveable(saver = listSaver({ it.toList() }, { it.toMutableStateList() })) { mutableStateListOf<String>() }
    var menuFor by remember { mutableStateOf<String?>(null) }
    var addTo by remember { mutableStateOf<Place?>(null) }
    var switching by remember { mutableStateOf(false) }
    var refreshing by remember { mutableStateOf(false) }

    Box(Modifier.fillMaxSize().background(colors.sidebar)) {
        Column(Modifier.fillMaxSize()) {
            Row(Modifier.fillMaxWidth().statusBarsPadding().height(56.dp).padding(start = 16.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f).clip(RoundedCornerShape(8.dp)).clickable { switching = true }.padding(vertical = 8.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    if (state.workspace.icon.isNullOrEmpty()) Avatar(state.workspace.name, 28.dp) else PageIcon(state.workspace.icon, 24.dp)
                    T(state.workspace.name, Modifier.weight(1f, fill = false), 17, weight = FontWeight.SemiBold, lines = 1)
                    Glyph(Icons.ChevronDown, size = 14.dp)
                }
                IconButton(Icons.Search, "Search") { nav.open("search") }
                Box {
                    IconButton(Icons.Inbox, "Inbox") { nav.open("inbox") }
                    if (state.unread > 0) Box(Modifier.align(Alignment.TopEnd).offset((-4).dp, 5.dp).clip(CircleShape).background(colors.badge).padding(horizontal = 5.dp)) {
                        T(if (state.unread > 99) "99+" else "${state.unread}", size = 10, color = androidx.compose.ui.graphics.Color.White, weight = FontWeight.Bold)
                    }
                }
            }
            if (!state.online && state.loaded) Offline()
            PullToRefreshBox(refreshing, { refreshing = true; scope.launch { store.load(); refreshing = false } }, Modifier.weight(1f)) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 4.dp, bottom = 120.dp)) {
                    if (state.favorites.isNotEmpty()) {
                        item("favorites") { Section("Favorites") }
                        items(state.favorites, { "f" + it.pageId }) { FavoriteRow(it, state, { nav.page(it.pageId) }) { menuFor = it.pageId } }
                    }
                    if (!state.loaded && state.problem != null) item("problem") { Empty(state.problem!!, Icons.Warning, "Try again") { scope.launch { store.load() } } }
                    else if (!state.loaded) item("busy") { Busy() }
                    val mine = state.teams.filter { it.myRole != null || it.kind == "personal" }
                    for (team in mine.sortedBy { it.kind == "personal" }) teamTree(team, state, open, { nav.page(it) }, { menuFor = it }, { addTo = it })
                    item("end") {
                        Gap(16.dp)
                        MenuRow("Trash", Icons.Trash) { nav.open("trash") }
                        MenuRow("Settings", Icons.Settings) { nav.open("settings") }
                    }
                }
            }
        }
        Box(
            Modifier.align(Alignment.BottomEnd).navigationBarsPadding().padding(20.dp).size(56.dp).clip(CircleShape).background(colors.accent).clickable(onClickLabel = "New page") {
                val team = state.teams.find { it.kind == "personal" } ?: state.teams.firstOrNull { it.myRole != null } ?: state.teams.firstOrNull()
                if (team != null) scope.launch { store.attempt { store.createPage(team.id) }?.let { nav.page(it.id) } }
            },
            Alignment.Center,
        ) { Glyph(Icons.Compose, "New page", size = 26.dp, color = colors.onAccent) }
    }
    menuFor?.let { id -> PageMenu(id, { menuFor = null }, onOpen = { nav.page(it) }) }
    addTo?.let { NewSheet(it, { addTo = null }) { id -> nav.page(id) } }
    if (switching) Switcher { switching = false }
}

@Composable fun Offline(text: String = "Offline. Changes are kept on this phone and sent when you're back.") =
    Row(Modifier.fillMaxWidth().background(colors.tint("yellow").pill.copy(alpha = 0.5f)).padding(horizontal = 16.dp, vertical = 7.dp)) { T(text, size = 13, color = colors.text2) }

@Composable private fun Section(name: String, onAdd: (() -> Unit)? = null, icon: String? = null) =
    Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, top = 14.dp).heightIn(min = 36.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
        if (!icon.isNullOrEmpty()) PageIcon(icon, 15.dp)
        T(name, Modifier.weight(1f), 13, colors.text3, FontWeight.Medium, 1)
        if (onAdd != null) IconButton(Icons.Plus, "Add to $name", size = 18.dp, color = colors.text3, onClick = onAdd)
    }

@Composable private fun FavoriteRow(f: Favorite, state: WorkspaceState, onClick: () -> Unit, onLong: () -> Unit) = TreeLine(state.page(f.pageId)?.title ?: f.title, state.page(f.pageId)?.icon ?: f.icon, 0, f.pageId in state.databaseIds, null, onClick, onLong, {}, onLong)

private fun LazyListScope.teamTree(team: Team, state: WorkspaceState, open: MutableList<String>, onOpen: (String) -> Unit, onMenu: (String) -> Unit, onAdd: (Place) -> Unit) {
    item("t" + team.id) { Section(if (team.kind == "personal") "Private" else team.name, { onAdd(Place(team.id, null)) }, team.icon) }
    val rows = state.rows(team.id, open)
    if (rows.isEmpty() && state.loaded) item("e" + team.id) { T("No pages yet", Modifier.padding(start = 20.dp, top = 4.dp, bottom = 8.dp), 15, colors.text3) }
    items(rows, { it.page.id }) { row ->
        TreeLine(
            row.page.title, row.page.icon, row.depth, row.page.id in state.databaseIds, if (row.hasChildren) row.open else null, { onOpen(row.page.id) }, { onMenu(row.page.id) },
            { if (row.open) open.remove(row.page.id) else open.add(row.page.id) }, { onMenu(row.page.id) }, { onAdd(Place(team.id, row.page.id)) },
        )
    }
}

@Composable fun TreeLine(
    title: String, icon: String?, depth: Int, database: Boolean, open: Boolean?, onClick: () -> Unit, onLong: () -> Unit, onToggle: () -> Unit, onMenu: () -> Unit, onAdd: (() -> Unit)? = null,
) = Row(
    Modifier.fillMaxWidth().combinedClickable(onLongClick = onLong, onClick = onClick).heightIn(min = 44.dp).padding(start = (6 + depth * 18).dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically,
) {
    Box(Modifier.size(28.dp).clip(RoundedCornerShape(6.dp)).then(if (open != null) Modifier.clickable(onClickLabel = if (open) "Close" else "Open", onClick = onToggle) else Modifier), Alignment.Center) {
        if (open != null) Glyph(if (open) Icons.ChevronDown else Icons.ChevronRight, if (open) "Collapse" else "Expand", size = 16.dp, color = colors.text3)
    }
    PageIcon(icon, 20.dp, database)
    T(title.ifEmpty { "New page" }, Modifier.weight(1f).padding(horizontal = 8.dp), 16, colors.text, FontWeight.Medium, 1)
    Box(Modifier.size(34.dp, 40.dp).clickable(onClickLabel = "More", onClick = onMenu), Alignment.Center) { Glyph(Icons.More, "More for ${title.ifEmpty { "New page" }}", size = 18.dp, color = colors.text3) }
    if (onAdd != null) Box(Modifier.size(34.dp, 40.dp).clickable(onClickLabel = "Add a page inside", onClick = onAdd), Alignment.Center) { Glyph(Icons.Plus, "Add a page inside ${title.ifEmpty { "New page" }}", size = 18.dp, color = colors.text3) }
}

@Composable private fun Switcher(onClose: () -> Unit) {
    val stage = LocalStage.current
    val model = LocalModel.current
    val context = androidx.compose.ui.platform.LocalContext.current
    Sheet(onClose) {
        for (account in stage.accounts) {
            val here = account.userId == stage.store.api.userId
            Heading(account.email)
            if (here) for (w in stage.workspaces) MenuRow(w.name, lead = { if (w.icon.isNullOrEmpty()) Avatar(w.name, 24.dp) else PageIcon(w.icon, 22.dp) }, checked = w.id == stage.store.workspaceId) {
                onClose()
                if (w.id != stage.store.workspaceId) model.switchWorkspace(w)
            } else MenuRow("Switch to ${account.name}", lead = { Avatar(account.name) }) { onClose(); model.switchAccount(account) }
        }
        Rule(Modifier.padding(vertical = 6.dp))
        MenuRow("Add another account", Icons.Plus) { onClose(); context.openWeb(model.beginSignIn(stage.store.api.server)) }
    }
}

/** What to add: a page, a database or a template. */
@Composable fun NewSheet(place: Place, onClose: () -> Unit, onMade: (String) -> Unit) {
    val store = LocalStage.current.store
    val scope = rememberCoroutineScope()
    var templates by remember { mutableStateOf(false) }
    fun make(work: suspend () -> String?) { onClose(); store.scope.launch(kotlinx.coroutines.Dispatchers.Main) { store.attempt { work() }?.let(onMade) } }
    if (templates) return TemplateSheet(onClose) { id -> make { store.applyTemplate(id, place.teamId, place.parentPageId).id } }
    Sheet(onClose, "New") {
        MenuRow("Page", Icons.Page) { make { store.createPage(place.teamId, place.parentPageId).id } }
        MenuRow("Database", Icons.Database) { make { store.createDatabase(place.teamId, place.parentPageId, false).collection.id } }
        MenuRow("From a template", Icons.Templates) { templates = true }
    }
}

@Composable private fun TemplateSheet(onClose: () -> Unit, onPick: (String) -> Unit) {
    val store = LocalStage.current.store
    var list by remember { mutableStateOf<List<app.qotion.core.PageTemplate>?>(null) }
    androidx.compose.runtime.LaunchedEffect(Unit) { list = store.attempt { store.templates() } ?: emptyList() }
    Sheet(onClose, "Templates") {
        list?.let { all ->
            if (all.isEmpty()) Empty("No templates here.")
            for ((category, group) in all.groupBy { it.category }) {
                Heading(category.replaceFirstChar { it.uppercase() })
                for (t in group) Row(Modifier.fillMaxWidth().clickable { onPick(t.id) }.padding(horizontal = 20.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
                    PageIcon(t.icon, 24.dp)
                    Column(Modifier.weight(1f)) {
                        T(t.title)
                        if (t.description.isNotEmpty()) T(t.description, size = 13, color = colors.text3, lines = 2)
                    }
                }
            }
        } ?: Busy()
    }
}

/** Things to do with a page, from the list or its own screen. */
@Composable fun PageMenu(id: String, onClose: () -> Unit, extra: @Composable () -> Unit = {}, isRow: Boolean = false, onTrashed: () -> Unit = {}, onOpen: (String) -> Unit) {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val context = androidx.compose.ui.platform.LocalContext.current
    val state by store.state.collectAsStateWithLifecycle()
    val page = state.page(id)
    var renaming by remember { mutableStateOf(false) }
    var moving by remember { mutableStateOf(false) }
    val favorite = state.favorites.any { it.pageId == id }
    fun run(work: suspend () -> Unit) { onClose(); store.scope.launch(kotlinx.coroutines.Dispatchers.Main) { store.attempt { work() } } }
    if (renaming) return Prompt("Rename", page?.title.orEmpty(), "Save", "New page", allowEmpty = true, onClose = onClose) { store.changePage(id, "title" to app.qotion.core.js(it)) }
    if (moving) return PlacePicker("Move to", onClose, exclude = id) { place -> run { store.movePage(id, place.teamId, place.parentPageId); nav.say("Moved") } }
    Sheet(onClose, page?.let { it.title.ifEmpty { "New page" } }) {
        extra()
        MenuRow(if (favorite) "Remove from Favorites" else "Add to Favorites", Icons.Star) { run { store.setFavorite(id, !favorite) } }
        if (page != null && !isRow) {
            MenuRow("Rename", Icons.Compose) { renaming = true }
            MenuRow("Duplicate", Icons.Copy) { run { onOpen(store.duplicatePage(id).id) } }
            MenuRow("Move to", Icons.ArrowUpRight) { moving = true }
        }
        MenuRow("Copy link", Icons.Link) { onClose(); context.copyText(store.webLink(id)); nav.say("Link copied") }
        MenuRow("Move to trash", Icons.Trash, danger = true) {
            run {
                store.trashPage(id)
                onTrashed()
                nav.say("Moved to trash", "Undo") { store.scope.launch { store.attempt { store.restorePage(id) } } }
            }
        }
    }
}

fun WorkspaceStore.webLink(pageId: String) = "${api.server.origin}/u/0/w/${state.value.workspace.slug}/p/$pageId"

fun android.content.Context.copyText(text: CharSequence) {
    getSystemService(android.content.ClipboardManager::class.java).setPrimaryClip(android.content.ClipData.newPlainText("Qotion", text))
}

/** Finds a team or page to put something in. */
@Composable fun PlacePicker(title: String, onClose: () -> Unit, exclude: String? = null, onPick: (Place) -> Unit) {
    val store = LocalStage.current.store
    val state by store.state.collectAsStateWithLifecycle()
    var text by remember { mutableStateOf("") }
    Sheet(onClose, title, full = true, scroll = false) {
        Field(text, { text = it }, "Search pages", Modifier.padding(horizontal = 16.dp, vertical = 4.dp), icon = Icons.Search)
        LazyColumn {
            if (text.isBlank()) items(state.teams.filter { it.myRole != null || it.kind == "personal" }, { it.id }) { team ->
                MenuRow(if (team.kind == "personal") "Private" else team.name, Icons.Teamspace) { onPick(Place(team.id, null)) }
            }
            items(state.pages.filter { it.id != exclude && it.parentPageId != exclude && !it.isTemplate && it.id !in state.databaseIds && it.parentType != "collection" && it.title.contains(text.trim(), true) }.sortedByDescending { it.updatedAt }.take(100), { it.id }) { page ->
                MenuRow(page.title.ifEmpty { "New page" }, lead = { PageIcon(page.icon) }, detail = page.parentPageId?.let { state.page(it)?.title }) { onPick(Place(page.teamId, page.id)) }
            }
        }
    }
}
