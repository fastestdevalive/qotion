package app.qotion.core

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.LocalDate
import java.time.ZoneId

/** What the query engine reads of a database row. */
interface QueryRow {
    val id: String
    val createdAt: String
    val createdBy: String?
    val editedAt: String?
    val editedBy: String?
    val props: Map<String, JsonElement>
    /** Rollup values the server worked out for this viewer. */
    val rollups: Map<String, JsonElement>
}

data class RowGroup<R>(
    /** The option id, `v:<value>` for other types, or `__empty`. */
    val key: String,
    val label: String,
    val option: SelectOption? = null,
    /** What a new row of this group holds in the grouped property; null for "no value". */
    val value: JsonElement? = null,
    val rows: List<R>,
)

private fun formulaJson(v: FormulaValue): JsonElement = when (v) {
    is Double -> if (v.isFinite()) js(v) else JsonPrimitive(v)
    is String -> js(v)
    is Boolean -> js(v)
    else -> JsonNull
}

private class CellReader(private val row: QueryRow, private val schema: Schema) {
    private val open = HashSet<String>()
    private val done = HashMap<String, JsonElement?>()
    private val budget = FormulaBudget()

    fun read(id: String): JsonElement? {
        if (id in done) return done[id]
        val def = schema[id]
        return when (def?.type) {
            PropertyType.Formula -> {
                if (!open.add(id)) return null
                try {
                    if (def.config["formulaVersion"].num != 1.0) return null
                    formulaJson(evaluateFormula(parseFormula(def.expression), budget, ::input)).orNull().also { done[id] = it }
                } catch (_: FormulaException) {
                    done[id] = null
                    null
                } finally {
                    open.remove(id)
                }
            }
            PropertyType.CreatedTime -> jsonOf("start" to js(row.createdAt))
            PropertyType.LastEditedTime -> jsonOf("start" to js(row.editedAt ?: row.createdAt))
            PropertyType.CreatedBy -> row.createdBy?.let(::js)
            PropertyType.LastEditedBy -> (row.editedBy ?: row.createdBy)?.let(::js)
            PropertyType.Rollup -> row.rollups[id].orNull()
            else -> row.props[id].orNull()
        }
    }

    /** What a formula sees of another property: options by name, dates by their start, no bare ids. */
    private fun input(id: String): FormulaValue {
        val raw = read(id)
        val def = schema[id]
        return when (def?.type) {
            PropertyType.Person, PropertyType.Relation, PropertyType.CreatedBy, PropertyType.LastEditedBy -> null
            PropertyType.Select, PropertyType.Status -> def.option(raw.str)?.name
            PropertyType.MultiSelect -> def.picked(raw).joinToString(", ") { it.name }
            PropertyType.Rollup -> {
                val r = raw.obj
                when (r?.get("kind").str) {
                    "list" -> r?.get("items").strings.joinToString(", ")
                    "number" -> r?.get("value").num
                    "date" -> parseDateValue(r?.get("value"))?.start
                    else -> null
                }
            }
            else -> when {
                raw == null -> null
                raw is JsonPrimitive -> raw.str ?: raw.num ?: raw.bool
                raw is JsonObject -> parseDateValue(raw)?.start
                else -> plainText(raw)
            }
        }
    }
}

/** A row's value for one property, formulas and created/edited values included. Null when there is none. */
fun cellValue(row: QueryRow, id: String, schema: Schema): JsonElement? = CellReader(row, schema).read(id)

/** A rule naming an option the property no longer has: it filters nothing. */
fun isStaleOptionRule(rule: Filter.Rule, def: PropertyDef?): Boolean {
    if (def == null || !def.type.hasOptions || !(rule.operator.startsWith("enum_") || rule.operator.startsWith("status_"))) return false
    val value = rule.value ?: return false
    val target = when (value["type"].str) { "option" -> value["optionId"].str; "exact" -> exactText(value["value"]); else -> null } ?: return false
    return def.option(target) == null
}

