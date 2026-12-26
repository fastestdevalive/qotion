package app.qotion.android

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.draganddrop.dragAndDropSource
import androidx.compose.foundation.draganddrop.dragAndDropTarget
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draganddrop.DragAndDropEvent
import androidx.compose.ui.draganddrop.DragAndDropTarget
import androidx.compose.ui.draganddrop.DragAndDropTransferData
import androidx.compose.ui.draganddrop.toAndroidDragEvent
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.qotion.core.Calculate
import app.qotion.core.Cover
import app.qotion.core.Database
import app.qotion.core.DatabaseState
import app.qotion.core.DateValue
import app.qotion.core.Names
import app.qotion.core.PropertyDef
import app.qotion.core.PropertyType
import app.qotion.core.QueryContext
import app.qotion.core.Row
import app.qotion.core.RowGroup
import app.qotion.core.View
import app.qotion.core.ViewConfig
import app.qotion.core.ViewType
import app.qotion.core.WorkspaceStore
import app.qotion.core.bool
import app.qotion.core.cellValue
import app.qotion.core.filesOf
import app.qotion.core.formatDateMedium
import app.qotion.core.formatValue
import app.qotion.core.groupRows
import app.qotion.core.isEmptyValue
import app.qotion.core.parseDateValue
import app.qotion.core.quickFilterGroup
import app.qotion.core.runQuery
import app.qotion.core.str
import app.qotion.core.strings
import app.qotion.core.weekStart
import app.qotion.core.zoneOf
import coil3.compose.AsyncImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonElement
import uniffi.qotion_doc.Block
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.format.TextStyle
import java.util.Locale

/** Part of a database on screen. A full page puts them in a lazy list, a database inside a page in a plain column. */
class Piece(val key: String, val content: @Composable () -> Unit)

sealed interface DbSheet {
    data object Views : DbSheet
    data object Filters : DbSheet
    data object Sorts : DbSheet
    data object Settings : DbSheet
    data object Properties : DbSheet
    data class Property(val id: String) : DbSheet
    data object NewProperty : DbSheet
    data class Cell(val rowId: String, val propertyId: String) : DbSheet
    data class RowMenu(val rowId: String) : DbSheet
    data class Total(val propertyId: String) : DbSheet
}

/** What one shown database is doing on this phone: which view, the search text, the open sheet. */
@Stable class DbUi(startView: String?) {
    var viewId by mutableStateOf(startView)
    var searching by mutableStateOf(false)
    var search by mutableStateOf("")
    var sheet by mutableStateOf<DbSheet?>(null)
    var limit by mutableIntStateOf(50)
    var month by mutableStateOf(YearMonth.now())
    var day by mutableStateOf<LocalDate?>(null)
    val quick = mutableStateMapOf<String, List<String>>()
    val folded = mutableStateMapOf<String, Boolean>()
}

/** Monday, as in the web app, so "this week" means the same rows. */
const val firstDayOfWeek = 1

@Composable fun rememberQueryContext(store: WorkspaceStore, related: Map<String, app.qotion.core.RelatedRef>): QueryContext {
    val state by store.state.collectAsStateWithLifecycle()
    var now by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(Unit) { while (true) { delay(60_000); now = Instant.now() } }
    return remember(now, state.members, related) { QueryContext(now, ZoneId.systemDefault(), firstDayOfWeek, store.api.userId, state.people, related.mapValues { it.value.title }) }
}

val typeIcons: Map<PropertyType, ImageVector> by lazy {
    mapOf(
        PropertyType.Title to Icons.Page, PropertyType.Text to Icons.Lines, PropertyType.Number to Icons.Hash, PropertyType.Select to Icons.Select, PropertyType.MultiSelect to Icons.Bullets,
        PropertyType.Status to Icons.Status, PropertyType.Date to Icons.Calendar, PropertyType.Person to Icons.Person, PropertyType.Files to Icons.Paperclip, PropertyType.Checkbox to Icons.Checkbox,
        PropertyType.Url to Icons.Link, PropertyType.Email to Icons.At, PropertyType.Phone to Icons.Phone, PropertyType.Formula to Icons.Sigma, PropertyType.Relation to Icons.ArrowUpRight,
        PropertyType.Rollup to Icons.Search, PropertyType.CreatedTime to Icons.Clock, PropertyType.LastEditedTime to Icons.Clock, PropertyType.CreatedBy to Icons.Person, PropertyType.LastEditedBy to Icons.Person,
    )
}
val viewIcons: Map<ViewType, ImageVector> by lazy { mapOf(ViewType.Table to Icons.Table, ViewType.Board to Icons.Board, ViewType.Calendar to Icons.Calendar, ViewType.List to Icons.List) }
fun iconOf(type: PropertyType) = typeIcons[type] ?: Icons.Page
fun iconOf(type: ViewType) = viewIcons[type] ?: Icons.Table

