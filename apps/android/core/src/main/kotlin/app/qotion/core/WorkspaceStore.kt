package app.qotion.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.util.concurrent.ConcurrentHashMap

data class WorkspaceState(
    val workspace: Workspace,
    val teams: List<Team> = emptyList(),
    val pages: List<Page> = emptyList(),
    val favorites: List<Favorite> = emptyList(),
    val members: List<Member> = emptyList(),
    /** Ids of the databases, whose pages open as one. */
    val databaseIds: Set<String> = emptySet(),
    val unread: Int = 0,
    val online: Boolean = true,
    val loaded: Boolean = false,
    val problem: String? = null,
) {
    val people: Map<String, String> by lazy { members.associate { it.userId to it.name } }
    private val byId by lazy { pages.associateBy { it.id } }
    private val byParent by lazy { pages.filter { !it.isTemplate && it.parentType != "collection" }.sortedBy { it.position }.groupBy { it.parentPageId ?: it.teamId } }
    fun page(id: String): Page? = byId[id]
    /** The pages directly under a team or a page, in order. */
    fun children(parentId: String): List<Page> = byParent[parentId].orEmpty()
}

/** One workspace as one person sees it, kept up to date while the app is open. */
class WorkspaceStore(val api: Api, workspace: Workspace, val local: LocalStore?) : Live.Listener {
    val workspaceId = workspace.id
    val base = "/api/v1/workspaces/$workspaceId"
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val stored = MutableStateFlow(WorkspaceState(workspace))
    private val problems = MutableSharedFlow<String>(extraBufferCapacity = 8)
    /** Things that went wrong, to show for a moment. */
    val messages: SharedFlow<String> = problems.asSharedFlow()
    private val databases = ConcurrentHashMap<String, Database>()
    private val commentChanges = MutableSharedFlow<String>(extraBufferCapacity = 16)
    /** Ids of pages whose comments changed. */
    val commentsChanged: SharedFlow<String> = commentChanges.asSharedFlow()
    private val noticeChanges = MutableStateFlow(0)
    /** Goes up when the inbox changed. */
    val inboxVersion: StateFlow<Int> = noticeChanges.asStateFlow()

    val outbox = Outbox(scope, local, ::sendChange) { change, error ->
        report(error)
        if (change.collectionId != null) databases.values.filter { it.id == change.collectionId }.forEach { it.refreshRow(change.targetId) } else refreshTree()
    }

    /** What to show, with this person's own title and icon changes already in place. */
    val state: StateFlow<WorkspaceState> = combine(stored, outbox.changes) { s, changes ->
        val mine = changes.filter { it.collectionId == null }
        if (mine.isEmpty()) s else s.copy(pages = s.pages.map { p -> mine.filter { it.targetId == p.id }.fold(p) { page, c -> page.with(c.values) } })
    }.stateIn(scope, SharingStarted.Eagerly, stored.value)

    private val live = Live(api, workspaceId, this)
    private var treeJob: Job? = null

    fun start() {
        scope.launch { load() }
        live.start()
        scope.launch(Dispatchers.IO) { sendUnsentPages() }
    }

    /** The app is in front again, or the phone has a connection again. */
    fun wake() {
        live.wake()
        outbox.retry()
    }

    fun close() {
        live.close()
        scope.cancel()
    }

    fun report(e: ApiException) { problems.tryEmit(e.message ?: "Something went wrong.") }

    /** Runs a change; when it fails, says so and returns null. */
    suspend fun <T> attempt(work: suspend () -> T): T? = try { work() } catch (e: ApiException) { report(e); null }

    /** Shows the last answer kept on the phone, then the server's. */
    suspend inline fun <reified T> read(path: String, crossinline show: (T) -> Unit) {
        val kept = local?.read(path)?.let { runCatching { AppJson.decodeFromString<T>(it) }.getOrNull() }
        if (kept != null) show(kept)
        try {
            val text = api.text("GET", path)
            show(AppJson.decodeFromString<T>(text))
            local?.keep(path, text)
        } catch (e: ApiException) {
            if (e.status == 403 || e.status == 404) local?.drop(path)
            if (kept == null || !e.offline) throw e
        }
    }