/** A rule on a deleted property, or a group of only such rules: kept, because undo brings the property back, but ignored. */
fun isOrphan(node: Filter, schema: Schema): Boolean = when (node) {
    is Filter.Unreadable -> false
    is Filter.Rule -> node.propertyId !in schema
    is Filter.Group -> node.filters.isNotEmpty() && node.filters.all { isOrphan(it, schema) }
}

private fun exactText(v: JsonElement?): String = v.str ?: v.num?.let(::numberText) ?: v.bool?.toString() ?: ""

private class Matcher(private val schema: Schema, private val ctx: QueryContext) {
    fun matches(row: QueryRow, node: Filter): Boolean = when (node) {
        is Filter.Unreadable -> true
        is Filter.Rule -> rule(row, node)
        is Filter.Group -> {
            val live = node.filters.filter { !isOrphan(it, schema) }
            when {
                live.isEmpty() -> true
                node.any -> choices(live).any { matches(row, it) }
                else -> live.all { matches(row, it) }
            }
        }
    }

    /** In "Status is A or B", a deleted option drops out instead of matching everything. */
    private fun choices(filters: List<Filter>): List<Filter> {
        val first = filters.first() as? Filter.Rule ?: return filters
        if (!filters.all { it is Filter.Rule && it.operator == "enum_is" && it.propertyId == first.propertyId }) return filters
        return filters.filter { !isStaleOptionRule(it as Filter.Rule, schema[it.propertyId]) }.ifEmpty { filters }
    }

    private fun rule(row: QueryRow, rule: Filter.Rule): Boolean {
        val def = schema[rule.propertyId]
        if (def?.type == PropertyType.Unknown || isStaleOptionRule(rule, def)) return true
        val raw = cellValue(row, rule.propertyId, schema)
        val op = rule.operator
        if (op == "is_empty" || op == "is_not_empty") return (def?.let { isEmptyValue(it, raw) } ?: (raw == null || raw.str == "")) == (op == "is_empty")
        val v = if (def?.type == PropertyType.Rollup) rollupPlain(raw) else raw
        val value = rule.value
        val kind = value?.get("type").str
        return when (op.substringBefore('_')) {
            "date" -> date(v, op, value, kind)
            "status" -> {
                val hit = when (kind) {
                    "status_group" -> def?.statusGroupOf(v.str)?.id == value?.get("groupId").str
                    "option" -> v.str == value?.get("optionId").str
                    "exact" -> v.str != null && v.str == value?.get("value").str
                    else -> return true
                }
                if (op == "status_is_not") !hit else hit
            }
            "enum" -> {
                val target = when (kind) { "option" -> value?.get("optionId").str; "exact" -> value?.get("value").str; else -> return true }
                val hit = target != null && (if (v.list != null) target in v.strings else v.str == target)
                if (op == "enum_is") hit else !hit
            }
            "person" -> {
                val target = when (kind) { "user" -> value?.get("userId").str; "me" -> ctx.me; else -> return true }
                val hit = target != null && (if (v.list != null) target in v.strings else v.str == target)
                if (op == "person_is") hit else !hit
            }
            "relation" -> {
                if (kind != "row") return true
                (value?.get("rowId").str in v.strings) == (op == "relation_contains")
            }
            "checkbox" -> if (kind != "exact") true else ((v.bool == true) == truthy(value?.get("value"))) == (op == "checkbox_is")
            "string" -> if (kind != "exact") true else string(plainText(v), op, exactText(value?.get("value")))
            "number" -> if (kind != "exact") true else number(v.num, op, value?.get("value"))
            else -> true
        }
    }

    private fun truthy(v: JsonElement?): Boolean = v.bool ?: v.num?.let { it != 0.0 } ?: !v.str.isNullOrEmpty()