/** A value as shown in a table, a card or a row's page. */
@OptIn(ExperimentalLayoutApi::class)
@Composable fun ValueView(def: PropertyDef, value: JsonElement?, state: DatabaseState, ctx: QueryContext, store: WorkspaceStore, wrap: Boolean = false, small: Boolean = false) {
    if (def.type != PropertyType.Checkbox && isEmptyValue(def, value)) return
    val size = if (small) 14 else 15
    val holder: @Composable (@Composable () -> Unit) -> Unit = { inner -> if (wrap) FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) { inner() } else Row(horizontalArrangement = Arrangement.spacedBy(5.dp)) { inner() } }
    when (def.type) {
        PropertyType.Select -> def.option(value.str)?.let { Pill(it) }
        PropertyType.Status -> def.option(value.str)?.let { Pill(it, dot = true) }
        PropertyType.MultiSelect -> holder { def.picked(value).forEach { Pill(it) } }
        PropertyType.Checkbox -> Tick(value.bool == true, 17)
        PropertyType.Person -> holder { value.strings.forEach { Person(ctx.people[it], it, size) } }
        PropertyType.CreatedBy, PropertyType.LastEditedBy -> value.str?.let { Person(ctx.people[it], it, size) }
        PropertyType.Relation -> holder {
            value.strings.forEach { id ->
                val ref = state.related[id]
                Row(horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) { PageIcon(ref?.icon, 15.dp); T(ref?.title?.ifEmpty { "New page" } ?: "No access", size = size, lines = 1) }
            }
        }
        PropertyType.Files -> holder {
            filesOf(value).forEach { f ->
                val url = if (f.fileId != null) store.fileUrl(f.fileId!!) else f.url.orEmpty()
                if (f.isImage && url.isNotEmpty()) AsyncImage(fileModel(store, url), f.name, Modifier.size(if (wrap) 56.dp else 24.dp).clip(RoundedCornerShape(3.dp)), contentScale = ContentScale.Crop)
                else Row(Modifier.clip(RoundedCornerShape(3.dp)).background(colors.hover).padding(horizontal = 5.dp)) { T(f.name, size = 13, lines = 1) }
            }
        }
        PropertyType.Url -> T(value.str.orEmpty().removePrefix("https://").removeSuffix("/"), size = size, color = colors.text2, lines = if (wrap) 4 else 1)
        else -> T(formatValue(def, value, ctx.zone, Names(ctx.people, ctx.related)), size = size, lines = if (wrap) 20 else 1)
    }
}

fun WorkspaceStore.fileUrl(fileId: String) = "/api/v1/files/$fileId"

@Composable fun Person(name: String?, id: String, size: Int = 15) = Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) { Avatar(name, 18.dp, id); T(name ?: "Someone", size = size, lines = 1) }

/** The query a view asks for, run on this phone. */
@Composable fun rowsOf(state: DatabaseState, view: ViewConfig?, ui: DbUi, ctx: QueryContext): List<Row> {
    val quick = ui.quick.toMap()
    return remember(state.rows, state.properties, view?.doc, ui.search, quick, ctx) {
        runQuery(state.rows, state.schema, ctx, view?.filter, view?.quickFilters?.takeIf { it.isNotEmpty() }?.let { quickFilterGroup(it, quick) }, ui.search, view?.sorts.orEmpty())
    }
}

