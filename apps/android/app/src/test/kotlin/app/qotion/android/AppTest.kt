package app.qotion.android

import androidx.compose.ui.input.key.Key
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import app.qotion.core.*
import com.github.takahirom.roborazzi.captureScreenRoboImage
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import uniffi.qotion_doc.Embed
import uniffi.qotion_doc.PropValue
import java.io.File
import java.time.LocalDate

/**
 * Uses the app the way a person does, against a real Qotion server started with TEST_AUTH=1, and keeps pictures of the screens:
 * ./gradlew :app:testDebugUnitTest -PqotionServer=http://localhost:4319
 */
@RunWith(RobolectricTestRunner::class)
@OptIn(ExperimentalTestApi::class)
abstract class AppDriver {
    @get:Rule val app = createAndroidComposeRule<MainActivity>()
    protected val origin = System.getProperty("qotion.server").orEmpty()
    private val name = "ada" + kotlin.random.Random.nextInt(1_000_000)
    protected lateinit var store: WorkspaceStore
    protected lateinit var tasks: String
    protected lateinit var trip: String

    @Before fun needsServer() = assumeTrue("No server given", origin.isNotEmpty())

    /** What another device of the same person put there. */
    private fun fill() = runBlocking {
        val server = Server(origin, File(app.activity.cacheDir, "other"))
        server.text("POST", "/api/test/sign-in", jsonOf("email" to js("$name@test.local"), "name" to js("Ada Byron")))
        val api = Api(server, server.accounts().single())
        val workspace = api.get<Workspaces>("/api/v1/workspaces").workspaces.firstOrNull() ?: AppJson.decodeFromJsonElement(Workspace.serializer(), AppJson.parseToJsonElement(api.text("POST", "/api/v1/workspaces", jsonOf("name" to js("Analytical Engines")))).obj!!["workspace"]!!)
        store = WorkspaceStore(api, workspace, null)
        store.start()
        val team = withTimeout(10_000) { store.state.first { it.loaded && it.teams.isNotEmpty() } }.teams.first()
        val made = store.createDatabase(team.id, null, false, "Launch tasks")
        tasks = made.collection.id
        val db = store.database(tasks)
        db.load()
        val status = db.addProperty("Status", PropertyType.Status).def!!
        val area = db.addProperty("Area", PropertyType.MultiSelect, jsonOf("options" to js(emptyList()))).def!!
        val due = db.addProperty("Due", PropertyType.Date).def!!
        val cost = db.addProperty("Cost", PropertyType.Number).def!!
        val who = db.addProperty("Owner", PropertyType.Person).def!!
        val options = db.now.schema.getValue(status.id).options
        val areas = listOf("Design", "Build", "Writing").map { db.addOption(area.id, it).id }
        val title = db.now.titleDef!!.id
        val ctx = QueryContext(java.time.Instant.now(), java.time.ZoneId.systemDefault())
        listOf("Draft the welcome page", "Pick launch colours", "Fix the sync bug", "Record a short demo", "Write release notes", "Invite the first testers", "Plan the launch call").forEachIndexed { i, text ->
            db.addRow(null, ctx, mapOf(title to richText(text), status.id to js(options[i % options.size].id), area.id to js(listOf(areas[i % 3])), due.id to DateValue(LocalDate.now().plusDays(i * 2L - 3).toString()).toJson(), cost.id to js(40.0 * i + 15), who.id to js(listOf(api.userId))))
        }
        db.addView("Board", ViewType.Board, jsonOf("visible" to js(listOf(title, area.id, due.id, who.id)), "group" to jsonOf("propertyId" to js(status.id), "hideEmpty" to js(false), "sort" to js("manual"))))
        db.addView("Calendar", ViewType.Calendar, jsonOf("visible" to js(listOf(title)), "calendarBy" to js(due.id)))
        val page = store.createPage(team.id, title = "Trip to Lisbon")
        trip = page.id
        store.createPage(team.id, page.id, "Packing list")
        store.changePage(page.id, "icon" to js("🌍"), "cover" to jsonOf("v" to js(1.0), "kind" to js("gallery"), "id" to js("ocean")))
        val session = store.openPage(page.id, true)
        withTimeout(10_000) { session.state.first { it.synced } }
        val editor = EditorState(session, store)
        fun block(kind: String, text: String, props: Map<String, PropValue> = emptyMap(), after: String? = editor.blocks.lastOrNull()?.id): String {
            val id = editor.edit { insertAfter(after, kind, props) }!!
            if (text.isNotEmpty()) editor.edit { replaceText(id, null, 0u, 0u, text, PLAIN) }
            return id
        }
        val first = editor.blocks.first().id
        val intro = block("paragraph", "Four days in May, with plenty of time to walk. Check the ferry times before booking.")
        editor.edit { format(intro, null, 0u, 16u, uniffi.qotion_doc.StyleChange.Bold(true)); format(intro, null, 57u, 68u, uniffi.qotion_doc.StyleChange.Link("https://example.com/ferry")); insertEmbed(intro, null, 84u, Embed.User(api.userId)) }
        editor.edit { delete(listOf(first)) }
        block("heading", "Before we go", mapOf("level" to PropValue.Number(2)))
        block("checkListItem", "Book the flights", mapOf("checked" to PropValue.Flag(true)))
        block("checkListItem", "Reserve the guest house")
        block("bulletListItem", "Bring the good camera")
        editor.edit { indent(block("bulletListItem", "and both lenses")) }
        block("numberedListItem", "Walk to the castle")
        block("numberedListItem", "Tram 28 to the river")
        block("callout", "Shops close early on Sunday.")
        block("quote", "Not all who wander are lost.")
        block("codeBlock", "for day in trip:\n    walk(day)", mapOf("language" to PropValue.Text("python")))
        block("toggleListItem", "Restaurants")
        block("divider", "")
        val table = block("table", "")
        editor.edit { replaceText(table, uniffi.qotion_doc.CellRef(0u, 0u), 0u, 0u, "Day", PLAIN); replaceText(table, uniffi.qotion_doc.CellRef(0u, 1u), 0u, 0u, "Plan", PLAIN) }
        val inline = store.createInlineDatabase(page.id, ViewType.Table)
        block("databaseView", "", mapOf("databaseId" to PropValue.Text(inline.first), "viewId" to PropValue.Text(inline.second)))
        block("paragraph", "See you there.")
        withTimeout(10_000) { session.state.first { !it.unsent }; store.outbox.changes.first { it.isEmpty() } }
        session.close()
    }

