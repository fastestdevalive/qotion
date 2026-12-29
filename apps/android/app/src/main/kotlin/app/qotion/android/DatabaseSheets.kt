package app.qotion.android

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DatePicker
import androidx.compose.material3.DatePickerDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.TimePicker
import androidx.compose.material3.rememberDatePickerState
import androidx.compose.material3.rememberTimePickerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import app.qotion.core.Calculate
import app.qotion.core.CollectionRef
import app.qotion.core.Database
import app.qotion.core.DatabaseState
import app.qotion.core.DateValue
import app.qotion.core.Filter
import app.qotion.core.FormulaException
import app.qotion.core.GROUPABLE
import app.qotion.core.Operators
import app.qotion.core.PropertyDef
import app.qotion.core.PropertyType
import app.qotion.core.QueryContext
import app.qotion.core.RelatedRef
import app.qotion.core.RelativeDay
import app.qotion.core.RelativeRange
import app.qotion.core.SelectOption
import app.qotion.core.Sort
import app.qotion.core.View
import app.qotion.core.ViewConfig
import app.qotion.core.ViewType
import app.qotion.core.bool
import app.qotion.core.formatDate
import app.qotion.core.formulaFromDisplay
import app.qotion.core.formulaToDisplay
import app.qotion.core.js
import app.qotion.core.jsonOf
import app.qotion.core.num
import app.qotion.core.numberText
import app.qotion.core.obj
import app.qotion.core.ROLLUPS
import app.qotion.core.parseFormula
import app.qotion.core.rollupFunctionsFor
import app.qotion.core.str
import app.qotion.core.with
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

@Composable fun DatabaseSheet(sheet: DbSheet, db: Database, state: DatabaseState, view: View, ui: DbUi, ctx: QueryContext, canEdit: Boolean, onOpenRow: (String) -> Unit) {
    val store = LocalStage.current.store
    val nav = LocalNav.current
    val close = { ui.sheet = null }
    fun run(work: suspend () -> Unit) { store.scope.launch(Dispatchers.Main) { store.attempt { work() } } }
    val edit: ((ViewConfig) -> ViewConfig) -> Unit = { db.editView(view.config.id, it) }
    when (sheet) {
        DbSheet.Views -> ViewsSheet(db, state, view, ui, canEdit, ::run)
        DbSheet.Filters -> FilterSheet(state, view.config, ctx, canEdit, close) { f -> edit { it.withFilter(f) } }
        DbSheet.Sorts -> SortSheet(state, view.config, canEdit, close) { s -> edit { it.withSorts(s) } }
        DbSheet.Settings -> SettingsSheet(state, view, ui, canEdit, edit)
        DbSheet.Properties -> PropertiesSheet(state, view.config, ui, canEdit, edit)
        DbSheet.NewProperty -> NewPropertySheet(state, close) { name, type, config -> close(); run { val p = db.addProperty(name, type, config); if (type.hasOptions) p.def?.let { ui.sheet = DbSheet.Property(it.id) } } }
        is DbSheet.Property -> state.schema[sheet.id]?.let { PropertySheet(db, state, it, view.config, ui, canEdit, edit, ::run) } ?: close()
        is DbSheet.Cell -> {
            val def = state.schema[sheet.propertyId]
            val row = state.row(sheet.rowId)
            if (def == null || row == null) close() else ValueEditor(def, row.props[def.id], db, state, ctx, row.id, close) { db.setValue(row.id, def.id, it) }
        }
        is DbSheet.Total -> state.schema[sheet.propertyId]?.let { def ->
            Sheet(close, def.name) {
                MenuRow("None", checked = view.config.calculation(def.id) == null) { close(); edit { it.withCalculation(def.id, null) } }
                for (kind in Calculate.choicesFor(def)) if (kind != "none") MenuRow(Calculate.labels[kind] ?: kind, checked = view.config.calculation(def.id) == kind) { close(); edit { it.withCalculation(def.id, kind) } }
            }
        } ?: close()
        is DbSheet.RowMenu -> {
            val row = state.row(sheet.rowId)
            val by = view.config.group?.let { state.schema[it.propertyId] }?.takeIf { it.type == PropertyType.Status || it.type == PropertyType.Select }
            if (row == null) close() else PageMenu(row.id, close, isRow = true, extra = {
                MenuRow("Open", Icons.FullPage) { close(); onOpenRow(row.id) }
                if (canEdit && by != null) MenuRow("Move to group", Icons.Board, detail = by.name) { ui.sheet = DbSheet.Cell(row.id, by.id) }
                if (canEdit) MenuRow("Duplicate", Icons.Copy) { close(); run { store.duplicatePage(row.id); db.load() } }
            }) { nav.page(it) }
        }
    }
}