    suspend fun load() {
        try {
            coroutineScope {
                val tree = async { read<PageTree>("$base/pages/tree") { t -> stored.update { it.copy(pages = t.pages, loaded = true, problem = null) } } }
                val detail = async { read<WorkspaceDetail>(base) { d -> stored.update { it.copy(workspace = d.workspace, teams = d.teams) } } }
                val favorites = async { read<Favorites>("$base/favorites") { f -> stored.update { it.copy(favorites = f.items.sortedBy { x -> x.position }) } } }
                val members = async { read<Members>("$base/members") { m -> stored.update { it.copy(members = m.members) } } }
                launch { runCatching { readDatabases() } }
                tree.await(); detail.await(); favorites.await(); members.await()
            }
        } catch (e: ApiException) {
            if (!stored.value.loaded) stored.update { it.copy(problem = e.message) }
        }
        runCatching { refreshUnread() }
    }

    private suspend fun readDatabases() = read<CollectionList>("$base/collections") { list ->
        stored.update { it.copy(databaseIds = list.items.map { c -> c.id }.toSet()) }
    }

    private suspend fun refreshUnread() {
        val count = api.get<Notices>("/api/v1/notifications?workspaceId=$workspaceId&limit=1&unreadOnly=true&inviteNotices=true").unreadCount
        stored.update { it.copy(unread = count) }
    }

    /** Several pages often change together, so the tree is read once for all of them. */
    fun refreshTree() {
        if (treeJob?.isActive == true) return
        treeJob = scope.launch {
            delay(150)
            treeJob = null
            try {
                readDatabases()
                read<PageTree>("$base/pages/tree") { t -> stored.update { it.copy(pages = t.pages, loaded = true) } }
            } catch (_: ApiException) { }
        }
    }

    // News from the server

    override fun onEvent(name: String, event: JsonObject) {
        when {
            name.startsWith("page.") -> {
                refreshTree()
                val gone = event["pageIds"].strings.toSet()
                if (name != "page.restored" && gone.isNotEmpty()) databases.values.forEach { it.removeRows(gone) }
                if (name == "page.updated") event["pageId"].str?.let { id -> databases.values.filter { it.state.value.row(id) != null }.forEach { it.refreshRow(id) } }
                if (name == "page.restored") databases.values.forEach { it.refresh() }
            }
            name.startsWith("comment.") -> event["pageId"].str?.let(commentChanges::tryEmit)
            else -> event["collectionId"].str?.let { id -> databases.values.filter { it.id == id }.forEach { it.onEvent(name, event) } }
        }
    }

    override fun onNotice(name: String, notice: JsonObject) {
        when (name) {
            "notification.created" -> { stored.update { it.copy(unread = it.unread + 1) }; noticeChanges.update { it + 1 } }
            "notification.read", "notification.removed" -> { notice["unreadCount"].num?.let { n -> stored.update { it.copy(unread = n.toInt()) } }; noticeChanges.update { it + 1 } }
            "favorites.changed" -> scope.launch { runCatching { readFavorites() } }
            "workspace.updated" -> scope.launch { load() }
            "row.derived" -> databases.values.filter { it.id == notice["collectionId"].str }.forEach { d -> notice["rowId"].str?.let(d::refreshRow) }
        }
    }

    override fun onRefresh() {
        scope.launch { load() }
        databases.values.forEach { it.refresh() }
        noticeChanges.update { it + 1 }
    }

    override fun onConnected(connected: Boolean) {
        stored.update { it.copy(online = connected) }
        if (connected) {
            outbox.retry()
            scope.launch(Dispatchers.IO) { sendUnsentPages() }
        }
    }

    // Pages

    suspend fun readPage(id: String, show: (PageDetail) -> Unit) = read<PageDetail>("$base/pages/$id") { show(it) }

    fun database(id: String, viewId: String? = null): Database = databases.getOrPut("$id/${viewId.orEmpty()}") {
        Database(api, workspaceId, id, viewId, scope, local, outbox, ::report).also { it.refresh() }
    }

    private suspend fun sendChange(change: Outbox.Change) {
        val collection = change.collectionId
        if (collection != null) {
            val open = databases.values.filter { it.id == collection }
            (open.firstOrNull() ?: Database(api, workspaceId, collection, null, scope, null, outbox, ::report)).sendRow(change)
            open.drop(1).forEach { it.refreshRow(change.targetId) }
        } else {
            put(api.patch<PageAnswer>("$base/pages/${change.targetId}", JsonObject(change.values)).page)
        }
    }