    protected fun waitText(text: String) = app.waitUntilAtLeastOneExists(hasText(text, substring = true), 15_000)
    protected fun waitFor(what: String, test: () -> Boolean) = app.waitUntil(what, 15_000, test)
    protected fun tap(text: String) = click(app.onAllNodesWithText(text, substring = true).onFirst())
    protected fun press(label: String) = click(app.onAllNodes(hasContentDescription(label)).onFirst())
    protected fun click(button: SemanticsNodeInteraction) {
        try { button.performScrollTo() } catch (e: AssertionError) { /* not in a scrolling row */ }
        button.performClick()
    }
    protected fun shot(name: String) {
        app.waitForIdle()
        captureScreenRoboImage(System.getProperty("screens") + "/$name.png")
    }

    protected fun signIn() {
        fill()
        waitText("Connect to Qotion")
        shot("01-connect")
        app.onNode(hasSetTextAction()).performTextInput(origin.removePrefix("http://"))
        tap("Continue")
        waitText("Test sign-in")
        shot("02-sign-in")
        app.onNode(hasSetTextAction()).performTextInput("$name@test.local")
        app.onNodeWithText("Test sign-in").performClick()
        waitText("Trip to Lisbon")
        shot("03-home")
    }

    protected fun SemanticsNodeInteraction.setCaret(at: TextRange) { performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.SetSelection) { it(at.start, at.end, true) }; app.waitForIdle() }
    protected fun focused() = app.onNode(isFocused())
    protected fun type(text: String) { focused().performTextInput(text); app.waitForIdle() }
    /** Waits until the other device has this text on the page, as `kind: text` lines. */
    protected fun waitOnServer(what: String, test: (List<String>) -> Boolean) = runBlocking {
        val session = store.openPage(trip, false)
        try { withTimeout(10_000) { session.state.first { s -> test(s.blocks.map { b -> b.kind + ": " + b.text }) } } }
        catch (e: Exception) { throw AssertionError("$what. The page has:\n" + session.state.value.blocks.joinToString("\n") { it.kind + ": " + it.text }) }
        finally { session.close() }
    }

    protected fun closeSheet() {
        // A sheet can sit on top of the list it was opened from.
        repeat(3) { if (app.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty()) return
            app.onAllNodes(SemanticsMatcher.keyIsDefined(androidx.compose.ui.semantics.SemanticsActions.Dismiss) and hasAnyAncestor(isDialog())).onLast().performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.Dismiss)
            app.waitForIdle() }
        waitFor("the sheet to close") { app.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty() }
    }
    protected fun back() { app.runOnUiThread { app.activity.onBackPressedDispatcher.onBackPressed() }; app.waitForIdle() }
}