@Composable private fun ViewsSheet(db: Database, state: DatabaseState, view: View, ui: DbUi, canEdit: Boolean, run: (suspend () -> Unit) -> Unit) {
    val close = { ui.sheet = null }
    var menu by remember { mutableStateOf<View?>(null) }
    var adding by remember { mutableStateOf(false) }
    var renaming by remember { mutableStateOf(false) }
    val chosen = menu
    if (chosen != null && renaming) return Prompt("Rename view", chosen.config.name, "Save", onClose = close) { name -> db.editView(chosen.config.id) { it.with("name" to js(name)) } }
    if (chosen != null) return Sheet(close, chosen.config.name.ifEmpty { chosen.config.type.label }) {
        MenuRow("Rename", Icons.Compose) { renaming = true }
        MenuRow("Duplicate", Icons.Copy) { close(); run { ui.viewId = db.duplicateView(chosen.config.id).config.id } }
        if (state.views.size > 1) MenuRow("Delete", Icons.Trash, danger = true) { close(); run { db.deleteView(chosen.config.id) } }
    }
    if (adding) return Sheet(close, "New view") {
        for (type in listOf(ViewType.Table, ViewType.Board, ViewType.List, ViewType.Calendar)) MenuRow(type.label, iconOf(type)) {
            close()
            run {
                val visible = js((listOfNotNull(state.titleDef) + state.defs.filter { it.type != PropertyType.Title }.take(if (type == ViewType.Table) 50 else 3)).map { it.id })
                val config = when (type) {
                    ViewType.Board -> {
                        val by = (state.defs.find { it.type == PropertyType.Status } ?: state.defs.find { it.type == PropertyType.Select })?.id ?: db.addProperty("Status", PropertyType.Status).def!!.id
                        jsonOf("visible" to visible, "group" to jsonOf("propertyId" to js(by), "hideEmpty" to js(false), "sort" to js("manual")))
                    }
                    ViewType.Calendar -> {
                        val by = (state.defs.find { it.type == PropertyType.Date } ?: state.defs.find { it.type.isTime })?.id ?: db.addProperty("Date", PropertyType.Date).def!!.id
                        jsonOf("visible" to visible, "calendarBy" to js(by))
                    }
                    else -> jsonOf("visible" to visible)
                }
                ui.viewId = db.addView(type.label, type, config).config.id
            }
        }
    }
    Sheet(close, "Views") {
        for (v in state.views) MenuRow(
            v.config.name.ifEmpty { v.config.type.label }, iconOf(v.config.type), checked = v.config.id == view.config.id,
            trail = if (canEdit) ({ IconButton(Icons.More, "View menu", Modifier.size(36.dp), size = 18.dp) { menu = v } }) else null,
        ) { ui.viewId = v.config.id; close() }
        if (canEdit) MenuRow("Add a view", Icons.Plus) { adding = true }
    }
}

@Composable private fun SettingsSheet(state: DatabaseState, view: View, ui: DbUi, canEdit: Boolean, edit: ((ViewConfig) -> ViewConfig) -> Unit) {
    val config = view.config
    var part by remember { mutableStateOf<String?>(null) }
    val close = { ui.sheet = null }
    when (part) {
        "layout" -> return Sheet(close, "Layout") {
            for (type in listOf(ViewType.Table, ViewType.Board, ViewType.List, ViewType.Calendar)) MenuRow(type.label, iconOf(type), checked = type == config.type) {
                close()
                edit { v ->
                    var next = v.with("type" to js(type.key))
                    if (type == ViewType.Board && next.group == null) (state.defs.find { it.type == PropertyType.Status } ?: state.defs.find { it.type == PropertyType.Select } ?: state.defs.find { it.type in GROUPABLE })?.let { next = next.withGroup(it.id) }
                    if (type == ViewType.Calendar && next.calendarBy == null) (state.defs.find { it.type == PropertyType.Date } ?: state.defs.find { it.type.isTime })?.let { next = next.with("calendarBy" to js(it.id)) }
                    next
                }
            }
        }
        "group" -> return Sheet(close, "Group by") {
            if (config.type != ViewType.Board) MenuRow("None", checked = config.group == null) { close(); edit { it.withGroup(null) } }
            for (def in state.defs.filter { it.type in GROUPABLE }) MenuRow(def.name, iconOf(def.type), checked = config.group?.propertyId == def.id) { close(); edit { it.withGroup(def.id) } }
            config.group?.let { g -> SwitchRow("Hide empty groups", g.hideEmpty) { on -> edit { v -> v.with("group" to v.doc["group"].obj?.with("hideEmpty" to js(on))) } } }
        }
        "calendar" -> return Sheet(close, "Show calendar by") {
            for (def in state.defs.filter { it.type == PropertyType.Date || it.type.isTime }) MenuRow(def.name, iconOf(def.type), checked = config.calendarBy == def.id) { close(); edit { it.with("calendarBy" to js(def.id)) } }
        }
        "preview" -> return Sheet(close, "Card preview") {
            for ((kind, name) in listOf("none" to "None", "page_cover" to "Page cover", "page_content" to "Page content")) MenuRow(name, checked = config.cardPreview == kind) { close(); edit { it.with("cardPreview" to jsonOf("type" to js(kind))) } }
            for (def in state.defs.filter { it.type == PropertyType.Files }) MenuRow(def.name, Icons.Paperclip, checked = config.cardPreviewProperty == def.id) { close(); edit { it.with("cardPreview" to jsonOf("type" to js("property"), "propertyId" to js(def.id))) } }
        }
    }
    Sheet(close, "View settings") {
        if (canEdit) MenuRow("Layout", iconOf(config.type), config.type.label) { part = "layout" }
        MenuRow("Properties", Icons.Lines, "${config.visible.count { it in state.schema }} shown") { ui.sheet = DbSheet.Properties }
        MenuRow("Filter", Icons.Filter, config.filter?.filters?.size?.let { "$it" }) { ui.sheet = DbSheet.Filters }
        MenuRow("Sort", Icons.Sort, config.sorts.size.takeIf { it > 0 }?.toString()) { ui.sheet = DbSheet.Sorts }
        if (canEdit && config.type != ViewType.Calendar) MenuRow("Group", Icons.Board, config.group?.let { state.schema[it.propertyId]?.name } ?: "None") { part = "group" }
        if (canEdit && config.type == ViewType.Calendar) MenuRow("Show calendar by", Icons.Calendar, state.schema[config.calendarBy]?.name) { part = "calendar" }
        if (canEdit && config.type == ViewType.Board) MenuRow("Card preview", Icons.Page) { part = "preview" }
    }
}