@Composable fun databasePieces(db: Database, ui: DbUi, embedded: Boolean, canEdit: Boolean, title: String?, onOpenRow: (String) -> Unit, onOpenDatabase: () -> Unit = {}): List<Piece> {
    val store = LocalStage.current.store
    val state by db.state.collectAsStateWithLifecycle()
    val ctx = rememberQueryContext(store, state.related)
    state.problem?.let { problem -> return listOf(Piece("problem") { Empty(problem, Icons.Database, if (state.loaded) null else "Try again") { db.refresh() } }) }
    val view = state.view(ui.viewId)
    if (view == null) return listOf(Piece("busy") { Busy() })
    val config = view.config
    val rows = rowsOf(state, config, ui, ctx)
    val sideways = rememberScrollState()
    val scope = store.scope
    fun add(values: Map<String, JsonElement> = emptyMap(), open: Boolean = true) {
        scope.launch(Dispatchers.Main) { store.attempt { db.addRow(config, ctx, values, templateId = config.doc["defaultTemplateId"].str) }?.let { if (open) onOpenRow(it.id) } }
    }
    val shown = config.visible.mapNotNull(state.schema::get).filter { it.type != PropertyType.Title }
    ui.sheet?.let { DatabaseSheet(it, db, state, view, ui, ctx, canEdit, onOpenRow) }

    val out = ArrayList<Piece>()
    out += Piece("toolbar") { Toolbar(state, view, ui, embedded, canEdit, title, onOpenDatabase) { add() } }
    if (ui.searching) out += Piece("search") { Field(ui.search, { ui.search = it }, "Search in this database", Modifier.padding(horizontal = 16.dp, vertical = 4.dp), icon = Icons.Search, focus = true) }
    if (config.sorts.isNotEmpty() || config.filter != null || config.quickFilters.isNotEmpty()) out += Piece("chips") { FilterChips(state, config, ui, ctx, canEdit) }
    if (!state.loaded) return out + Piece("busy") { Busy() }
    when (config.type) {
        ViewType.Board -> out += Piece("board") { Board(db, state, view, rows, ui, ctx, canEdit, sideways, onOpenRow) { values -> add(values) } }
        ViewType.Calendar -> out += Piece("calendar") { MonthView(state, config, rows, ui, ctx, canEdit, onOpenRow) { values -> add(values) } }
        else -> {
            val table = config.type != ViewType.List
            val columns = if (table) config.visible.mapNotNull(state.schema::get).let { list -> state.titleDef?.takeIf { t -> list.none { it.id == t.id } }?.let { listOf(it) + list } ?: list } else shown
            if (table) out += Piece("head") { TableHead(columns, config, sideways) { ui.sheet = if (it == null) DbSheet.NewProperty else DbSheet.Property(it.id) } }
            val groups = config.group?.takeIf { it.propertyId in state.schema }?.let { groupRows(rows, it, state.schema, ctx.zone) }
            var left = ui.limit
            fun row(row: Row) = Piece("r" + row.id) {
                if (table) TableLine(db, state, row, columns, config, ctx, sideways, canEdit, { ui.sheet = DbSheet.Cell(row.id, it.id) }, { ui.sheet = DbSheet.RowMenu(row.id) }) { onOpenRow(row.id) }
                else ListLine(state, row, columns, ctx, { ui.sheet = DbSheet.RowMenu(row.id) }) { onOpenRow(row.id) }
            }
            if (groups == null) {
                rows.take(if (embedded) left else rows.size).forEach { out += row(it) }
                if (embedded && rows.size > left) out += Piece("more") { More("Load ${minOf(50, rows.size - left)} more") { ui.limit += 50 } }
            } else for (g in groups) {
                val folded = ui.folded[g.key] == true
                out += Piece("g" + g.key) { GroupHead(g, folded, canEdit, { ui.folded[g.key] = !folded }) { add(groupValue(config, g)) } }
                if (!folded) {
                    g.rows.take(if (embedded) left else g.rows.size).forEach { out += row(it) }
                    if (embedded && g.rows.size > left) out += Piece("more" + g.key) { More("Load more") { ui.limit += 50 } }
                    left = (left - g.rows.size).coerceAtLeast(5)
                }
            }
            if (rows.isEmpty()) out += Piece("none") { T(if (state.rows.isEmpty()) "Nothing here yet" else "No pages match this view", Modifier.padding(horizontal = 20.dp, vertical = 12.dp), 15, colors.text3) }
            if (canEdit) out += Piece("add") { More("New page", Icons.Plus) { add() } }
            if (table && config.type == ViewType.Table) out += Piece("totals") { Totals(state, rows, columns, config, ctx, sideways, canEdit) { ui.sheet = DbSheet.Total(it.id) } }
        }
    }
    if (state.truncated) out += Piece("cut") { T("This database is large. The app shows its first ${state.rows.size} pages.", Modifier.padding(20.dp, 8.dp), 13, colors.text3) }
    return out
}

private fun groupValue(config: ViewConfig, g: RowGroup<Row>): Map<String, JsonElement> = config.group?.let { by -> g.value?.let { mapOf(by.propertyId to it) } }.orEmpty()

@Composable private fun More(label: String, icon: ImageVector? = Icons.ArrowDown, onClick: () -> Unit) = Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 44.dp).padding(horizontal = 20.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
    if (icon != null) Glyph(icon, size = 16.dp, color = colors.text3)
    T(label, size = 15, color = colors.text3)
}