    private fun string(text: String, op: String, wanted: String): Boolean {
        if (wanted.isEmpty()) return true
        val s = text.lowercase()
        val t = wanted.lowercase()
        return when (op) {
            "string_is" -> s == t
            "string_is_not" -> s != t
            "string_contains" -> t in s
            "string_does_not_contain" -> t !in s
            "string_starts_with" -> s.startsWith(t)
            else -> s.endsWith(t)
        }
    }

    private fun number(n: Double?, op: String, wanted: JsonElement?): Boolean {
        val t = wanted.num ?: wanted.str?.trim()?.let { if (it.isEmpty()) 0.0 else it.toDoubleOrNull() } ?: Double.NaN
        if (n == null) return false
        return when (op) {
            "number_equals" -> n == t
            "number_does_not_equal" -> n != t
            "number_greater_than" -> n > t
            "number_greater_than_or_equal_to" -> n >= t
            "number_less_than" -> n < t
            else -> n <= t
        }
    }

    private fun date(v: JsonElement?, op: String, value: JsonObject?, kind: String?): Boolean {
        if (op == "date_is_within") {
            val range = (if (kind == "range") RelativeRange.of(value?.get("value").str) else null) ?: return true
            return parseDateValue(v)?.day(ctx.zone)?.let { it in range.resolve(ctx) } ?: false
        }
        val target: LocalDate = when (kind) {
            "relative" -> RelativeDay.of(value?.get("value").str)?.resolve(ctx.today)
            "exact" -> exactDay(exactText(value?.get("value")))
            else -> null
        } ?: return true
        val day = parseDateValue(v)?.day(ctx.zone) ?: return false
        return when (op) {
            "date_is" -> day == target
            "date_is_before" -> day < target
            "date_is_after" -> day > target
            "date_is_on_or_before" -> day <= target
            else -> day >= target
        }
    }

    private fun exactDay(raw: String): LocalDate? =
        parseDateValue(jsonOf("start" to js(raw)))?.day(ctx.zone) ?: runCatching { LocalDate.parse(raw.take(10)) }.getOrNull()
}

fun matchesFilter(row: QueryRow, filter: Filter?, schema: Schema, ctx: QueryContext): Boolean = filter == null || Matcher(schema, ctx).matches(row, filter)

/** Chip choices as a filter: each chip matches any of its picked values, and every chip must match. */
fun quickFilterGroup(quickFilters: List<QuickFilter>, picked: Map<String, List<String>>): Filter.Group = Filter.Group(
    any = false,
    filters = quickFilters.mapNotNull { q ->
        val rules = picked[q.id].orEmpty().map { value ->
            if (q.operator == "status_is_group") Filter.Rule(q.propertyId, "status_is_group", jsonOf("type" to js("status_group"), "groupId" to js(value)))
            else Filter.Rule(q.propertyId, "enum_is", jsonOf("type" to js("option"), "optionId" to js(value)))
        }
        if (rules.isEmpty()) null else Filter.Group(any = true, filters = rules)
    },
)

fun matchesSearch(row: QueryRow, search: String, schema: Schema): Boolean {
    val needle = search.trim().lowercase()
    if (needle.isEmpty()) return true
    return schema.values.any { def ->
        val raw = cellValue(row, def.id, schema)
        when (def.type) {
            PropertyType.Title, PropertyType.Text -> needle in plainText(raw).lowercase()
            PropertyType.Files -> needle in filesOf(raw).joinToString(", ") { it.name }.lowercase()
            PropertyType.MultiSelect -> def.picked(raw).any { needle in it.name.lowercase() }
            PropertyType.Select, PropertyType.Status -> def.option(raw.str)?.name?.lowercase()?.contains(needle) == true
            PropertyType.Url, PropertyType.Email, PropertyType.Phone -> raw.str?.lowercase()?.contains(needle) == true
            else -> false
        }
    }
}