@Composable private fun PropertiesSheet(state: DatabaseState, config: ViewConfig, ui: DbUi, canEdit: Boolean, edit: ((ViewConfig) -> ViewConfig) -> Unit) = Sheet({ ui.sheet = null }, "Properties") {
    val visible = config.visible.filter { it in state.schema }
    if (visible.isNotEmpty()) Heading("Shown in this view")
    visible.forEachIndexed { i, id ->
        val def = state.schema.getValue(id)
        MenuRow(def.name, iconOf(def.type), trail = if (canEdit) ({
            Row {
                IconButton(Icons.ArrowUp, "Move ${def.name} up", Modifier.size(36.dp), i > 0, 16.dp) { edit { it.withVisible(it.visible.swap(id, visible[i - 1])) } }
                IconButton(Icons.ArrowDown, "Move ${def.name} down", Modifier.size(36.dp), i < visible.size - 1, 16.dp) { edit { it.withVisible(it.visible.swap(id, visible[i + 1])) } }
                if (def.type != PropertyType.Title) IconButton(Icons.Close, "Hide ${def.name}", Modifier.size(36.dp), size = 16.dp) { edit { it.withVisible(it.visible - id) } }
            }
        }) else null) { if (canEdit) ui.sheet = DbSheet.Property(id) }
    }
    val hidden = state.defs.filter { it.id !in visible }
    if (hidden.isNotEmpty()) Heading("Hidden in this view")
    for (def in hidden) MenuRow(def.name, iconOf(def.type), trail = if (canEdit) ({ IconButton(Icons.Plus, "Show ${def.name}", Modifier.size(36.dp), size = 16.dp) { edit { it.withVisible(it.visible + def.id) } } }) else null) { if (canEdit) ui.sheet = DbSheet.Property(def.id) }
    if (canEdit) MenuRow("New property", Icons.Plus) { ui.sheet = DbSheet.NewProperty }
}

private fun List<String>.swap(a: String, b: String) = map { if (it == a) b else if (it == b) a else it }

// Sorts and filters

@Composable private fun SortSheet(state: DatabaseState, config: ViewConfig, canEdit: Boolean, onClose: () -> Unit, onChange: (List<Sort>) -> Unit) {
    var adding by remember { mutableStateOf(false) }
    val sorts = config.sorts
    if (adding) return PropertyPicker("Sort by", state.defs.filter { d -> d.type != PropertyType.Files && sorts.none { it.propertyId == d.id } }, { adding = false }) { onChange(sorts + Sort(it.id, false)); adding = false }
    Sheet(onClose, "Sort") {
        if (sorts.isEmpty()) T("Pages are in their own order.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), 15, colors.text2)
        for (s in sorts) MenuRow(state.schema[s.propertyId]?.name ?: "Deleted property", state.schema[s.propertyId]?.let { iconOf(it.type) }, if (s.descending) "Descending" else "Ascending", enabled = canEdit, trail = if (canEdit) ({
            IconButton(Icons.Close, "Remove sort", Modifier.size(36.dp), size = 15.dp) { onChange(sorts - s) }
        }) else null) { onChange(sorts.map { if (it == s) it.copy(descending = !it.descending) else it }) }
        if (canEdit) MenuRow("Add a sort", Icons.Plus) { adding = true }
    }
}

@Composable private fun PropertyPicker(title: String, defs: List<PropertyDef>, onClose: () -> Unit, onPick: (PropertyDef) -> Unit) = Sheet(onClose, title) {
    if (defs.isEmpty()) Empty("There are no properties for this.")
    for (def in defs) MenuRow(def.name, iconOf(def.type)) { onPick(def) }
}

/** A rule in words: "Status is Done". */
fun describe(filter: Filter, state: DatabaseState, ctx: QueryContext): String = when (filter) {
    is Filter.Group -> filter.filters.joinToString(if (filter.any) " or " else " and ", "(", ")") { describe(it, state, ctx) }
    is Filter.Unreadable -> "A rule from a newer Qotion"
    is Filter.Rule -> {
        val def = state.schema[filter.propertyId]
        if (def == null) "Deleted property" else "${def.name} ${Operators.label(def, filter.operator)} ${valueWords(filter, def, state, ctx)}".trim()
    }
}

private fun valueWords(rule: Filter.Rule, def: PropertyDef, state: DatabaseState, ctx: QueryContext): String {
    if (Operators.valueKind(rule.operator) == null) return ""
    val v = rule.value ?: return "…"
    return when (v["type"].str) {
        "me" -> "Me"
        "user" -> ctx.people[v["userId"].str] ?: "someone"
        "row" -> state.related[v["rowId"].str]?.title?.ifEmpty { "New page" } ?: "a page"
        "option" -> def.option(v["optionId"].str)?.name ?: "a deleted option"
        "status_group" -> def.statusGroups.find { it.id == v["groupId"].str }?.name.orEmpty()
        "relative" -> RelativeDay.of(v["value"].str)?.label?.lowercase().orEmpty()
        "range" -> RelativeRange.of(v["value"].str)?.label?.lowercase().orEmpty()
        else -> v["value"].let { x ->
            x.num?.let(::numberText) ?: x.bool?.let { if (it) "checked" else "unchecked" }
                ?: (x.obj?.get("start").str ?: x.str?.takeIf { Operators.valueKind(rule.operator) == "date" })?.let { formatDate(DateValue(it), ctx.zone) } ?: x.str?.ifEmpty { "…" } ?: "…"
        }
    }
}

@Composable private fun FilterSheet(state: DatabaseState, config: ViewConfig, ctx: QueryContext, canEdit: Boolean, onClose: () -> Unit, onChange: (Filter.Group?) -> Unit) {
    val root = config.filter ?: Filter.Group(false, emptyList())
    var adding by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<List<Int>?>(null) }
    val path = editing
    if (adding) return PropertyPicker("Filter by", state.defs.filter { Operators.forProperty(it, state.schema).isNotEmpty() }, { adding = false }) { def ->
        onChange(root.copy(filters = root.filters + Operators.freshRule(def, state.schema)))
        adding = false
        editing = listOf(root.filters.size)
    }
    if (path != null) {
        val rule = path.fold<Int, Filter?>(root) { n, i -> (n as? Filter.Group)?.filters?.getOrNull(i) } as? Filter.Rule
        val def = rule?.let { state.schema[it.propertyId] }
        if (rule != null && def != null) return RuleSheet(rule, def, state, ctx, { editing = null }, { editing = null; onChange(root.change(path, null) as Filter.Group) }) { onChange(root.change(path, it) as Filter.Group) }
    }
    Sheet(onClose, "Filter") {
        if (root.filters.isEmpty()) T("No filters. Every page is shown.", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), 15, colors.text2)
        Rules(root, emptyList(), state, ctx, canEdit, { editing = it }) { onChange(it as Filter.Group) }
        if (canEdit) MenuRow("Add a filter", Icons.Plus) { adding = true }
        if (canEdit && root.filters.isNotEmpty()) MenuRow("Delete all filters", Icons.Trash, danger = true) { onChange(null); onClose() }
    }
}