@Composable private fun Toolbar(state: DatabaseState, view: View, ui: DbUi, embedded: Boolean, canEdit: Boolean, title: String?, onOpenDatabase: () -> Unit, onNew: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(top = if (embedded) 8.dp else 0.dp)) {
        if (embedded) Row(Modifier.clickable(onClick = onOpenDatabase).padding(horizontal = 20.dp, vertical = 4.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
            Glyph(Icons.Database, size = 18.dp, color = colors.text3)
            T(title?.ifEmpty { null } ?: state.collection?.title?.ifEmpty { null } ?: "New database", Modifier.weight(1f, false), 18, weight = FontWeight.SemiBold, lines = 1)
            Glyph(Icons.ArrowUpRight, "Open as a page", size = 14.dp, color = colors.text3)
        }
        Row(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f).clip(RoundedCornerShape(6.dp)).clickable { ui.sheet = DbSheet.Views }.padding(horizontal = 8.dp, vertical = 9.dp), Arrangement.spacedBy(7.dp), Alignment.CenterVertically) {
                Glyph(iconOf(view.config.type), size = 18.dp, color = colors.text)
                T(view.config.name.ifEmpty { view.config.type.label }, Modifier.weight(1f, false), 15, weight = FontWeight.SemiBold, lines = 1)
                Glyph(Icons.ChevronDown, "Switch view", size = 12.dp)
            }
            val on = colors.link
            IconButton(Icons.Filter, "Filter", Modifier.size(38.dp), color = if (view.config.filter != null) on else colors.text2) { ui.sheet = DbSheet.Filters }
            IconButton(Icons.Sort, "Sort", Modifier.size(38.dp), color = if (view.config.sorts.isNotEmpty()) on else colors.text2) { ui.sheet = DbSheet.Sorts }
            IconButton(Icons.Search, "Search", Modifier.size(38.dp), color = if (ui.search.isNotEmpty()) on else colors.text2) { ui.searching = !ui.searching; if (!ui.searching) ui.search = "" }
            IconButton(Icons.Sliders, "View settings", Modifier.size(38.dp)) { ui.sheet = DbSheet.Settings }
            if (canEdit) Box(Modifier.padding(start = 4.dp).clip(RoundedCornerShape(6.dp)).background(colors.accent).clickable(onClick = onNew).padding(horizontal = 12.dp, vertical = 7.dp)) { T("New", size = 14, color = colors.onAccent, weight = FontWeight.Medium) }
        }
        Rule(Modifier.padding(horizontal = 20.dp))
    }
}

@Composable private fun FilterChips(state: DatabaseState, config: ViewConfig, ui: DbUi, ctx: QueryContext, canEdit: Boolean) {
    var choosing by remember { mutableStateOf<app.qotion.core.QuickFilter?>(null) }
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), Arrangement.spacedBy(8.dp)) {
        if (config.sorts.isNotEmpty()) Chip(config.sorts.first().let { s -> (if (s.descending) "↓ " else "↑ ") + (state.schema[s.propertyId]?.name ?: "Sort") } + if (config.sorts.size > 1) " +${config.sorts.size - 1}" else "", true) { ui.sheet = DbSheet.Sorts }
        config.filter?.let { f -> Chip(if (f.filters.size == 1) describe(f.filters[0], state, ctx) else "${f.filters.size} rules", true, Icons.Filter) { ui.sheet = DbSheet.Filters } }
        for (q in config.quickFilters) {
            val def = state.schema[q.propertyId] ?: continue
            val chosen = ui.quick[q.id].orEmpty()
            Chip(def.name + if (chosen.isEmpty()) "" else ": " + chosen.joinToString { id -> def.option(id)?.name ?: ctx.people[id] ?: id }, chosen.isNotEmpty(), iconOf(def.type)) { choosing = q }
        }
    }
    choosing?.let { q ->
        val def = state.schema.getValue(q.propertyId)
        val chosen = ui.quick[q.id].orEmpty()
        fun flip(id: String) { ui.quick[q.id] = if (id in chosen) chosen - id else chosen + id }
        Sheet({ choosing = null }, def.name) {
            when {
                def.type.hasOptions -> def.options.forEach { o -> MenuRow("", lead = { Pill(o, def.type == PropertyType.Status) }, checked = o.id in chosen) { flip(o.id) } }
                def.type == PropertyType.Checkbox -> listOf("true" to "Checked", "false" to "Unchecked").forEach { (k, name) -> MenuRow(name, checked = k in chosen) { flip(k) } }
                else -> ctx.people.forEach { (id, name) -> MenuRow(name, lead = { Avatar(name, seed = id) }, checked = id in chosen) { flip(id) } }
            }
            if (chosen.isNotEmpty()) MenuRow("Clear", Icons.Close) { ui.quick.remove(q.id); choosing = null }
        }
    }
}

