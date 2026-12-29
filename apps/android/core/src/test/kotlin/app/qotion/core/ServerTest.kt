package app.qotion.core

import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import uniffi.qotion_doc.Style
import java.time.Instant
import java.time.ZoneId

/** Runs against a real Qotion server started with TEST_AUTH=1: ./gradlew :core:test -PqotionServer=http://localhost:4319 */
class ServerTest {
    @get:Rule val folder = TemporaryFolder()
    private val origin = System.getProperty("qotion.server").orEmpty()
    private val plain = Style(false, false, false, false, false, null, null, null)

    @Before fun needsServer() = assumeTrue("No server given", origin.isNotEmpty())

    private suspend fun signIn(name: String): Pair<Server, WorkspaceStore> {
        val server = Server(origin, folder.newFolder())
        server.text("POST", "/api/test/sign-in", jsonOf("email" to js("$name@test.local"), "name" to js(name)))
        val api = Api(server, server.accounts().single())
        val workspace = api.get<Workspaces>("/api/v1/workspaces").workspaces.firstOrNull()
            ?: api.post<JsonAnswer>("/api/v1/workspaces", jsonOf("name" to js("Native test"))).workspace
        return server to WorkspaceStore(api, workspace, LocalStore(folder.newFolder()))
    }

    @kotlinx.serialization.Serializable private data class JsonAnswer(val workspace: Workspace)

    private suspend fun <T> until(flow: kotlinx.coroutines.flow.StateFlow<T>, what: String, test: (T) -> Boolean): T =
        try { withTimeout(10_000) { flow.first(test) } } catch (e: Exception) { throw AssertionError("Never happened: $what. Last: ${flow.value.toString().take(600)}", e) }

    @Test fun `pages, live editing and offline edits`() = runBlocking {
        val (_, store) = signIn("nora")
        store.start()
        val loaded = until(store.state, "workspace loads") { it.loaded && it.teams.isNotEmpty() }
        val page = store.createPage(loaded.teams.first().id, title = "Written on a phone")
        until(store.state, "page in tree") { s -> s.page(page.id)?.title == "Written on a phone" }

        val phone = store.openPage(page.id, true)
        val tablet = PageSession(store.api, page.id, LocalStore(folder.newFolder()))
        tablet.open()
        until(phone.state, "phone syncs") { it.synced && !it.readOnly }
        until(tablet.state, "tablet syncs") { it.synced }
        val block = phone.state.value.blocks.first()
        phone.edit { replaceText(block.id, null, 0u, 0u, "Hello from Kotlin", plain) }
        until(tablet.state, "tablet sees the edit") { it.blocks.firstOrNull()?.runs?.joinToString("") { r -> r.text } == "Hello from Kotlin" }
        until(phone.state, "server confirms") { !it.unsent }

        // An edit made while offline goes out from the copy on the phone.
        val kept = LocalStore(folder.newFolder())
        val offline = PageSession(store.api, page.id, kept)
        offline.open()
        until(offline.state, "third device syncs") { it.synced }
        offline.close()
        kotlinx.coroutines.delay(300)
        val again = PageSession(store.api, page.id, kept)
        assertTrue(again.state.value.ready)
        again.edit { replaceText(block.id, null, 0u, 5u, "Bye", plain) }
        kotlinx.coroutines.delay(700)
        assertEquals(listOf(page.id), kept.unsentPages())
        again.open()
        until(tablet.state, "tablet sees the offline edit") { it.blocks.first().runs.joinToString("") { r -> r.text } == "Bye from Kotlin" }
        until(again.state, "server confirms the offline edit") { !it.unsent }

        store.changePage(page.id, "title" to js("Renamed"), "icon" to js("🌱"))
        assertEquals("Renamed", until(store.state, "title at once") { it.page(page.id)?.title == "Renamed" }.page(page.id)?.title)
        until(store.outbox.changes, "title sent") { it.isEmpty() }
        assertTrue(store.search("Renamed", titleOnly = true).hits.any { it.pageId == page.id })
        store.setFavorite(page.id, true)
        assertTrue(store.state.first { it.favorites.isNotEmpty() }.favorites.any { it.pageId == page.id })
        val file = store.api.upload(store.workspaceId, page.id, "note.txt", "text/plain", 5, "hello".toRequestBody())
        assertEquals("ready", file.status)
        val thread = store.startThread(page.id, block.id, commentBody("Look @nora!", mapOf("nora" to store.api.userId)))
        store.reply(thread.id, commentBody("Done", emptyMap()))
        assertEquals(listOf(2), store.comments(page.id).map { it.comments.size })
        store.trashPage(page.id)
        assertTrue(store.trash().items.any { it.id == page.id })
        store.deleteForever(page.id)
        listOf(phone, tablet, again).forEach { it.close() }
        store.close()
    }