/** The tree with the node at [path] replaced, or taken out. */
private fun Filter.change(path: List<Int>, node: Filter?): Filter {
    if (this !is Filter.Group || path.isEmpty()) return node ?: this
    val i = path.first()
    val list = filters.toMutableList()
    if (path.size == 1) { if (node == null) list.removeAt(i) else list[i] = node } else list[i] = list[i].change(path.drop(1), node)
    return copy(filters = list)
}

@Composable private fun Rules(group: Filter.Group, path: List<Int>, state: DatabaseState, ctx: QueryContext, canEdit: Boolean, onEdit: (List<Int>) -> Unit, onChange: (Filter) -> Unit) {
    if (group.filters.size > 1) Row(Modifier.padding(start = (20 + path.size * 16).dp, bottom = 4.dp, top = 4.dp), Arrangement.spacedBy(8.dp)) {
        Chip("Match all", !group.any) { if (canEdit) onChange(group.copy(any = false)) }
        Chip("Match any", group.any) { if (canEdit) onChange(group.copy(any = true)) }
    }
    group.filters.forEachIndexed { i, node ->
        Box(Modifier.padding(start = (path.size * 16).dp)) {
            when (node) {
                is Filter.Group -> Column { Rules(node, path + i, state, ctx, canEdit, onEdit) { onChange(group.change(listOf(i), it)) } }
                is Filter.Rule -> MenuRow(describe(node, state, ctx), state.schema[node.propertyId]?.let { iconOf(it.type) } ?: Icons.Warning, enabled = canEdit) { if (node.propertyId in state.schema) onEdit(path + i) else onChange(group.change(listOf(i), null)) }
                is Filter.Unreadable -> MenuRow(describe(node, state, ctx), Icons.Warning, enabled = false) {}
            }
        }
    }
}

@Composable private fun RuleSheet(rule: Filter.Rule, def: PropertyDef, state: DatabaseState, ctx: QueryContext, onClose: () -> Unit, onDelete: () -> Unit, onChange: (Filter.Rule) -> Unit) {
    var picking by remember { mutableStateOf(false) }
    val store = LocalStage.current.store
    if (picking) return DaySheet("Pick a day", rule.value?.get("value").let { it.obj?.get("start").str ?: it.str }?.let { runCatching { LocalDate.parse(it.take(10)) }.getOrNull() } ?: ctx.today, { picking = false }) {
        onChange(rule.copy(value = jsonOf("type" to js("exact"), "value" to DateValue(it.toString()).toJson())))
        picking = false
    }
    Sheet(onClose, def.name, action = { IconButton(Icons.Trash, "Delete this filter", color = colors.danger, onClick = onDelete) }) {
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 6.dp), Arrangement.spacedBy(8.dp)) {
            for (op in Operators.forProperty(def, state.schema)) Chip(Operators.label(def, op), op == rule.operator) { onChange(Operators.retarget(rule, op)) }
        }
        fun exact(v: JsonElement) = onChange(rule.copy(value = jsonOf("type" to js("exact"), "value" to v)))
        when (Operators.valueKind(rule.operator)) {
            "text", "number" -> {
                val number = Operators.valueKind(rule.operator) == "number"
                var text by remember { mutableStateOf(rule.value?.get("value").let { v -> v.str ?: v.num?.let(::numberText) }.orEmpty()) }
                Field(text, { text = it; if (!number) exact(js(it)) else it.trim().toDoubleOrNull()?.let { n -> exact(js(n)) } }, "Value", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), keyboard = if (number) NUMBERS else androidx.compose.foundation.text.KeyboardOptions.Default, onDone = onClose)
            }
            "option" -> def.options.forEach { o -> MenuRow("", lead = { Pill(o, def.type == PropertyType.Status) }, checked = rule.value?.get("optionId").str == o.id) { onChange(rule.copy(value = jsonOf("type" to js("option"), "optionId" to js(o.id)))) } }
            "status_group" -> def.statusGroups.forEach { g -> MenuRow(g.name, checked = rule.value?.get("groupId").str == g.id) { onChange(rule.copy(value = jsonOf("type" to js("status_group"), "groupId" to js(g.id)))) } }
            "checkbox" -> listOf(true to "Checked", false to "Unchecked").forEach { (on, name) -> MenuRow(name, checked = rule.value?.get("value").bool == on) { exact(js(on)) } }
            "date" -> {
                RelativeDay.entries.forEach { d -> MenuRow(d.label, checked = rule.value?.get("type").str == "relative" && rule.value?.get("value").str == d.key) { onChange(rule.copy(value = jsonOf("type" to js("relative"), "value" to js(d.key)))) } }
                MenuRow("Pick a day", Icons.Calendar, if (rule.value?.get("type").str == "exact") valueWords(rule, def, state, ctx) else null) { picking = true }
            }
            "range" -> RelativeRange.entries.forEach { d -> MenuRow(d.label, checked = rule.value?.get("value").str == d.key) { onChange(rule.copy(value = jsonOf("type" to js("range"), "value" to js(d.key)))) } }
            "person" -> {
                MenuRow("Me", Icons.Person, checked = rule.value?.get("type").str == "me") { onChange(rule.copy(value = jsonOf("type" to js("me")))) }
                ctx.people.forEach { (id, name) -> MenuRow(name, lead = { Avatar(name, seed = id) }, checked = rule.value?.get("userId").str == id) { onChange(rule.copy(value = jsonOf("type" to js("user"), "userId" to js(id)))) } }
            }
            "row" -> def.targetCollectionId?.let { target ->
                Candidates(store.database(state.collection!!.id), target, setOfNotNull(rule.value?.get("rowId").str)) { onChange(rule.copy(value = jsonOf("type" to js("row"), "rowId" to js(it.id)))) }
            }
        }
    }
}