class WritingTest : AppDriver() {
    @Test fun `writes on a page`() {
        signIn()
        tap("Trip to Lisbon")
        waitText("Reserve the guest house")
        shot("04-page")
        tap("Reserve the guest house")
        waitFor("bar") { app.onAllNodes(hasContentDescription("Hide keyboard")).fetchSemanticsNodes().isNotEmpty() }
        focused().setCaret(TextRange("Reserve the guest house".length + 1))
        type(" today")
        type("\n")
        type("Ask about breakfast")
        waitOnServer("Enter makes another to-do") { l -> l.indexOf("checkListItem: Reserve the guest house today").let { it >= 0 && l[it + 1] == "checkListItem: Ask about breakfast" } }
        type("\n")
        type("\n") // an empty list item turns into text
        type("#")
        type("#")
        type(" ")
        type("Food")
        waitOnServer("## makes a heading") { "heading: Food" in it }
        shot("05-editing")
        type("\n")
        type("Try the ")
        press("Bold")
        type("custard")
        type(" ")
        type("@")
        waitText("Tomorrow")
        shot("06-mention")
        tap("Tomorrow")
        waitOnServer("a mention") { l -> l.any { it.startsWith("paragraph: Try the custard \uFFFC") } }
        // Backspace at the start joins the two lines.
        focused().setCaret(TextRange(1))
        focused().performKeyInput { pressKey(Key.Backspace) }
        waitOnServer("Backspace joins lines") { l -> l.any { it.startsWith("heading: FoodTry the custard") } }
        press("Undo")
        waitOnServer("Undo") { "heading: Food" in it }
        type("\n")
        type("/")
        waitText("To-do list")
        shot("07-slash")
        type("quo")
        app.onAllNodesWithText("Quote").onFirst().performClick()
        type("Said the waiter")
        waitOnServer("a quote from the menu") { "quote: Said the waiter" in it }
        press("Insert block")
        waitText("Bulleted list")
        shot("08-insert")
        tap("Divider")
        waitOnServer("a divider") { l -> l.indexOf("quote: Said the waiter").let { it >= 0 && l[it + 1].startsWith("divider") } }
        press("Hide keyboard")
        app.onAllNodes(hasScrollToIndexAction()).onFirst().performScrollToNode(hasText("See you there."))
        waitText("New database")
        shot("09-page-end")
        press("Comments")
        waitText("No comments on this page")
        app.onAllNodes(hasSetTextAction()).filterToOne(hasAnyAncestor(isDialog())).performTextInput("Shall we add a day?")
        press("Send")
        waitText("Shall we add a day?")
        shot("10-comments")
        closeSheet()
        back()
    }
}

class DatabaseTest : AppDriver() {
    @Test fun `works in a database`() {
        signIn()
        waitText("Launch tasks")
        tap("Launch tasks")
        waitText("Fix the sync bug")
        shot("11-table")
        press("Filter")
        tap("Add a filter")
        app.onAllNodes(hasText("Area") and hasAnyAncestor(isDialog())).onFirst().performClick()
        waitText("is not empty")
        shot("12-filter")
        app.onAllNodes(hasText("Design") and hasAnyAncestor(isDialog())).onFirst().performClick()
        waitFor("filtered") { app.onAllNodesWithText("Fix the sync bug").fetchSemanticsNodes().isEmpty() }
        closeSheet()
        shot("13-filtered")
        tap("Table")
        waitText("Add a view")
        shot("14-views")
        tap("Board")
        waitText("Fix the sync bug")
        shot("15-board")
        tap("Board")
        waitText("Add a view")
        tap("Calendar")
        waitText("Today")
        shot("16-calendar")
        tap("Calendar")
        waitText("Add a view")
        tap("Board")
        waitText("Fix the sync bug")
        tap("Fix the sync bug")
        waitText("Owner")
        shot("17-row")
        tap("Cost")
        app.onAllNodes(hasSetTextAction() and hasAnyAncestor(isDialog())).onFirst().performTextReplacement("99.5")
        app.onNode(hasText("Done") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        waitText("99.5")
        tap("Due")
        waitText("Include time")
        shot("18-date")
        closeSheet()
        runBlocking { withTimeout(10_000) { store.database(tasks).state.first { s -> s.rows.any { it.title == "Fix the sync bug" && it.props.values.any { v -> v.num == 99.5 } } } } }
        back()
        back()
    }
}

class OtherScreensTest : AppDriver() {
    @Test fun `searches and settles in`() {
        signIn()
        press("Search")
        waitText("Recently changed")
        app.onNode(hasSetTextAction()).performTextInput("Lisbon")
        waitText("Trip to Lisbon")
        // The server indexes a page's text a little after it is written.
        runBlocking { withTimeout(10_000) { while (store.search("lenses").hits.isEmpty()) delay(200) } }
        app.onNode(hasSetTextAction()).performTextReplacement("lenses")
        waitText("both")
        shot("19-search")
        back()
        press("Inbox")
        waitText("caught up")
        shot("20-inbox")
        back()
        tap("Settings")
        tap("Dark")
        shot("21-settings-dark")
        back()
        shot("22-home-dark")
        tap("Trip to Lisbon")
        waitText("Before we go")
        shot("23-page-dark")
        back()
        tap("Launch tasks")
        waitText("Record a short demo")
        shot("24-table-dark")
    }
}
