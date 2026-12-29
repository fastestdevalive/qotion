package app.qotion.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

data class DatabaseState(
    val collection: Collection? = null,
    val properties: List<Property> = emptyList(),
    val views: List<View> = emptyList(),
    /** In the database's own order. */
    val rows: List<Row> = emptyList(),
    /** Titles and icons of linked pages. */
    val related: Map<String, RelatedRef> = emptyMap(),
    val loaded: Boolean = false,
    /** More rows exist than the app loads. */
    val truncated: Boolean = false,
    val problem: String? = null,
) {
    val defs: List<PropertyDef> by lazy { properties.mapNotNull { it.def } }
    val schema: Schema by lazy { defs.toSchema() }
    val titleDef: PropertyDef? by lazy { defs.find { it.type == PropertyType.Title } }
    fun view(id: String?): View? = views.find { it.config.id == id } ?: views.firstOrNull()
    fun row(id: String): Row? = rowById[id]
    private val rowById by lazy { rows.associateBy { it.id } }
}

/** A database on the phone: its columns, views and rows, with this person's own changes shown right away. */
class Database(
    private val api: Api, private val workspaceId: String, val id: String, private val viewId: String?, private val scope: CoroutineScope,
    private val local: LocalStore?, private val outbox: Outbox, private val report: (ApiException) -> Unit,
) {
    private val base = "/api/v1/workspaces/$workspaceId"
    private val stored = MutableStateFlow(DatabaseState())
    private val writing = Mutex()
    private val loading = Mutex()

    /** What to show: the server's rows with the changes still on their way laid over them. */
    val state: StateFlow<DatabaseState> = combine(stored, outbox.changes) { s, changes ->
        val mine = changes.filter { it.collectionId == id }.groupBy { it.targetId }
        if (mine.isEmpty()) s else s.copy(rows = s.rows.map { row -> mine[row.id]?.fold(row) { r, c -> r.copy(props = r.props + c.values) } ?: row })
    }.stateIn(scope, SharingStarted.Eagerly, DatabaseState())

    /** The database as of this moment. [state] follows a little later. */
    val now: DatabaseState get() = stored.value

    private val bundlePath = "$base/collections/$id" + (viewId?.let { "?viewId=$it" } ?: "")
    private val rowsKey = "$base/collections/$id/rows"

    private fun show(bundle: CollectionBundle) = stored.update {
        it.copy(collection = bundle.collection, properties = bundle.properties.sortedBy { p -> p.position }, views = bundle.views.sortedBy { v -> v.position }, problem = null)
    }

    private fun show(rows: RowsPage) = stored.update {
        it.copy(rows = rows.rows.sortedBy { r -> r.position }, related = it.related + rows.related.associateBy { r -> r.id }, truncated = rows.truncated, loaded = true)
    }

    suspend fun load() = loading.withLock {
        if (!stored.value.loaded) {
            local?.read(bundlePath)?.let { runCatching { AppJson.decodeFromString<CollectionBundle>(it) }.getOrNull() }?.let(::show)
            local?.read(rowsKey)?.let { runCatching { AppJson.decodeFromString<RowsPage>(it) }.getOrNull() }?.let(::show)
        }
        try {
            val text = api.text("GET", bundlePath)
            show(AppJson.decodeFromString<CollectionBundle>(text))
            local?.keep(bundlePath, text)
            val rows = ArrayList<Row>()
            val related = ArrayList<RelatedRef>()
            var cursor: String? = null
            var truncated = false
            do {
                val page = api.get<RowsPage>("$base/collections/$id/rows?limit=1000" + (cursor?.let { "&cursor=${encode(it)}" } ?: ""))
                rows += page.rows
                related += page.related
                truncated = truncated || page.truncated
                val next = page.nextCursor.takeIf { it != cursor && page.rows.isNotEmpty() }
                cursor = next
            } while (cursor != null && rows.size < MAX_ROWS)
            val all = RowsPage(rows, truncated = truncated || cursor != null, related = related.distinctBy { it.id })
            show(all)
            local?.keep(rowsKey, AppJson.encodeToString(RowsPage.serializer(), all))
        } catch (e: ApiException) {
            if (e.status == 403 || e.status == 404) {
                local?.drop(bundlePath)
                local?.drop(rowsKey)
                stored.value = DatabaseState(loaded = true, problem = "You can't open this database. It may have been deleted, or you may need access.")
            } else if (!stored.value.loaded) {
                stored.update { it.copy(problem = e.message) }
            }
        }
    }

    private suspend fun fetchRow(rowId: String) {
        val page = api.get<RowsPage>("$base/collections/$id/rows?ids=$rowId")
        remember(page.related)
        page.rows.firstOrNull()?.let(::put) ?: stored.update { it.copy(rows = it.rows.filter { r -> r.id != rowId }) }
    }

    private fun remember(refs: List<RelatedRef>) { if (refs.isNotEmpty()) stored.update { it.copy(related = it.related + refs.associateBy { r -> r.id }) } }

    private fun put(row: Row) = stored.update { s ->
        val old = s.row(row.id)
        if (old != null && old.version > row.version) s
        else s.copy(rows = (s.rows.filter { it.id != row.id } + row).sortedBy { it.position })
    }

    /** The server's news about this database. */
    fun onEvent(name: String, event: JsonObject) {
        when (name) {
            "row.created", "row.updated", "row.moved" -> event["rowId"].str?.let(::refreshRow)
            "property.created", "property.updated", "property.deleted", "view.created", "view.updated", "view.deleted", "collection.updated" -> refresh()
        }
    }

    fun refreshRow(rowId: String) { scope.launch(Dispatchers.IO) { quietly { fetchRow(rowId) } } }
    fun refresh() { scope.launch(Dispatchers.IO) { load() } }
    fun removeRows(ids: Set<String>) = stored.update { it.copy(rows = it.rows.filter { r -> r.id !in ids }) }

    private suspend fun quietly(work: suspend () -> Unit) { try { work() } catch (_: ApiException) { } }

    // Changes

    fun setValue(rowId: String, propertyId: String, value: JsonElement?) = outbox.add(rowId, id, mapOf(propertyId to (value ?: JsonNull)))

    internal suspend fun sendRow(change: Outbox.Change) {
        val answer = api.patch<RowAnswer>("$base/rows/${change.targetId}", jsonOf("props" to JsonObject(change.values)))
        remember(answer.related)
        put(answer.row)
    }

    /** Adds a row the view will show. [values] win over what its filter asks for. */
    suspend fun addRow(view: ViewConfig?, ctx: QueryContext, values: Map<String, JsonElement> = emptyMap(), afterRowId: String? = null, templateId: String? = null): Row {
        val s = now
        val under = statusDefaults(s.defs)
        val wanted = defaultsFromFilter(view?.filter, s.schema, ctx, under = under, over = values) + values
        val body = jsonOf("props" to JsonObject(wanted), "afterRowId" to afterRowId?.let(::js), "templateId" to templateId?.let(::js))
        val answer = api.post<RowAnswer>("$base/collections/$id/rows", body)
        remember(answer.related)
        put(answer.row)
        return answer.row
    }

    suspend fun moveRow(rowId: String, afterRowId: String?, beforeRowId: String?) {
        val move = jsonOf("afterRowId" to (afterRowId?.let(::js) ?: JsonNull), "beforeRowId" to (beforeRowId?.let(::js) ?: JsonNull))
        put(api.patch<RowAnswer>("$base/rows/$rowId", jsonOf("move" to move)).row)
    }

    suspend fun trashRow(rowId: String) {
        api.post<JsonObject>("$base/pages/$rowId/trash")
        removeRows(setOf(rowId))
    }

    /** Changes a view on screen now and on the server after. When someone else changed it meanwhile, the change is made again on theirs. */
    fun editView(viewId: String, change: (ViewConfig) -> ViewConfig) {
        stored.update { s -> s.copy(views = s.views.map { if (it.config.id == viewId) it.copy(rawConfig = change(it.config).doc) else it }) }
        scope.launch(Dispatchers.IO) {
            writing.withLock {
                try {
                    val mine = now.view(viewId) ?: return@withLock
                    val saved = try {
                        api.put<ViewAnswer>("$base/views/$viewId", jsonOf("config" to mine.rawConfig), mine.version).view
                    } catch (e: ApiException) {
                        if (e.code != "STALE_VERSION") throw e
                        val theirs = api.get<CollectionBundle>(bundlePath).views.find { it.config.id == viewId } ?: throw e
                        api.put<ViewAnswer>("$base/views/$viewId", jsonOf("config" to change(theirs.config).doc), theirs.version).view
                    }
                    // Keep edits made while this one was on its way; only the version is new for them.
                    stored.update { s -> s.copy(views = s.views.map { v -> if (v.config.id != viewId) v else if (v.rawConfig == mine.rawConfig) saved else v.copy(version = saved.version) }) }
                } catch (e: ApiException) {
                    report(e)
                    load()
                }
            }
        }
    }

    suspend fun addView(name: String, type: ViewType, config: JsonObject? = null): View {
        val visible = js(now.defs.map { it.id })
        val body = jsonOf("name" to js(name), "type" to js(type.key), "config" to (config ?: jsonOf("visible" to visible)), "afterViewId" to (now.views.lastOrNull()?.config?.id?.let(::js) ?: JsonNull))
        val view = api.post<ViewAnswer>("$base/collections/$id/views", body).view
        stored.update { it.copy(views = it.views + view) }
        return view
    }

    suspend fun duplicateView(viewId: String): View = api.post<ViewAnswer>("$base/views/$viewId/duplicate").view.also { v -> stored.update { it.copy(views = (it.views + v).sortedBy { x -> x.position }) } }

    suspend fun deleteView(viewId: String) {
        api.delete("$base/views/$viewId")
        stored.update { it.copy(views = it.views.filter { v -> v.config.id != viewId }) }
    }

    suspend fun addProperty(name: String, type: PropertyType, config: JsonObject? = null): Property {
        val made = api.post<PropertyAnswer>("$base/collections/$id/properties", jsonOf("name" to js(name), "type" to js(type.key), "config" to config, "showInViews" to js(true))).property
        load()
        return made
    }

    suspend fun saveProperty(propertyId: String, name: String, type: PropertyType, config: JsonObject) {
        val current = now.properties.find { it.def?.id == propertyId } ?: return
        try {
            val saved = api.put<PropertyAnswer>("$base/properties/$propertyId", jsonOf("name" to js(name), "type" to js(type.key), "config" to config), current.version)
            stored.update { s -> s.copy(properties = s.properties.map { if (it.def?.id == propertyId) saved.property else it }) }
            if (saved.convertedRows > 0) load()
        } catch (e: ApiException) {
            load()
            throw e
        }
    }

    suspend fun deleteProperty(propertyId: String) {
        api.delete("$base/properties/$propertyId")
        load()
    }

    /** Adds an option to a select, multi-select or status, and returns it. */
    suspend fun addOption(propertyId: String, name: String): SelectOption {
        val def = now.schema.getValue(propertyId)
        val used = def.options.map { it.color }.toSet()
        val option = SelectOption(java.util.UUID.randomUUID().toString(), name.trim().take(100), OPTION_COLORS.firstOrNull { it !in used } ?: OPTION_COLORS[def.options.size % OPTION_COLORS.size])
        saveOptions(def, def.options + option)
        return option
    }

    /** Saves the options in this order. A status option keeps its group; a new one goes to the first. */
    suspend fun saveOptions(def: PropertyDef, options: List<SelectOption>) {
        var config = def.config.with("options" to kotlinx.serialization.json.JsonArray(options.map { it.toJson() }))
        if (def.type == PropertyType.Status) {
            val grouped = def.statusGroups.flatMap { it.optionIds }.toSet()
            val groups = def.statusGroups.mapIndexed { i, g ->
                g.copy(optionIds = options.filter { it.id in g.optionIds || (i == 0 && it.id !in grouped) }.map { it.id })
            }
            config = config.with("groups" to kotlinx.serialization.json.JsonArray(groups.map { it.toJson() }))
            if (config["defaultOptionId"].str.let { d -> d != null && options.none { it.id == d } }) config = config.with("defaultOptionId" to null)
        }
        saveProperty(def.id, def.name, def.type, config)
    }

    suspend fun setDescription(text: String) {
        val saved = api.patch<Collection>("$base/collections/$id", jsonOf("description" to js(text)))
        stored.update { it.copy(collection = saved) }
    }

    suspend fun templates(): RowTemplates = api.get("$base/collections/$id/templates")

    /** Pages of a linked database, for choosing one. */
    suspend fun candidates(collectionId: String, search: String): List<RelatedRef> =
        api.get<RelatedRefs>("$base/collections/$collectionId/row-refs?limit=50" + (if (search.isBlank()) "" else "&q=${encode(search.trim())}")).refs.also(::remember)

    companion object {
        const val MAX_ROWS = 5_000
        val OPTION_COLORS = listOf("gray", "blue", "green", "yellow", "orange", "red", "pink", "purple", "brown", "default")
    }
}

fun encode(text: String): String = java.net.URLEncoder.encode(text, "UTF-8")