// Properties

@Composable fun NewPropertySheet(state: DatabaseState, onClose: () -> Unit, onMake: (String, PropertyType, JsonObject?) -> Unit) {
    var type by remember { mutableStateOf<PropertyType?>(null) }
    var name by remember { mutableStateOf("") }
    fun title() = name.trim().ifEmpty { generateSequence(1) { it + 1 }.map { n -> type!!.label + if (n == 1) "" else " $n" }.first { t -> state.defs.none { it.name == t } } }
    when (type) {
        PropertyType.Relation -> return DatabasePicker("Link to a database", { type = null }) { onMake(title(), PropertyType.Relation, jsonOf("targetCollectionId" to js(it.id))) }
        PropertyType.Formula -> return FormulaSheet(state, null, "", { type = null }) { onMake(title(), PropertyType.Formula, jsonOf("formulaVersion" to js(1.0), "expression" to js(it))) }
        PropertyType.Rollup -> return RollupSheet(state, null, { type = null }) { onMake(title(), PropertyType.Rollup, it) }
        else -> Unit
    }
    Sheet(onClose, "New property") {
        Field(name, { name = it.take(100) }, "Property name", Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
        for (t in PropertyType.entries) if (t != PropertyType.Title && t != PropertyType.Unknown) MenuRow(t.label, iconOf(t)) {
            type = t
            when (t) {
                PropertyType.Relation, PropertyType.Formula, PropertyType.Rollup -> Unit
                PropertyType.Select, PropertyType.MultiSelect -> onMake(title(), t, jsonOf("options" to JsonArray(emptyList())))
                else -> onMake(title(), t, null)
            }
        }
    }
}

@Composable private fun DatabasePicker(title: String, onClose: () -> Unit, onPick: (CollectionRef) -> Unit) {
    val store = LocalStage.current.store
    var text by remember { mutableStateOf("") }
    var list by remember { mutableStateOf<List<CollectionRef>?>(null) }
    LaunchedEffect(text) { kotlinx.coroutines.delay(200); list = store.attempt { store.collections(text) } ?: list ?: emptyList() }
    Sheet(onClose, title) {
        Field(text, { text = it }, "Search databases", Modifier.padding(horizontal = 20.dp, vertical = 6.dp), icon = Icons.Search)
        list?.forEach { c -> MenuRow(c.title.ifEmpty { "New database" }, Icons.Database) { onPick(c) } } ?: Busy()
    }
}

/** Finds a database to show on a page. */
@Composable fun LinkDatabase(onClose: () -> Unit, onPick: (CollectionRef) -> Unit) = DatabasePicker("Show a database", onClose, onPick)

private val NUMBER_FORMATS = listOf("number" to "Number", "number_with_commas" to "Number with commas", "percent" to "Percent")

@Composable private fun PropertySheet(db: Database, state: DatabaseState, def: PropertyDef, view: ViewConfig, ui: DbUi, canEdit: Boolean, edit: ((ViewConfig) -> ViewConfig) -> Unit, run: (suspend () -> Unit) -> Unit) {
    val close = { ui.sheet = null }
    var part by remember { mutableStateOf<String?>(null) }
    var option by remember { mutableStateOf<SelectOption?>(null) }
    fun save(name: String = def.name, type: PropertyType = def.type, config: JsonObject = def.config) = run { db.saveProperty(def.id, name, type, config) }
    when (part) {
        "name" -> return Prompt("Rename property", def.name, "Save", onClose = { part = null }) { save(name = it) }
        "delete" -> return Confirm("Delete ${def.name}?", "Its values are deleted from every page of this database.", "Delete", { part = null }) { close(); run { db.deleteProperty(def.id) } }
        "formula" -> return FormulaSheet(state, def.id, def.expression, { part = null }) { part = null; save(config = def.config.with("expression" to js(it))) }
        "rollup" -> return RollupSheet(state, def.config, { part = null }) { part = null; save(config = it) }
        "option" -> return Prompt("New option", "", "Add", onClose = { part = null }) { name -> run { db.addOption(def.id, name) } }
        "type" -> return Sheet({ part = null }, "Property type") {
            for (t in PropertyType.entries) if (t !in setOf(PropertyType.Title, PropertyType.Unknown, PropertyType.Relation, PropertyType.Formula, PropertyType.Rollup)) MenuRow(t.label, iconOf(t), checked = t == def.type) {
                part = null
                if (t != def.type) save(type = t, config = if (t.hasOptions && t != PropertyType.Status) jsonOf("options" to JsonArray(def.options.map { it.toJson() })) else JsonObject(emptyMap()))
            }
        }
    }
    option?.let { o -> return OptionSheet(o, { option = null }, { run { db.saveOptions(def, def.options.filter { it.id != o.id }) }; option = null }) { next -> run { db.saveOptions(def, def.options.map { if (it.id == o.id) next else it }) }; option = next } }
    Sheet(close, def.name) {
        if (canEdit) {
            MenuRow("Rename", Icons.Compose) { part = "name" }
            if (def.type != PropertyType.Title && def.type != PropertyType.Unknown) MenuRow("Type", iconOf(def.type), def.type.label, enabled = def.type !in setOf(PropertyType.Relation, PropertyType.Formula, PropertyType.Rollup)) { part = "type" }
            if (def.type == PropertyType.Formula) MenuRow("Edit formula", Icons.Sigma) { part = "formula" }
            if (def.type == PropertyType.Rollup) MenuRow("Edit rollup", Icons.Search) { part = "rollup" }
            if (def.type == PropertyType.Relation) SwitchRow("Limit to one page", def.oneRelation) { on -> save(config = def.config.with("limit" to js(if (on) "one" else "no_limit"))) }
            if (def.type == PropertyType.Number) { Heading("Format"); for ((id, name) in NUMBER_FORMATS) MenuRow(name, checked = def.numberFormat == id) { save(config = def.config.with("format" to js(id))) } }
            if (def.type.hasOptions) {
                for (group in def.optionGroups(keepEmpty = true)) {
                    Heading(group.name ?: "Options")
                    for (o in group.options) MenuRow("", lead = { Pill(o, def.type == PropertyType.Status) }, trail = { Glyph(Icons.ChevronRight, "Edit", size = 14.dp, color = colors.text3) }) { option = o }
                }
                MenuRow("Add an option", Icons.Plus) { part = "option" }
            }
        }
        Rule(Modifier.padding(vertical = 6.dp))
        if (canEdit && def.type != PropertyType.Files) {
            MenuRow("Sort ascending", Icons.ArrowUp) { close(); edit { it.withSorts(listOf(Sort(def.id, false)) + it.sorts.filter { s -> s.propertyId != def.id }) } }
            MenuRow("Sort descending", Icons.ArrowDown) { close(); edit { it.withSorts(listOf(Sort(def.id, true)) + it.sorts.filter { s -> s.propertyId != def.id }) } }
        }
        if (canEdit && Operators.forProperty(def, state.schema).isNotEmpty()) MenuRow("Filter", Icons.Filter) { edit { v -> val f = v.filter ?: Filter.Group(false, emptyList()); v.withFilter(f.copy(filters = f.filters + Operators.freshRule(def, state.schema))) }; ui.sheet = DbSheet.Filters }
        if (canEdit && def.type != PropertyType.Title) {
            if (def.id in view.visible) MenuRow("Hide in this view", Icons.Close) { close(); edit { it.withVisible(it.visible - def.id) } }
            MenuRow("Delete property", Icons.Trash, danger = true) { part = "delete" }
        }
    }
}

@Composable private fun OptionSheet(option: SelectOption, onClose: () -> Unit, onDelete: () -> Unit, onChange: (SelectOption) -> Unit) {
    var renaming by remember { mutableStateOf(false) }
    if (renaming) return Prompt("Rename option", option.name, "Save", onClose = { renaming = false }) { onChange(option.copy(name = it.take(100))) }
    Sheet(onClose, option.name) {
        MenuRow("Rename", Icons.Compose) { renaming = true }
        MenuRow("Delete", Icons.Trash, danger = true, onClick = onDelete)
        Heading("Color")
        for (c in Database.OPTION_COLORS.sorted()) MenuRow(c.replaceFirstChar { it.uppercase() }, lead = { Box(Modifier.size(20.dp).clip(RoundedCornerShape(4.dp)).background(colors.tint(c).pill)) }, checked = c == option.color) { onChange(option.copy(color = c)) }
    }
}

@Composable private fun FormulaSheet(state: DatabaseState, self: String?, start: String, onClose: () -> Unit, onDone: (String) -> Unit) {
    var text by remember { mutableStateOf(formulaToDisplay(start) { state.schema[it]?.name }) }
    val stored = formulaFromDisplay(text) { name -> state.defs.find { it.name == name }?.id }
    val problem = if (text.isBlank()) null else try { parseFormula(stored); null } catch (e: FormulaException) { e.message }
    Sheet(onClose, "Formula", action = { PrimaryButton("Save", enabled = text.isNotBlank() && problem == null) { onDone(stored) } }) {
        Field(text, { text = it.take(1000) }, "prop(\"Price\") * 2", Modifier.padding(horizontal = 20.dp, vertical = 8.dp), single = false, focus = true)
        if (problem != null) T(problem, Modifier.padding(horizontal = 20.dp), 14, colors.danger)
        Heading("Properties")
        for (def in state.defs.filter { it.id != self && it.type != PropertyType.Files && it.type != PropertyType.Unknown }) MenuRow(def.name, iconOf(def.type)) { text += "prop(\"${def.name}\")" }
    }
}

@Composable private fun RollupSheet(state: DatabaseState, start: JsonObject?, onClose: () -> Unit, onDone: (JsonObject) -> Unit) {
    val store = LocalStage.current.store
    val relations = state.defs.filter { it.type == PropertyType.Relation }
    var relation by remember { mutableStateOf(start?.get("relationPropertyId").str ?: relations.singleOrNull()?.id) }
    var property by remember { mutableStateOf(start?.get("targetPropertyId").str) }
    val target = state.schema[relation]?.targetCollectionId?.let { store.database(it) }
    val targetState = target?.state?.collectAsStateWithLifecycle()?.value
    val chosen = targetState?.schema?.get(property)
    if (relations.isEmpty()) return Sheet(onClose, "Rollup") { Empty("A rollup reads pages linked by a relation. Add a relation property first.", Icons.ArrowUpRight) }
    if (relation == null) return Sheet(onClose, "Which relation?") { relations.forEach { r -> MenuRow(r.name, Icons.ArrowUpRight) { relation = r.id } } }
    if (chosen == null) return Sheet(onClose, "Which property?") {
        if (targetState?.loaded != true) Busy() else for (d in targetState.defs.filter { rollupFunctionsFor(it.type).isNotEmpty() }) MenuRow(d.name, iconOf(d.type)) { property = d.id }
    }
    Sheet(onClose, "Calculate ${chosen.name}") {
        for (f in rollupFunctionsFor(chosen.type)) MenuRow(ROLLUPS.getValue(f), checked = start?.get("function").str == f) {
            onDone((start ?: JsonObject(emptyMap())).with("rollupVersion" to js(1.0), "relationPropertyId" to js(relation!!), "targetPropertyId" to js(chosen.id), "function" to js(f)))
        }
    }
}

// Values

val NUMBERS = androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Decimal)

