package app.qotion.android

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.qotion.core.Comment
import app.qotion.core.CommentBody
import app.qotion.core.CommentThread
import app.qotion.core.Notice
import app.qotion.core.SearchHit
import app.qotion.core.TrashItem
import app.qotion.core.commentBody
import app.qotion.core.formatAgo
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId

private fun ago(at: String) = formatAgo(at, Instant.now(), ZoneId.systemDefault())

// Comments

@Composable private fun CommentText(body: CommentBody, people: Map<String, String>) {
    val c = colors
    androidx.compose.material3.Text(buildAnnotatedString {
        for (s in body.spans) {
            val style = SpanStyle(
                color = if (s.type == "mention") c.link else if (s.href != null) c.link else c.text, fontWeight = if (s.bold == true) FontWeight.Bold else null, fontStyle = if (s.italic == true) FontStyle.Italic else null,
                fontFamily = if (s.code == true) FontFamily.Monospace else null, textDecoration = if (s.strike == true) TextDecoration.LineThrough else null,
            )
            withStyle(style) { append(if (s.type == "mention") "@" + (people[s.userId] ?: "Someone") else s.text.orEmpty()) }
        }
    }, fontSize = 15.sp, lineHeight = 21.sp)
}

/** The page's discussions, or those on one block, with a box to write in. */
@Composable fun CommentsSheet(model: PageModel, editor: EditorState?, blockId: String?, canEdit: Boolean, onClose: () -> Unit) {
    val store = model.store
    val state by store.state.collectAsStateWithLifecycle()
    val all by model.threads.collectAsStateWithLifecycle()
    var resolved by remember { mutableStateOf<List<CommentThread>?>(null) }
    var replyTo by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val threads = (resolved ?: all).filter { blockId == null || it.blockId == blockId }
    fun run(work: suspend () -> Unit) { scope.launch { store.attempt { work() }; model.loadComments(); if (resolved != null) resolved = store.attempt { store.comments(model.id, true) } } }
    Sheet(onClose, "Comments", full = true, scroll = false, action = {
        Chip(if (resolved == null) "Show resolved" else "Hide resolved") { if (resolved != null) resolved = null else scope.launch { resolved = store.attempt { store.comments(model.id, true) } } }
    }) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            if (threads.isEmpty()) Empty(if (blockId == null) "No comments on this page." else "No comments here yet.", Icons.Comment)
            for (t in threads) Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(colors.hover).padding(12.dp), Arrangement.spacedBy(10.dp)) {
                (t.quote?.ifEmpty { null } ?: editor?.find(t.blockId)?.let { b -> b.runs.joinToString("") { editor.runText(it) } }?.ifEmpty { null })?.let { q ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Box(Modifier.size(3.dp, 18.dp).background(colors.tint("yellow").dot)); T(q, size = 14, color = colors.text2, lines = 2) }
                }
                for (c in t.comments.filter { it.deletedAt == null }) CommentLine(c, state.people, c.author.id == store.api.userId, { run { store.deleteComment(c.id) } })
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (t.resolvedAt == null) Chip(if (replyTo == t.id) "Replying below" else "Reply", replyTo == t.id) { replyTo = if (replyTo == t.id) null else t.id }
                    Chip(if (t.resolvedAt == null) "Resolve" else "Reopen", icon = Icons.Check) { run { store.resolve(t.id, t.resolvedAt == null) } }
                }
            }
        }
        CommentBox(if (replyTo != null) "Reply" else if (blockId != null) "Comment on this block" else "Comment on this page", state.people) { body ->
            val to = replyTo
            replyTo = null
            run { if (to != null) store.reply(to, body) else store.startThread(model.id, blockId, body) }
        }
    }
}

@Composable private fun CommentLine(c: Comment, people: Map<String, String>, mine: Boolean, onDelete: () -> Unit) {
    var asking by remember { mutableStateOf(false) }
    if (asking) Confirm("Delete this comment?", "It can't be brought back.", "Delete", { asking = false }, onDelete)
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        val name = people[c.author.id] ?: c.author.name ?: "Someone"
        Avatar(name, 26.dp, c.author.id)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) { T(name, Modifier.weight(1f, false), 14, weight = FontWeight.SemiBold, lines = 1); T(ago(c.createdAt) + if (c.editedAt != null) " · edited" else "", size = 12, color = colors.text3) }
            c.body?.let { CommentText(it, people) }
        }
        if (mine) Box(Modifier.size(30.dp).clickable(onClickLabel = "Delete comment") { asking = true }, Alignment.Center) { Glyph(Icons.Trash, "Delete comment", size = 15.dp, color = colors.text3) }
    }
}