    @Test fun databases() = runBlocking {
        val (_, store) = signIn("omar")
        store.start()
        val team = until(store.state, "workspace loads") { it.loaded && it.teams.isNotEmpty() }.teams.first()
        val made = store.createDatabase(team.id, null, inline = false, title = "Tasks")
        val db = store.database(made.collection.id)
        until(db.state, "database loads") { it.loaded && it.views.isNotEmpty() }
        val price = db.addProperty("Price", PropertyType.Number)
        db.addProperty("Status", PropertyType.Status)
        db.addProperty("Kind", PropertyType.Select, jsonOf("options" to kotlinx.serialization.json.JsonArray(emptyList())))
        val ready = until(db.state, "columns") { s -> s.defs.map { it.name }.containsAll(listOf("Price", "Status", "Kind")) }
        val kind = ready.defs.first { it.name == "Kind" }
        val option = db.addOption(kind.id, "Big")
        db.addProperty("Double", PropertyType.Formula, jsonOf("formulaVersion" to js(1.0), "expression" to js("prop(\"${price.def!!.id}\") * 2")))

        val ctx = QueryContext(Instant.now(), ZoneId.of("America/Denver"))
        val view = db.state.value.views.first()
        db.editView(view.config.id) { it.withFilter(Filter.Group(false, listOf(Filter.Rule(kind.id, "enum_is", jsonOf("type" to js("option"), "optionId" to js(option.id)))))) }
        val filtered = until(db.state, "filter shows at once") { it.view(view.config.id)?.config?.filter != null }.view(view.config.id)!!.config
        val row = db.addRow(filtered, ctx, mapOf(db.state.value.titleDef!!.id to richText("First")))
        assertEquals(option.id, row.props[kind.id].str)
        db.setValue(row.id, price.def!!.id, js(21.0))
        until(store.outbox.changes, "value sent") { it.isEmpty() }
        val s = until(db.state, "value kept") { it.row(row.id)?.props?.get(price.def!!.id).num == 21.0 && it.row(row.id)!!.version > row.version }
        assertEquals(42.0, cellValue(s.row(row.id)!!, s.defs.first { it.name == "Double" }.id, s.schema).num)

        // The view was saved: another device reads the same filter.
        until(db.state, "view saved") { it.view(view.config.id)!!.version > view.version }
        val other = WorkspaceStore(store.api, store.state.value.workspace, null).database(made.collection.id)
        assertEquals(filtered.filter, until(other.state, "second device") { it.loaded && it.views.isNotEmpty() }.views.first().config.filter)
        val board = db.addView("Board", ViewType.Board, jsonOf("group" to jsonOf("propertyId" to js(kind.id), "hideEmpty" to js(false), "sort" to js("manual"))))
        assertEquals(ViewType.Board, board.config.type)
        db.trashRow(row.id)
        until(db.state, "row gone") { it.row(row.id) == null }
        store.trashPage(made.collection.id)
        store.close()
    }
}