/** The sheet for changing one value of a row. */
@Composable fun ValueEditor(def: PropertyDef, value: JsonElement?, db: Database, state: DatabaseState, ctx: QueryContext, rowId: String, onClose: () -> Unit, onChange: (JsonElement?) -> Unit) {
    val store = LocalStage.current.store
    when (def.type) {
        PropertyType.Title, PropertyType.Text -> TextSheet(def.name, app.qotion.core.plainText(value), false, androidx.compose.foundation.text.KeyboardOptions(androidx.compose.ui.text.input.KeyboardCapitalization.Sentences), onClose) { onChange(app.qotion.core.richText(it)) }
        PropertyType.Url -> TextSheet(def.name, value.str.orEmpty(), true, androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Uri), onClose) { onChange(it.trim().ifEmpty { null }?.let(::js)) }
        PropertyType.Email -> TextSheet(def.name, value.str.orEmpty(), true, androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Email), onClose) { onChange(it.trim().ifEmpty { null }?.let(::js)) }
        PropertyType.Phone -> TextSheet(def.name, value.str.orEmpty(), true, androidx.compose.foundation.text.KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Phone), onClose) { onChange(it.trim().ifEmpty { null }?.let(::js)) }
        PropertyType.Number -> TextSheet(def.name, value.num?.let(::numberText).orEmpty(), true, NUMBERS, onClose, { it.isBlank() || app.qotion.core.parseNumberInput(it, def.numberFormat) != null }) { onChange(app.qotion.core.parseNumberInput(it, def.numberFormat)?.let(::js)) }
        PropertyType.Select, PropertyType.Status, PropertyType.MultiSelect -> OptionsSheet(def, value, db, onClose, onChange)
        PropertyType.Date -> DateSheet(def.name, app.qotion.core.parseDateValue(value), ctx, onClose) { onChange(it?.toJson()) }
        PropertyType.Person -> {
            val chosen = (value as? JsonArray).orEmpty().mapNotNull { it.str }
            Sheet(onClose, def.name) { ctx.people.forEach { (id, name) -> MenuRow(name, lead = { Avatar(name, seed = id) }, checked = id in chosen) { val next = if (id in chosen) chosen - id else chosen + id; onChange(if (next.isEmpty()) null else js(next)) } } }
        }
        PropertyType.Relation -> {
            val chosen = (value as? JsonArray).orEmpty().mapNotNull { it.str }
            Sheet(onClose, def.name) {
                for (id in chosen) MenuRow(state.related[id]?.title?.ifEmpty { "New page" } ?: "No access", lead = { PageIcon(state.related[id]?.icon) }, checked = true) { val next = chosen - id; onChange(if (next.isEmpty()) null else js(next)) }
                if (chosen.isNotEmpty()) Rule(Modifier.padding(vertical = 4.dp))
                def.targetCollectionId?.let { target -> Candidates(db, target, chosen.toSet(), hide = true) { ref -> onChange(js(if (def.oneRelation) listOf(ref.id) else chosen + ref.id)); if (def.oneRelation) onClose() } }
            }
        }
        PropertyType.Files -> FilesSheet(def, value, rowId, store, onClose, onChange)
        PropertyType.Checkbox -> LaunchedEffect(Unit) { onChange(js(value.bool != true)); onClose() }
        else -> LaunchedEffect(Unit) { onClose() }
    }
}