@Composable private fun CommentBox(hint: String, people: Map<String, String>, onSend: (CommentBody) -> Unit) {
    var text by rememberSaveable { mutableStateOf("") }
    val named = remember { mutableStateMapOf<String, String>() }
    val query = Regex("(?:^|\\s)@([^@\\s]*)$").find(text)?.groupValues?.get(1)
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        if (query != null) Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 6.dp), Arrangement.spacedBy(6.dp)) {
            people.filter { it.value.contains(query, true) }.entries.take(8).forEach { (id, name) -> Chip(name, icon = Icons.Person) { text = text.dropLast(query.length) + name + " "; named[name] = id } }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Bottom) {
            Field(text, { text = it }, hint, Modifier.weight(1f), single = false, keyboard = KeyboardOptions(KeyboardCapitalization.Sentences))
            Box(Modifier.size(44.dp).clip(CircleShape).background(if (text.isBlank()) colors.hover else colors.accent).clickable(text.isNotBlank(), "Send") { onSend(commentBody(text, named)); text = "" }, Alignment.Center) { Glyph(Icons.ArrowUp, "Send", color = if (text.isBlank()) colors.text3 else colors.onAccent) }
        }
    }
}

// Search

@Composable fun Search() {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val state by store.state.collectAsStateWithLifecycle()
    var text by rememberSaveable { mutableStateOf("") }
    var hits by remember { mutableStateOf<List<SearchHit>>(emptyList()) }
    var busy by remember { mutableStateOf(false) }
    var offline by remember { mutableStateOf(false) }
    val words = text.trim()
    LaunchedEffect(words) {
        if (words.isEmpty()) { hits = emptyList(); return@LaunchedEffect }
        delay(220)
        busy = true
        try { hits = store.search(words).hits; offline = false } catch (e: app.qotion.core.ApiException) { offline = true; hits = emptyList() } finally { busy = false }
    }
    // Titles known on the phone answer at once, and without a connection.
    val near = remember(state.pages, words) { state.pages.filter { !it.isTemplate && (words.isEmpty() || it.title.contains(words, true)) }.sortedByDescending { it.updatedAt }.take(if (words.isEmpty()) 20 else 8) }
    Column(Modifier.fillMaxSize().background(colors.bg).imePadding()) {
        TopBar("Search", nav::back)
        Field(text, { text = it }, "Search ${state.workspace.name}", Modifier.padding(horizontal = 16.dp, vertical = 4.dp), icon = Icons.Search, focus = text.isEmpty())
        LazyColumn(Modifier.weight(1f)) {
            if (words.isEmpty()) item { Heading("Recently changed") }
            items(near, { "n" + it.id }) { p -> Hit(p.icon, p.title, p.parentPageId?.let { state.page(it)?.title } ?: state.teams.find { it.id == p.teamId }?.name, null, p.id in state.databaseIds) { nav.page(p.id) } }
            items(hits.filter { h -> near.none { it.id == h.pageId } || h.snippet != null }, { "h" + it.pageId }) { h -> Hit(state.page(h.pageId)?.icon, h.title, h.parentTitle ?: state.teams.find { it.id == h.teamId }?.name, around(h.snippet, words), h.pageId in state.databaseIds) { nav.page(h.pageId) } }
            if (words.isNotEmpty() && !busy && near.isEmpty() && hits.isEmpty()) item { Empty(if (offline) "Offline: only titles on this phone can be searched." else "Nothing found for “$words”.", Icons.Search) }
            item { Box(Modifier.navigationBarsPadding()) }
        }
    }
}

/** The part of a found text that holds what was searched for, on one line. */
private fun around(snippet: String?, words: String): String? {
    val text = snippet?.replace(Regex("</?(b|mark|em)>"), "")?.replace(Regex("\\s+"), " ")?.trim() ?: return null
    val at = text.indexOf(words.substringBefore(' '), ignoreCase = true)
    return if (at < 50) text else "…" + text.substring(text.indexOf(' ', at - 30))
}