private fun ViewConfig.columnWidth(def: PropertyDef) = (width(def.id)?.coerceIn(80, 320) ?: if (def.type == PropertyType.Title) 210 else 150).dp

@Composable private fun TableHead(columns: List<PropertyDef>, config: ViewConfig, scroll: ScrollState, onTap: (PropertyDef?) -> Unit) {
    Column(Modifier.background(colors.bg)) {
        Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(start = 20.dp).height(36.dp)) {
            for (def in columns) Row(Modifier.width(config.columnWidth(def)).fillMaxHeight().clickable { onTap(def) }.padding(horizontal = 8.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                Glyph(iconOf(def.type), size = 15.dp, color = colors.text3)
                T(def.name, size = 14, color = colors.text2, lines = 1)
            }
            Box(Modifier.width(56.dp).fillMaxHeight().clickable { onTap(null) }, Alignment.Center) { Glyph(Icons.Plus, "Add a property", size = 16.dp, color = colors.text3) }
        }
        Rule(Modifier.padding(start = 20.dp))
    }
}

@Composable private fun TableLine(db: Database, state: DatabaseState, row: Row, columns: List<PropertyDef>, config: ViewConfig, ctx: QueryContext, scroll: ScrollState, canEdit: Boolean, onEdit: (PropertyDef) -> Unit, onMenu: () -> Unit, onOpen: () -> Unit) {
    val store = LocalStage.current.store
    Column {
        Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(start = 20.dp).height(IntrinsicSize.Min).heightIn(min = 42.dp)) {
            columns.forEachIndexed { i, def ->
                val value = cellValue(row, def.id, state.schema)
                Box(
                    Modifier.width(config.columnWidth(def)).fillMaxHeight().combinedClickable(onLongClick = onMenu) {
                        when {
                            def.type == PropertyType.Title -> onOpen()
                            !canEdit || def.type.computed -> onOpen()
                            def.type == PropertyType.Checkbox -> db.setValue(row.id, def.id, app.qotion.core.js(value.bool != true))
                            else -> onEdit(def)
                        }
                    }.padding(horizontal = 8.dp, vertical = 9.dp), Alignment.CenterStart,
                ) {
                    if (def.type == PropertyType.Title) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        PageIcon(row.icon, 17.dp)
                        T(titleOf(row, state).ifEmpty { "New page" }, size = 15, color = if (titleOf(row, state).isEmpty()) colors.text3 else colors.text, weight = FontWeight.Medium, lines = 1)
                    } else ValueView(def, value, state, ctx, store)
                }
                if (i < columns.size) Box(Modifier.width(1.dp).fillMaxHeight().background(colors.border))
            }
        }
        Rule(Modifier.padding(start = 20.dp))
    }
}

fun titleOf(row: Row, state: DatabaseState): String = state.titleDef?.let { app.qotion.core.plainText(row.props[it.id]) }?.ifEmpty { null } ?: row.title.takeIf { state.titleDef == null || state.titleDef!!.id !in row.props } ?: ""

@Composable private fun ListLine(state: DatabaseState, row: Row, columns: List<PropertyDef>, ctx: QueryContext, onMenu: () -> Unit, onOpen: () -> Unit) {
    val store = LocalStage.current.store
    val filled = columns.filter { !isEmptyValue(it, cellValue(row, it.id, state.schema)) }
    Column(Modifier.fillMaxWidth().combinedClickable(onLongClick = onMenu, onClick = onOpen).padding(horizontal = 20.dp, vertical = 9.dp), Arrangement.spacedBy(5.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) { PageIcon(row.icon, 18.dp); T(titleOf(row, state).ifEmpty { "New page" }, size = 16, weight = FontWeight.Medium, lines = 2) }
        if (filled.isNotEmpty()) Row(Modifier.padding(start = 28.dp).horizontalScroll(rememberScrollState()), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) { filled.forEach { ValueView(it, cellValue(row, it.id, state.schema), state, ctx, store, small = true) } }
    }
}