@Composable private fun Candidates(db: Database, target: String, chosen: Set<String>, hide: Boolean = false, onPick: (RelatedRef) -> Unit) {
    val store = LocalStage.current.store
    var text by remember { mutableStateOf("") }
    var list by remember { mutableStateOf<List<RelatedRef>?>(null) }
    LaunchedEffect(text) { kotlinx.coroutines.delay(150); list = store.attempt { db.candidates(target, text) } ?: list ?: emptyList() }
    Field(text, { text = it }, "Search pages", Modifier.padding(horizontal = 20.dp, vertical = 6.dp), icon = Icons.Search)
    list?.filter { !hide || it.id !in chosen }?.forEach { r -> MenuRow(r.title.ifEmpty { "New page" }, lead = { PageIcon(r.icon) }, checked = r.id in chosen) { onPick(r) } } ?: Busy()
}

@Composable private fun TextSheet(title: String, start: String, single: Boolean, keyboard: androidx.compose.foundation.text.KeyboardOptions, onClose: () -> Unit, valid: (String) -> Boolean = { true }, onDone: (String) -> Unit) {
    var text by remember { mutableStateOf(start) }
    // What was typed is kept however the sheet closes.
    val done = { if (text != start && valid(text)) onDone(text); onClose() }
    Sheet(done, title, action = { Chip("Done", true, onClick = done) }) {
        Field(text, { text = it }, "Empty", Modifier.padding(horizontal = 20.dp, vertical = 6.dp), single, keyboard, focus = true, onDone = if (single) done else null)
        if (!valid(text)) T("That isn't a number.", Modifier.padding(horizontal = 20.dp), 14, colors.danger)
    }
}