@Composable private fun Hit(icon: String?, title: String, where: String?, snippet: String?, database: Boolean, onClick: () -> Unit) = Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 18.dp, vertical = 9.dp), Arrangement.spacedBy(12.dp)) {
    PageIcon(icon, 21.dp, database)
    Column(Modifier.weight(1f)) {
        T(title.ifEmpty { "New page" }, weight = FontWeight.Medium, lines = 1)
        if (!snippet.isNullOrBlank()) T(snippet, size = 14, color = colors.text2, lines = 2)
        if (!where.isNullOrEmpty()) T(where, size = 13, color = colors.text3, lines = 1)
    }
}

// Inbox

private fun words(n: Notice): String {
    val who = n.actor?.let { it.clientName?.let { c -> "$c (${n.actor!!.name})" } ?: it.name } ?: "Someone"
    val page = n.page?.title?.ifEmpty { "New page" } ?: "a page"
    val team = n.team?.name ?: "a team"
    return when (n.type) {
        "mention" -> "$who mentioned you in $page"
        "comment" -> "$who commented in $page"
        "status_change" -> n.statusChange?.let { "$who changed ${it.propertyName} to ${it.to ?: "empty"} in $page" } ?: "Status changed in $page"
        "person_assigned" -> "$who assigned you to $page"
        "team_join_request" -> "$who asked to join $team"
        "team_join_approved" -> "$who approved your request to join $team"
        "team_added" -> "$who added you to $team"
        "role_changed" -> "$who made you ${if (n.team?.role == "owner") "an owner" else "a member"} of $team"
        "invite_accepted", "invite_declined" -> "${n.invite?.name ?: "Someone"} ${n.type.removePrefix("invite_")} your invitation"
        else -> "Something new in $page"
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Inbox() {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val version by store.inboxVersion.collectAsStateWithLifecycle()
    var list by remember { mutableStateOf<List<Notice>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var archived by rememberSaveable { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    suspend fun load() { try { val n = store.notices(archived = archived); list = n.items; next = n.nextCursor; problem = null } catch (e: app.qotion.core.ApiException) { problem = e.message } }
    LaunchedEffect(version, archived) { load() }
    Column(Modifier.fillMaxSize().background(colors.bg)) {
        TopBar("Inbox", nav::back) {
            Chip(if (archived) "Archived" else "All", archived) { archived = !archived; list = null }
            IconButton(Icons.Checkbox, "Mark all as read") { scope.launch { store.attempt { store.markRead(null) }; load() } }
        }
        PullToRefreshBox(refreshing, { refreshing = true; scope.launch { load(); refreshing = false } }, Modifier.weight(1f)) {
            LazyColumn(Modifier.fillMaxSize()) {
                val items = list
                if (items == null) item { if (problem != null) Empty(problem!!, Icons.Warning, "Try again") { scope.launch { load() } } else Busy() }
                else if (items.isEmpty()) item { Empty(if (archived) "Nothing archived." else "You're all caught up.", Icons.Inbox) }
                items(items.orEmpty(), { it.id }) { n ->
                    Row(Modifier.fillMaxWidth().clickable {
                        if (n.readAt == null) { list = list?.map { if (it.id == n.id) it.copy(readAt = n.createdAt) else it }; store.scope.launch { store.attempt { store.markRead(listOf(n.id)) } } }
                        n.page?.let { nav.page(it.id, n.blockId) }
                    }.padding(start = 10.dp, end = 6.dp, top = 11.dp, bottom = 11.dp), Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.padding(top = 10.dp).size(7.dp).clip(CircleShape).background(if (n.readAt == null) colors.link else androidx.compose.ui.graphics.Color.Transparent))
                        Avatar(n.actor?.name ?: n.invite?.name, 28.dp, n.actor?.id.orEmpty())
                        Column(Modifier.weight(1f), Arrangement.spacedBy(3.dp)) {
                            T(words(n), size = 15, lines = 3)
                            n.excerpt?.takeIf { it.isNotBlank() }?.let { T(it, size = 14, color = colors.text2, lines = 3) }
                            T(ago(n.createdAt), size = 12, color = colors.text3)
                        }
                        if (!archived) IconButton(Icons.Close, "Archive", Modifier.size(36.dp), size = 15.dp, color = colors.text3) { list = list?.filter { it.id != n.id }; store.scope.launch { store.attempt { store.archive(listOf(n.id)) } } }
                    }
                }
                if (next != null) item { MenuRow("Load more", Icons.ArrowDown) { scope.launch { store.attempt { store.notices(next, archived) }?.let { list = list.orEmpty() + it.items; next = it.nextCursor } } } }
                item { Box(Modifier.navigationBarsPadding()) }
            }
        }
    }
}

// Trash and settings

@Composable fun Trash() {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val state by store.state.collectAsStateWithLifecycle()
    var list by remember { mutableStateOf<List<TrashItem>?>(null) }
    var next by remember { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf<TrashItem?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(Unit) { store.attempt { store.trash() }?.let { list = it.items; next = it.nextCursor } ?: run { list = list ?: emptyList() } }
    deleting?.let { item -> Confirm("Delete forever?", "“${item.title.ifEmpty { "New page" }}” and everything in it will be gone for good.", "Delete", { deleting = null }) { scope.launch { if (store.attempt { store.deleteForever(item.id) } != null) list = list?.filter { it.id != item.id } } } }
    Column(Modifier.fillMaxSize().background(colors.bg)) {
        TopBar("Trash", nav::back)
        LazyColumn(Modifier.weight(1f)) {
            if (list == null) item { Busy() } else if (list!!.isEmpty()) item { Empty("The trash is empty.", Icons.Trash) }
            items(list.orEmpty(), { it.id }) { item ->
                Row(Modifier.fillMaxWidth().clickable { nav.page(item.id) }.padding(start = 18.dp, end = 6.dp, top = 6.dp, bottom = 6.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    PageIcon(null, 20.dp, item.isDatabase)
                    Column(Modifier.weight(1f)) { T(item.title.ifEmpty { "New page" }, lines = 1); T(listOfNotNull(item.parentTitle, "deleted ${ago(item.trashedAt)}", item.trashedBy?.let(state.people::get)?.let { "by $it" }).joinToString(" · "), size = 13, color = colors.text3, lines = 1) }
                    IconButton(Icons.Reset, "Restore") { scope.launch { if (store.attempt { store.restorePage(item.id) } != null) { list = list?.filter { it.id != item.id }; nav.say("Restored", "Open") { nav.page(item.id) } } } }
                    IconButton(Icons.Trash, "Delete forever", color = colors.danger) { deleting = item }
                }
            }
            if (next != null) item { MenuRow("Load more", Icons.ArrowDown) { scope.launch { store.attempt { store.trash(next) }?.let { list = list.orEmpty() + it.items; next = it.nextCursor } } } }
            item { Box(Modifier.navigationBarsPadding()) }
        }
    }
}

@Composable fun Settings() {
    val stage = LocalStage.current
    val model = LocalModel.current
    val nav = LocalNav.current
    val context = androidx.compose.ui.platform.LocalContext.current
    val theme by model.theme.collectAsStateWithLifecycle()
    val waiting by stage.store.outbox.changes.collectAsStateWithLifecycle()
    var leaving by remember { mutableStateOf(false) }
    if (leaving) Confirm("Sign out?", if (waiting.isEmpty() && stage.store.local?.unsentPages().isNullOrEmpty()) "Pages kept on this phone are removed." else "Some changes haven't reached the server yet. Signing out now loses them.", "Sign out", { leaving = false }) { model.signOut() }
    Column(Modifier.fillMaxSize().background(colors.bg)) {
        TopBar("Settings", nav::back)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).navigationBarsPadding()) {
            val me = stage.store.api.account
            Row(Modifier.padding(20.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) { Avatar(me.name, 46.dp, me.userId); Column { T(me.name, size = 18, weight = FontWeight.SemiBold); T(me.email, size = 14, color = colors.text2) } }
            Heading("Appearance")
            for ((key, name) in listOf("system" to "Same as the phone", "light" to "Light", "dark" to "Dark")) MenuRow(name, if (key == "dark") Icons.Moon else if (key == "light") Icons.Sun else Icons.Sliders, checked = theme == key) { model.setTheme(key) }
            Heading("Server")
            MenuRow(stage.store.api.server.origin.substringAfter("://"), Icons.Plug) { context.openWeb(stage.store.api.server.origin) }
            Heading("Account")
            MenuRow("Sign out", Icons.Person, danger = true) { leaving = true }
            T("Qotion for Android ${BuildConfig.VERSION_NAME}", Modifier.padding(20.dp).heightIn(min = 20.dp), 13, colors.text3)
        }
    }
}