@Composable private fun GroupHead(g: RowGroup<Row>, folded: Boolean, canEdit: Boolean, onFold: () -> Unit, onAdd: () -> Unit) =
    Row(Modifier.fillMaxWidth().padding(top = 10.dp).clickable(onClick = onFold).padding(start = 14.dp, end = 8.dp).heightIn(min = 42.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Glyph(if (folded) Icons.ChevronRight else Icons.ChevronDown, if (folded) "Open" else "Close", size = 15.dp, color = colors.text2)
        g.option?.let { Pill(it) } ?: T(g.label, size = 15, weight = FontWeight.Medium, lines = 1)
        T("${g.rows.size}", Modifier.weight(1f), 14, colors.text3)
        if (canEdit) IconButton(Icons.Plus, "Add to ${g.label}", Modifier.size(38.dp), size = 17.dp, color = colors.text3, onClick = onAdd)
    }

@Composable private fun Totals(state: DatabaseState, rows: List<Row>, columns: List<PropertyDef>, config: ViewConfig, ctx: QueryContext, scroll: ScrollState, canEdit: Boolean, onTap: (PropertyDef) -> Unit) =
    Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(start = 20.dp).heightIn(min = 40.dp)) {
        for (def in columns) {
            val kind = config.calculation(def.id)?.takeIf { it != "none" }
            Row(Modifier.width(config.columnWidth(def) + 1.dp).clickable(canEdit) { onTap(def) }.padding(horizontal = 8.dp, vertical = 9.dp), Arrangement.spacedBy(5.dp)) {
                if (kind == null) { if (canEdit) T("Calculate", size = 13, color = colors.text3.copy(alpha = 0.5f), lines = 1) }
                else {
                    T(Calculate.labels[kind] ?: kind, size = 13, color = colors.text3, lines = 1)
                    T(remember(rows, kind, def) { Calculate.run(kind, def, rows.map { cellValue(it, def.id, state.schema) }, ctx.zone) }, size = 13, lines = 1)
                }
            }
        }
        Gap(56.dp)
    }

@Composable private fun Board(db: Database, state: DatabaseState, view: View, rows: List<Row>, ui: DbUi, ctx: QueryContext, canEdit: Boolean, scroll: ScrollState, onOpen: (String) -> Unit, onAdd: (Map<String, JsonElement>) -> Unit) {
    val config = view.config
    val by = config.group
    if (by == null || by.propertyId !in state.schema) return Empty("Pick a property to group this board by.", Icons.Board, if (canEdit) "Choose" else null) { ui.sheet = DbSheet.Settings }
    val groups = remember(rows, by, state.properties) { groupRows(rows, by, state.schema, ctx.zone) }
    val shown = config.visible.mapNotNull(state.schema::get).filter { it.type != PropertyType.Title && it.id != by.propertyId }
    val movable = canEdit && state.schema.getValue(by.propertyId).let { !it.type.computed && it.type != PropertyType.Unknown }
    Row(Modifier.fillMaxWidth().horizontalScroll(scroll).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(10.dp)) {
        for (g in groups) key(g.key) {
            val tint = colors.tint(g.option?.color)
            var over by remember { mutableStateOf(false) }
            val target = remember(g.key, by) {
                object : DragAndDropTarget {
                    override fun onEntered(event: DragAndDropEvent) { over = true }
                    override fun onExited(event: DragAndDropEvent) { over = false }
                    override fun onEnded(event: DragAndDropEvent) { over = false }
                    override fun onDrop(event: DragAndDropEvent): Boolean {
                        val rowId = event.toAndroidDragEvent().clipData?.getItemAt(0)?.text?.toString() ?: return false
                        over = false
                        if (g.rows.none { it.id == rowId }) db.setValue(rowId, by.propertyId, g.value)
                        return true
                    }
                }
            }
            Column(
                Modifier.width(264.dp).clip(RoundedCornerShape(10.dp)).background(tint.column).then(if (over) Modifier.border(2.dp, colors.link, RoundedCornerShape(10.dp)) else Modifier)
                    .dragAndDropTarget({ movable && it.toAndroidDragEvent().clipDescription?.label == "row" }, target).padding(8.dp),
                Arrangement.spacedBy(8.dp),
            ) {
                Row(Modifier.fillMaxWidth().padding(start = 4.dp).height(30.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
                    g.option?.let { Pill(it, state.schema.getValue(by.propertyId).type == PropertyType.Status) } ?: T(g.label, Modifier.weight(1f, false), 14, weight = FontWeight.Medium, lines = 1)
                    T("${g.rows.size}", Modifier.weight(1f), 14, tint.dot)
                    if (canEdit) IconButton(Icons.Plus, "Add to ${g.label}", Modifier.size(32.dp), size = 16.dp, color = tint.dot) { onAdd(groupValue(config, g)) }
                }
                val limit = maxOf(20, ui.limit / 2)
                for (row in g.rows.take(limit)) key(row.id) { Card(state, row, shown, config, ctx, movable, { ui.sheet = DbSheet.RowMenu(row.id) }) { onOpen(row.id) } }
                if (g.rows.size > limit) T("Show more", Modifier.clickable { ui.limit += 60 }.padding(8.dp), 14, tint.dot)
                if (canEdit) Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp)).clickable { onAdd(groupValue(config, g)) }.padding(6.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                    Glyph(Icons.Plus, size = 15.dp, color = tint.dot)
                    T("New page", size = 14, color = tint.dot)
                }
            }
        }
    }
}