@Composable private fun OptionsSheet(def: PropertyDef, value: JsonElement?, db: Database, onClose: () -> Unit, onChange: (JsonElement?) -> Unit) {
    val store = LocalStage.current.store
    val many = def.type == PropertyType.MultiSelect
    var text by remember { mutableStateOf("") }
    val chosen = if (many) (value as? JsonArray).orEmpty().mapNotNull { it.str } else listOfNotNull(value.str)
    fun pick(id: String) {
        if (many) (if (id in chosen) chosen - id else chosen + id).let { onChange(if (it.isEmpty()) null else js(it)) }
        else { onChange(if (id in chosen && def.type != PropertyType.Status) null else js(id)); onClose() }
    }
    Sheet(onClose, def.name) {
        Field(text, { text = it }, if (def.type == PropertyType.Status) "Search" else "Search or create an option", Modifier.padding(horizontal = 20.dp, vertical = 6.dp))
        for (group in def.optionGroups()) {
            val list = group.options.filter { it.name.contains(text.trim(), true) }
            if (list.isEmpty()) continue
            group.name?.let { Heading(it) }
            for (o in list) MenuRow("", lead = { Pill(o, def.type == PropertyType.Status) }, checked = o.id in chosen) { pick(o.id) }
        }
        val name = text.trim()
        if (name.isNotEmpty() && def.type != PropertyType.Status && def.options.none { it.name.equals(name, true) }) MenuRow("Create “$name”", Icons.Plus) {
            text = ""
            store.scope.launch(Dispatchers.Main) { store.attempt { db.addOption(def.id, name) }?.let { pick(it.id) } }
        }
        if (chosen.isNotEmpty()) MenuRow("Clear", Icons.Close) { onChange(null); onClose() }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun DaySheet(title: String, start: LocalDate, onClose: () -> Unit, onDone: (LocalDate) -> Unit) {
    val picker = rememberDatePickerState(start.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    Sheet(onClose, title, action = { Chip("Done", true) { picker.selectedDateMillis?.let { onDone(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) } ?: onClose() } }) {
        DatePicker(picker, title = null, headline = null, showModeToggle = false, colors = DatePickerDefaults.colors(containerColor = colors.raised))
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun DateSheet(title: String, start: DateValue?, ctx: QueryContext, onClose: () -> Unit, onChange: (DateValue?) -> Unit) {
    val zone = app.qotion.core.zoneOf(start?.zone) ?: ctx.zone
    var value by remember { mutableStateOf(start) }
    var editingEnd by remember { mutableStateOf(false) }
    var pickingTime by remember { mutableStateOf(false) }
    fun set(next: DateValue?) { value = next; onChange(next) }
    val v = value
    fun hourOf(point: String?): Pair<Int, Int> = point?.takeIf { 'T' in it }?.let { Instant.parse(it).atZone(zone).let { t -> t.hour to t.minute } } ?: (9 to 0)
    fun point(day: LocalDate, like: String?): String = if (like != null && 'T' in like) hourOf(like).let { (h, m) -> app.qotion.core.zonedInstant(day, h, m, zone) } else day.toString()
    val shown = if (editingEnd) v?.end else v?.start
    if (pickingTime) {
        val (h, m) = hourOf(shown)
        val clock = rememberTimePickerState(h, m)
        return Sheet({ pickingTime = false }, "Time", action = {
            Chip("Done", true) {
                val day = (if (editingEnd) v?.endDay(zone) else v?.day(zone)) ?: ctx.today
                val at = app.qotion.core.zonedInstant(day, clock.hour, clock.minute, zone)
                set(if (editingEnd) v!!.copy(end = maxOf(at, v.start)) else v!!.copy(start = at, end = v.end?.let { maxOf(it, at) }))
                pickingTime = false
            }
        }) { Box(Modifier.fillMaxWidth().padding(12.dp), Alignment.Center) { TimePicker(clock) } }
    }
    val day = shown?.let { DateValue(it).day(zone) }
    val picker = rememberDatePickerState(day?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli(), (day ?: ctx.today).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli())
    LaunchedEffect(editingEnd) { picker.selectedDateMillis = day?.atStartOfDay(ZoneOffset.UTC)?.toInstant()?.toEpochMilli() }
    LaunchedEffect(picker.selectedDateMillis) {
        val picked = picker.selectedDateMillis?.let { Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate() } ?: return@LaunchedEffect
        if (picked == day) return@LaunchedEffect
        val at = point(picked, shown ?: v?.start)
        set(when {
            v == null -> DateValue(at)
            editingEnd -> if (at < v.start) v.copy(start = at, end = v.start) else v.copy(end = at)
            else -> v.copy(start = at, end = v.end?.let { maxOf(it, at) })
        })
    }
    Sheet(onClose, title, action = { Chip("Done", true, onClick = onClose) }) {
        if (v?.end != null) Row(Modifier.padding(horizontal = 20.dp, vertical = 4.dp), Arrangement.spacedBy(8.dp)) {
            Chip("Start: " + formatDate(DateValue(v.start, zone = v.zone), ctx.zone), !editingEnd) { editingEnd = false }
            Chip("End: " + formatDate(DateValue(v.end!!, zone = v.zone), ctx.zone), editingEnd) { editingEnd = true }
        }
        DatePicker(picker, title = null, headline = null, showModeToggle = false, colors = DatePickerDefaults.colors(containerColor = colors.raised))
        if (v != null) {
            SwitchRow("End date", v.end != null) { on -> editingEnd = on; set(if (on) v.copy(end = v.start) else v.copy(end = null)) }
            SwitchRow("Include time", v.hasTime) { on ->
                set(if (on) DateValue(app.qotion.core.zonedInstant(v.day(zone), 9, 0, zone), v.endDay(zone)?.let { app.qotion.core.zonedInstant(it, 9, 0, zone) }) else DateValue(v.day(zone).toString(), v.endDay(zone)?.toString()))
            }
            if (v.hasTime) MenuRow("Time", Icons.Clock, hourOf(shown).let { (h, m) -> java.time.LocalTime.of(h, m).format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT)) }) { pickingTime = true }
            MenuRow("Clear", Icons.Close) { set(null); onClose() }
        }
    }
}