    private fun put(page: Page) = stored.update { s ->
        if (s.page(page.id) == null) (if (page.parentType == "collection") s else s.copy(pages = s.pages + page)) else s.copy(pages = s.pages.map { if (it.id == page.id) page else it })
    }

    /** Title, icon, cover or width of a page. */
    fun changePage(id: String, vararg values: Pair<String, JsonElement>) = outbox.add(id, null, mapOf(*values))

    suspend fun createPage(teamId: String, parentPageId: String? = null, title: String? = null): Page {
        val siblings = state.value.children(parentPageId ?: teamId)
        val body = JsonObject(mapOf("teamId" to js(teamId), "parentPageId" to (parentPageId?.let(::js) ?: JsonNull), "afterId" to (siblings.lastOrNull()?.id?.let(::js) ?: JsonNull)) + (title?.let { mapOf("title" to js(it)) } ?: emptyMap()))
        return api.post<PageAnswer>("$base/pages", body).page.also(::put)
    }

    suspend fun createDatabase(parentTeamId: String?, parentPageId: String?, inline: Boolean, title: String = ""): CollectionBundle {
        val parent = if (parentPageId != null) jsonOf("type" to js("page"), "pageId" to js(parentPageId)) else jsonOf("type" to js("team"), "teamId" to js(parentTeamId!!))
        return api.post<CollectionBundle>("$base/collections", jsonOf("parent" to parent, "inline" to js(inline), "title" to js(title))).also { refreshTree() }
    }

    suspend fun movePage(id: String, teamId: String, parentPageId: String?) {
        val body = JsonObject(mapOf("teamId" to js(teamId), "parentPageId" to (parentPageId?.let(::js) ?: JsonNull), "afterId" to (state.value.children(parentPageId ?: teamId).lastOrNull { it.id != id }?.id?.let(::js) ?: JsonNull)))
        api.post<JsonObject>("$base/pages/$id/move", body)
        refreshTree()
    }

    suspend fun duplicatePage(id: String): Page = api.post<DuplicateAnswer>("$base/pages/$id/duplicate", jsonOf("includeChildren" to js(true))).page.also { refreshTree() }

    suspend fun trashPage(id: String) {
        api.post<JsonObject>("$base/pages/$id/trash")
        stored.update { s -> s.copy(pages = s.pages.filter { it.id != id }, favorites = s.favorites.filter { it.pageId != id }) }
        databases.values.forEach { it.removeRows(setOf(id)) }
        refreshTree()
    }

    suspend fun restorePage(id: String) {
        api.post<JsonObject>("$base/pages/$id/restore")
        refreshTree()
    }

    suspend fun deleteForever(id: String) {
        api.delete("$base/pages/$id")
        local?.dropPage(id)
    }

    suspend fun trash(cursor: String? = null): TrashList = api.get("$base/trash?limit=50" + (cursor?.let { "&cursor=${encode(it)}" } ?: ""))

    private suspend fun readFavorites() = read<Favorites>("$base/favorites") { f -> stored.update { it.copy(favorites = f.items.sortedBy { x -> x.position }) } }

    suspend fun setFavorite(id: String, on: Boolean) {
        if (on) api.put<JsonObject>("$base/favorites/$id") else api.delete("$base/favorites/$id")
        readFavorites()
    }

    suspend fun search(text: String, titleOnly: Boolean = false, cursor: String? = null): SearchResult =
        api.get("$base/search?q=${encode(text)}&limit=30" + (if (titleOnly) "&titleOnly=true" else "") + (cursor?.let { "&cursor=${encode(it)}" } ?: ""))

    suspend fun collections(search: String = ""): List<CollectionRef> = api.get<CollectionList>("$base/collections?limit=50" + (if (search.isBlank()) "" else "&q=${encode(search)}")).items

    suspend fun templates(): List<PageTemplate> = api.get<PageTemplates>("$base/page-templates?zone=${encode(java.time.ZoneId.systemDefault().id)}").templates

    suspend fun applyTemplate(templateId: String, teamId: String, parentPageId: String?): Page {
        val body = JsonObject(mapOf("teamId" to js(teamId), "parentPageId" to (parentPageId?.let(::js) ?: JsonNull), "afterId" to JsonNull, "zone" to js(java.time.ZoneId.systemDefault().id)))
        return api.post<PageAnswer>("$base/page-templates/$templateId/pages", body).page.also { refreshTree() }
    }

    // Page bodies