fun <R : QueryRow> sortRows(rows: List<R>, sorts: List<Sort>, schema: Schema, names: Names): List<R> {
    val active = sorts.mapNotNull { s -> schema[s.propertyId]?.let { it to s.descending } }
    if (active.isEmpty()) return rows
    // Values are read once per row: a formula in the comparison itself would run many times.
    val keyed = rows.map { row -> row to active.map { (def, _) -> cellValue(row, def.id, schema) } }
    return keyed.sortedWith { x, y ->
        active.indices.firstNotNullOfOrNull { i ->
            val (def, descending) = active[i]
            compareValues(def, x.second[i], y.second[i], names, descending).takeIf { it != 0 }
        } ?: 0
    }.map { it.first }
}

/** The rows a view shows, in its order: filter, chips, search, then sort. */
fun <R : QueryRow> runQuery(
    rows: List<R>, schema: Schema, ctx: QueryContext, filter: Filter.Group? = null, quick: Filter.Group? = null, search: String = "", sorts: List<Sort> = emptyList(),
): List<R> {
    val matcher = Matcher(schema, ctx)
    val kept = rows.filter { r -> (filter == null || matcher.matches(r, filter)) && (quick == null || matcher.matches(r, quick)) && matchesSearch(r, search, schema) }
    return sortRows(kept, sorts, schema, Names(ctx.people, ctx.related))
}

val GROUPABLE: Set<PropertyType> = setOf(
    PropertyType.Select, PropertyType.Status, PropertyType.Number, PropertyType.Checkbox, PropertyType.Text, PropertyType.Url, PropertyType.Email, PropertyType.Phone, PropertyType.Date,
)

private class Bucket(val key: String, val label: String, val value: JsonElement, val order: Comparable<*>)

private fun bucketOf(type: PropertyType, v: JsonElement?, zone: ZoneId): Bucket? {
    if (type == PropertyType.Checkbox) return (v.bool == true).let { Bucket("v:$it", if (it) "Checked" else "Unchecked", js(it), if (it) 1.0 else 0.0) }
    v ?: return null
    return when (type) {
        PropertyType.Number -> v.num?.let { Bucket("v:${numberText(it)}", numberText(it), v, it) }
        PropertyType.Date -> parseDateValue(v)?.let { date ->
            val day = if (date.hasTime) java.time.Instant.parse(date.start).atZone(zone).toLocalDate() else LocalDate.parse(date.start)
            val value = DateValue(day.toString())
            Bucket("v:$day", formatDate(value, zone), value.toJson(), day.toString())
        }
        else -> plainText(v).takeIf { it.isNotEmpty() }?.let { Bucket("v:$it", it, v, it) }
    }
}

/** Splits rows by a property. Rows with no value keep a group of their own, so a board never loses cards. */
fun <R : QueryRow> groupRows(rows: List<R>, group: Grouping, schema: Schema, zone: ZoneId): List<RowGroup<R>> {
    val def = schema[group.propertyId]
    val noValue = "No ${def?.name ?: "value"}"
    if (def != null && !def.type.hasOptions && def.type in GROUPABLE) {
        val found = LinkedHashMap<String, Pair<Bucket, MutableList<R>>>()
        fun at(b: Bucket) = found.getOrPut(b.key) { b to ArrayList() }.second
        if (def.type == PropertyType.Checkbox) for (on in listOf(false, true)) at(bucketOf(def.type, js(on), zone)!!)
        val empty = ArrayList<R>()
        for (r in rows) (bucketOf(def.type, cellValue(r, def.id, schema), zone)?.let(::at) ?: empty).add(r)
        val order = Comparator<Pair<Bucket, MutableList<R>>> { a, b ->
            val x = a.first.order
            val y = b.first.order
            if (x is Double && y is Double) x.compareTo(y) else compareText(x.toString(), y.toString())
        }
        val sorted = found.values.sortedWith(if (group.sort == "descending") order.reversed() else order)
        val groups = sorted.map { (b, list) -> RowGroup(b.key, b.label, value = b.value, rows = list) }
        val all = if (empty.isEmpty()) groups else listOf(RowGroup<R>("__empty", noValue, rows = empty)) + groups
        return if (group.hideEmpty) all.filter { it.rows.isNotEmpty() } else all
    }
    val options = def?.options.orEmpty().let { if (group.sort == "descending") it.reversed() else it }
    val buckets = options.associate { it.id to ArrayList<R>() }
    val empty = ArrayList<R>()
    for (r in rows) (buckets[cellValue(r, group.propertyId, schema).str] ?: empty).add(r)
    val groups = options.map { RowGroup(it.id, it.name, it, js(it.id), buckets.getValue(it.id)) }
    return (listOf(RowGroup<R>("__empty", noValue, rows = empty)) + groups).filter { it.rows.isNotEmpty() || (!group.hideEmpty && it.key != "__empty") }
}