@Composable private fun Card(state: DatabaseState, row: Row, shown: List<PropertyDef>, config: ViewConfig, ctx: QueryContext, movable: Boolean, onMenu: () -> Unit, onOpen: () -> Unit) {
    val store = LocalStage.current.store
    // A held card can be dragged; its menu is the small button, so the two never compete.
    val drag = if (movable) Modifier.dragAndDropSource { _ -> DragAndDropTransferData(android.content.ClipData.newPlainText("row", row.id)) } else Modifier
    Column(Modifier.fillMaxWidth().then(drag).clip(RoundedCornerShape(8.dp)).background(if (colors.dark) colors.raised else colors.bg).border(1.dp, colors.border, RoundedCornerShape(8.dp)).clickable(onClick = onOpen)) {
        CardTop(state, row, config, store)
        Column(Modifier.padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 9.dp), Arrangement.spacedBy(6.dp)) {
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(5.dp)) {
                if (!row.icon.isNullOrEmpty()) PageIcon(row.icon, 16.dp)
                T(titleOf(row, state).ifEmpty { "New page" }, Modifier.weight(1f), 15, weight = FontWeight.Medium, lines = 3)
                Box(Modifier.size(28.dp, 22.dp).clickable(onClickLabel = "More", onClick = onMenu), Alignment.Center) { Glyph(Icons.More, "More", size = 15.dp, color = colors.text3) }
            }
            for (def in shown) {
                val value = cellValue(row, def.id, state.schema)
                if (def.type == PropertyType.Checkbox) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) { Tick(value.bool == true, 15); T(def.name, size = 13, color = colors.text2, lines = 1) }
                else if (!isEmptyValue(def, value)) ValueView(def, value, state, ctx, store, wrap = true, small = true)
            }
        }
    }
}

@Composable private fun CardTop(state: DatabaseState, row: Row, config: ViewConfig, store: WorkspaceStore) {
    val picture = Modifier.fillMaxWidth().aspectRatio(2f)
    when (config.cardPreview) {
        "page_cover" -> Cover.of(row.cover)?.let { CoverView(it, picture, store) }
        "property" -> filesOf(row.props[config.cardPreviewProperty]).firstOrNull { it.isImage }?.let { f -> AsyncImage(fileModel(store, f.fileId?.let(store::fileUrl) ?: f.url.orEmpty()), f.name, picture, contentScale = ContentScale.Crop) }
        "page_content" -> row.preview?.let { p ->
            if (p.fileId != null) AsyncImage(fileModel(store, store.fileUrl(p.fileId!!)), null, picture, contentScale = ContentScale.Crop)
            else if (p.lines.isNotEmpty()) Column(Modifier.fillMaxWidth().background(colors.hover).padding(10.dp)) { p.lines.take(4).forEach { T((if (it.type == "checkListItem") (if (it.checked) "☑ " else "☐ ") else "") + it.text, size = 12, color = colors.text2, lines = 1) } }
        }
    }
}

@Composable fun CoverView(cover: Cover, modifier: Modifier, store: WorkspaceStore) = when (cover) {
    is Cover.Gallery -> Box(modifier.background(COVERS[cover.id] ?: COVERS.getValue("red")))
    is Cover.Image -> AsyncImage(fileModel(store, cover.fileId?.let(store::fileUrl) ?: cover.url.orEmpty()), null, modifier, contentScale = ContentScale.Crop, alignment = androidx.compose.ui.BiasAlignment(0f, cover.focusY * 2 - 1))
}

