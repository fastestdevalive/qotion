package app.qotion.core

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

enum class ViewType(val key: String, val label: String) {
    Table("table", "Table"), Board("board", "Board"), Calendar("calendar", "Calendar"), List("list", "List"), Unknown("unknown", "View");

    companion object { fun of(key: String?) = entries.find { it.key == key } ?: Unknown }
}

data class Sort(val propertyId: String, val descending: Boolean) {
    fun toJson() = jsonOf("propertyId" to js(propertyId), "direction" to js(if (descending) "descending" else "ascending"))
}

data class Grouping(val propertyId: String, val hideEmpty: Boolean, val sort: String)

/** A filter tree. A node this version cannot read is kept as it is and matches every row. */
sealed interface Filter {
    fun toJson(): JsonElement

    data class Group(val any: Boolean, val filters: List<Filter>) : Filter {
        override fun toJson() = jsonOf("type" to js("group"), "operator" to js(if (any) "or" else "and"), "filters" to JsonArray(filters.map { it.toJson() }))
    }

    /** [value] is the stored `{type, …}` value; null while the person has not picked one. */
    data class Rule(val propertyId: String, val operator: String, val value: JsonObject? = null) : Filter {
        override fun toJson() = jsonOf("type" to js("property"), "propertyId" to js(propertyId), "operator" to js(operator), "value" to value)
    }

    data class Unreadable(val raw: JsonElement) : Filter {
        override fun toJson() = raw
    }

    companion object {
        fun of(raw: JsonElement): Filter {
            val o = raw.obj ?: return Unreadable(raw)
            return when (o["type"].str) {
                "group" -> {
                    val any = when (o["operator"].str) { "or" -> true; "and" -> false; else -> return Unreadable(raw) }
                    Group(any, (o["filters"].list ?: return Unreadable(raw)).map(::of))
                }
                "property" -> {
                    val id = o["propertyId"].str ?: return Unreadable(raw)
                    val op = o["operator"].str?.takeIf { it in Operators.known } ?: return Unreadable(raw)
                    val value = o["value"].orNull()
                    if (value != null && (value.obj == null || value.obj!!["type"].str !in VALUE_TYPES)) return Unreadable(raw)
                    Rule(id, op, value.obj)
                }
                else -> Unreadable(raw)
            }
        }

        private val VALUE_TYPES = setOf("exact", "relative", "range", "option", "status_group", "user", "me", "row")
    }
}

/**
 * A saved view. It wraps the stored document and changes single members of it, so settings written by a newer Qotion
 * survive an edit from this app.
 */
@JvmInline
value class ViewConfig(val doc: JsonObject) {
    val id: String get() = doc["id"].str.orEmpty()
    val name: String get() = doc["name"].str.orEmpty()
    val type: ViewType get() = ViewType.of(doc["type"].str)
    val visible: List<String> get() = doc["visible"].strings
    val sorts: List<Sort> get() = doc["sorts"].list.orEmpty().mapNotNull { s -> s.obj?.get("propertyId").str?.let { Sort(it, s.obj!!["direction"].str == "descending") } }
    val filter: Filter.Group? get() = doc["filter"].orNull()?.let { raw -> Filter.of(raw).let { it as? Filter.Group ?: Filter.Group(false, listOf(it)) } }
    val group: Grouping? get() = doc["group"].obj?.let { g -> g["propertyId"].str?.let { Grouping(it, g["hideEmpty"].bool == true, g["sort"].str ?: "manual") } }
    val calendarBy: String? get() = doc["calendarBy"].str
    val colorColumns: Boolean get() = doc["colorColumns"].bool == true
    val cardPreview: String get() = doc["cardPreview"].obj?.get("type").str ?: "none"
    val cardPreviewProperty: String? get() = doc["cardPreview"].obj?.get("propertyId").str
    val quickFilters: List<QuickFilter> get() = doc["quickFilters"].list.orEmpty().mapNotNull { raw ->
        val q = raw.obj ?: return@mapNotNull null
        QuickFilter(q["id"].str ?: return@mapNotNull null, q["propertyId"].str ?: return@mapNotNull null, q["operator"].str?.takeIf { it == "enum_is" || it == "status_is_group" } ?: return@mapNotNull null)
    }
    fun width(propertyId: String): Int? = doc["widths"].obj?.get(propertyId).num?.toInt()
    fun calculation(propertyId: String): String? = doc["calculations"].obj?.get(propertyId).str

    fun with(vararg changes: Pair<String, JsonElement?>) = ViewConfig(doc.with(*changes))
    fun withFilter(filter: Filter.Group?) = with("filter" to filter?.takeIf { it.filters.isNotEmpty() }?.toJson())
    fun withSorts(sorts: List<Sort>): ViewConfig {
        val stored = doc["sorts"].list.orEmpty().associateBy { it.obj?.get("propertyId").str }
        return with("sorts" to JsonArray(sorts.map { s -> stored[s.propertyId].obj?.with(*s.toJson().toList().toTypedArray()) ?: s.toJson() }))
    }
    fun withVisible(ids: List<String>) = with("visible" to js(ids))
    fun withGroup(propertyId: String?): ViewConfig = with(
        "group" to propertyId?.let { jsonOf("propertyId" to js(it), "hideEmpty" to js(group?.hideEmpty ?: false), "sort" to js("manual")) },
    )
    fun withCalculation(propertyId: String, kind: String?): ViewConfig =
        with("calculations" to (doc["calculations"].obj ?: JsonObject(emptyMap())).with(propertyId to kind?.let(::js)))
    fun withWidth(propertyId: String, width: Int): ViewConfig =
        with("widths" to (doc["widths"].obj ?: JsonObject(emptyMap())).with(propertyId to js(width.toDouble())))
}

data class QuickFilter(val id: String, val propertyId: String, val operator: String)