    fun openPage(id: String, editable: Boolean): PageSession = PageSession(api, id, local, editable).also { it.open() }

    private val openPages = ConcurrentHashMap.newKeySet<String>()
    fun markOpen(id: String, open: Boolean) { if (open) openPages += id else openPages -= id }

    /** Sends page edits made offline, for pages that are not on screen. */
    private suspend fun sendUnsentPages() {
        for (id in local?.unsentPages().orEmpty()) {
            if (id in openPages) continue
            val session = PageSession(api, id, local)
            session.open()
            withTimeoutOrNull(20_000) { session.state.first { it.reason != null || (it.synced && !it.unsent) } }
            session.close()
        }
    }

    // Comments

    suspend fun comments(pageId: String, resolved: Boolean = false): List<CommentThread> = api.get<CommentThreads>("/api/v1/comments?pageId=$pageId&includeResolved=$resolved").threads

    suspend fun startThread(pageId: String, blockId: String?, body: CommentBody): CommentThread {
        val anchor = if (blockId == null) jsonOf("v" to js(1.0), "kind" to js("page")) else jsonOf("v" to js(1.0), "kind" to js("block"), "blockId" to js(blockId))
        return api.post<ThreadAnswer>("/api/v1/comments/threads", jsonOf("pageId" to js(pageId), "anchor" to anchor, "body" to body.toJson())).thread
    }

    suspend fun reply(threadId: String, body: CommentBody) { api.post<CommentAnswer>("/api/v1/comments/threads/$threadId/replies", jsonOf("body" to body.toJson())) }
    suspend fun resolve(threadId: String, resolved: Boolean) { api.post<ThreadAnswer>("/api/v1/comments/threads/$threadId/resolve", jsonOf("resolved" to js(resolved))) }
    suspend fun editComment(id: String, body: CommentBody) { api.patch<CommentAnswer>("/api/v1/comments/$id", jsonOf("body" to body.toJson())) }
    suspend fun deleteComment(id: String) = api.delete("/api/v1/comments/$id")

    // Inbox

    suspend fun notices(cursor: String? = null, archived: Boolean = false): Notices =
        api.get<Notices>("/api/v1/notifications?workspaceId=$workspaceId&limit=30&inviteNotices=true&archived=$archived" + (cursor?.let { "&cursor=${encode(it)}" } ?: ""))
            .also { n -> stored.update { it.copy(unread = n.unreadCount) } }

    suspend fun markRead(ids: List<String>?) {
        val which = if (ids == null) "all" to js(true) else "ids" to js(ids)
        val left = api.post<UnreadAnswer>("/api/v1/notifications/read", jsonOf("workspaceId" to js(workspaceId), which)).unreadCount
        stored.update { it.copy(unread = left) }
    }

    suspend fun archive(ids: List<String>) {
        val left = api.post<UnreadAnswer>("/api/v1/notifications/archive", jsonOf("workspaceId" to js(workspaceId), "ids" to js(ids))).unreadCount
        stored.update { it.copy(unread = left) }
    }
}

private fun CommentBody.toJson(): JsonElement = AppJson.encodeToJsonElement(CommentBody.serializer(), this)

private fun Page.with(values: Map<String, JsonElement>): Page = copy(
    title = if ("title" in values) values["title"].str.orEmpty() else title,
    icon = if ("icon" in values) values["icon"].str else icon,
    cover = if ("cover" in values) values["cover"].orNull() else cover,
    fullWidth = values["fullWidth"].bool ?: fullWidth,
    smallText = values["smallText"].bool ?: smallText,
)

/** A comment as typed, with `@Name` of the picked people turned into mentions. */
fun commentBody(text: String, mentions: Map<String, String>): CommentBody {
    val spans = ArrayList<CommentSpan>()
    var rest = text.trim()
    while (rest.isNotEmpty()) {
        val next = mentions.entries.mapNotNull { (name, id) -> rest.indexOf("@$name").takeIf { it >= 0 }?.let { Triple(it, name, id) } }.minWithOrNull(compareBy({ it.first }, { -it.second.length }))
        if (next == null) { spans += CommentSpan("text", rest); break }
        if (next.first > 0) spans += CommentSpan("text", rest.substring(0, next.first))
        spans += CommentSpan("mention", userId = next.third)
        rest = rest.substring(next.first + next.second.length + 1)
    }
    return CommentBody(spans = spans)
}