@Composable private fun MonthView(state: DatabaseState, config: ViewConfig, rows: List<Row>, ui: DbUi, ctx: QueryContext, canEdit: Boolean, onOpen: (String) -> Unit, onAdd: (Map<String, JsonElement>) -> Unit) {
    val def = state.schema[config.calendarBy] ?: state.defs.firstOrNull { it.type == PropertyType.Date }
    if (def == null) return Empty("A calendar needs a date property.", Icons.Calendar, if (canEdit) "Add a property" else null) { ui.sheet = DbSheet.NewProperty }
    val days = remember(rows, def, ctx.zone) {
        val out = HashMap<LocalDate, MutableList<Row>>()
        for (row in rows) {
            val value = cellValue(row, def.id, state.schema)
            val date = if (def.type.isTime) value.str?.let { DateValue(it) } else parseDateValue(value)
            date ?: continue
            val zone = zoneOf(date.zone) ?: ctx.zone
            var day = date.day(zone)
            val last = minOf(date.endDay(zone) ?: day, day.plusDays(60))
            while (day <= last) { out.getOrPut(day) { ArrayList() } += row; day = day.plusDays(1) }
        }
        out
    }
    val first = weekStart(ui.month.atDay(1), ctx.weekStart)
    val weeks = generateSequence(first) { it.plusDays(7) }.takeWhile { it <= ui.month.atEndOfMonth() }.toList()
    val chosen = ui.day?.takeIf { YearMonth.from(it) == ui.month }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            T(ui.month.month.getDisplayName(TextStyle.FULL_STANDALONE, Locale.getDefault()) + " " + ui.month.year, Modifier.weight(1f).padding(start = 8.dp), 17, weight = FontWeight.SemiBold)
            Chip("Today") { ui.month = YearMonth.from(ctx.today); ui.day = ctx.today }
            IconButton(Icons.ChevronLeft, "Previous month") { ui.month = ui.month.minusMonths(1) }
            IconButton(Icons.ChevronRight, "Next month") { ui.month = ui.month.plusMonths(1) }
        }
        Row { for (i in 0L..6L) T(first.plusDays(i).dayOfWeek.getDisplayName(TextStyle.SHORT, Locale.getDefault()), Modifier.weight(1f).padding(bottom = 4.dp), 12, colors.text3, align = androidx.compose.ui.text.style.TextAlign.Center) }
        for (week in weeks) {
            Rule()
            Row(Modifier.height(74.dp)) {
                for (i in 0L..6L) {
                    val day = week.plusDays(i)
                    val inside = YearMonth.from(day) == ui.month
                    val list = days[day].orEmpty()
                    Column(Modifier.weight(1f).fillMaxHeight().background(if (day == chosen) colors.hover else Color.Transparent).clickable { ui.day = day; if (!inside) ui.month = YearMonth.from(day) }.padding(1.dp), Arrangement.spacedBy(2.dp), Alignment.CenterHorizontally) {
                        Box(Modifier.padding(top = 2.dp).size(22.dp).clip(CircleShape).background(if (day == ctx.today) colors.badge else Color.Transparent), Alignment.Center) {
                            T("${day.dayOfMonth}", size = 12, color = if (day == ctx.today) Color.White else if (inside) colors.text else colors.text3)
                        }
                        for (row in list.take(if (list.size > 2) 1 else 2)) Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(3.dp)).background(colors.tint("blue").pill).padding(horizontal = 3.dp)) { T(titleOf(row, state).ifEmpty { "New page" }, size = 10, color = colors.tint("blue").onPill, lines = 1) }
                        if (list.size > 2) T("+${list.size - 1}", size = 10, color = colors.text2)
                    }
                }
            }
        }
        Rule()
        if (chosen != null) {
            T(formatDateMedium(DateValue(chosen.toString()), ctx.zone), Modifier.padding(start = 8.dp, top = 12.dp), 14, colors.text2, FontWeight.Medium)
            days[chosen].orEmpty().forEach { row -> Row(Modifier.fillMaxWidth().combinedClickable(onLongClick = { ui.sheet = DbSheet.RowMenu(row.id) }) { onOpen(row.id) }.padding(horizontal = 8.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) { PageIcon(row.icon, 18.dp); T(titleOf(row, state).ifEmpty { "New page" }, lines = 1) } }
            if (canEdit && !def.type.isTime) Row(Modifier.fillMaxWidth().clickable { onAdd(mapOf(def.id to DateValue(chosen.toString()).toJson())) }.padding(horizontal = 8.dp, vertical = 10.dp), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) { Glyph(Icons.Plus, size = 16.dp, color = colors.text3); T("New page", size = 15, color = colors.text3) }
        }
    }
}

/** A database placed inside a page's text. */
@Composable fun EmbeddedDatabase(editor: EditorState, block: Block, actions: BlockActions) {
    val nav = LocalNav.current
    val id = block.props["databaseId"].orEmpty()
    if (id.isEmpty()) return Box(Modifier.padding(horizontal = 20.dp)) { T("This database isn't set up yet.", size = 14, color = colors.text3) }
    val viewId = block.props["viewId"]?.ifEmpty { null }
    val db = remember(id, viewId) { editor.store.database(id, viewId) }
    val ui = remember(block.id, id) { DbUi(viewId) }
    Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
        for (piece in databasePieces(db, ui, true, editor.canEdit, null, { nav.page(it) }, { nav.page(id) })) key(piece.key) { piece.content() }
    }
}