/** The values that make a new row show up under a filter. */
fun defaultsFromFilter(filter: Filter.Group?, schema: Schema, ctx: QueryContext, under: Map<String, JsonElement> = emptyMap(), over: Map<String, JsonElement> = emptyMap()): Map<String, JsonElement> {
    filter ?: return emptyMap()
    val maker = NewRowDefaults(schema, ctx)
    val check = maker.fillable(filter)
    val matcher = Matcher(schema, ctx)
    return maker.candidates(filter).firstOrNull { props -> check == null || matcher.matches(DraftRow(under + props + over, instantText(ctx.now)), check) } ?: maker.certain(filter)
}

private class DraftRow(override val props: Map<String, JsonElement>, override val createdAt: String) : QueryRow {
    override val id = "00000000-0000-4000-8000-000000000000"
    override val createdBy = null
    override val editedAt = null
    override val editedBy = null
    override val rollups = emptyMap<String, JsonElement>()
}

private class NewRowDefaults(private val schema: Schema, private val ctx: QueryContext) {
    private fun of(rule: Filter.Rule): JsonElement? {
        val def = schema[rule.propertyId] ?: return null
        val value = rule.value ?: return null
        if (def.type.computed || isStaleOptionRule(rule, def)) return null
        val kind = value["type"].str
        return when (rule.operator) {
            "enum_is" -> {
                val picked = when (kind) { "option" -> value["optionId"].str; "exact" -> exactText(value["value"]); else -> null } ?: return null
                if (def.type == PropertyType.MultiSelect) js(listOf(picked)) else js(picked)
            }
            "status_is" -> if (kind == "option") value["optionId"] else null
            "checkbox_is" -> if (kind == "exact") js(value["value"].bool ?: !value["value"].str.isNullOrEmpty()) else null
            "date_is", "date_is_on_or_after" -> if (kind == "relative") RelativeDay.of(value["value"].str)?.let { DateValue(it.resolve(ctx.today).toString()).toJson() } else null
            else -> null
        }
    }

    /** The values every match needs; the first value of a property wins. */
    fun certain(node: Filter): Map<String, JsonElement> = when (node) {
        is Filter.Unreadable -> emptyMap()
        is Filter.Rule -> of(node)?.let { mapOf(node.propertyId to it) }.orEmpty()
        is Filter.Group -> if (node.any && node.filters.size != 1) emptyMap() else node.filters.fold(emptyMap()) { out, c -> certain(c) + out }
    }

    fun candidates(node: Filter): List<Map<String, JsonElement>> = when {
        node !is Filter.Group -> listOf(certain(node))
        node.any -> node.filters.flatMap(::candidates).filter { it.isNotEmpty() }.take(64).ifEmpty { listOf(emptyMap()) }
        else -> node.filters.fold(listOf(emptyMap())) { out, c -> candidates(c).let { next -> out.flatMap { a -> next.map { b -> b + a } }.take(64) } }
    }

    fun fillable(node: Filter): Filter? = when (node) {
        is Filter.Unreadable -> node
        is Filter.Rule -> if (of(node) == null) null else node
        is Filter.Group -> node.filters.mapNotNull(::fillable).let { if (it.isEmpty() && node.filters.isNotEmpty()) null else node.copy(filters = it) }
    }
}
