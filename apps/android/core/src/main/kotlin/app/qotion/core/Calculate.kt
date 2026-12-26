package app.qotion.core

import kotlinx.serialization.json.JsonElement
import java.time.ZoneId
import kotlin.math.floor

/** The totals under a table column. */
object Calculate {
    val labels: Map<String, String> = linkedMapOf(
        "count_all" to "Count all", "count_values" to "Count values", "count_unique" to "Count unique", "count_empty" to "Count empty",
        "count_not_empty" to "Count not empty", "percent_empty" to "Percent empty", "percent_not_empty" to "Percent not empty", "sum" to "Sum",
        "average" to "Average", "median" to "Median", "min" to "Min", "max" to "Max", "range" to "Range", "earliest" to "Earliest date",
        "latest" to "Latest date", "checked" to "Checked", "unchecked" to "Unchecked", "percent_checked" to "Percent checked",
    )
    private val COMMON = listOf("count_all", "count_values", "count_unique", "count_empty", "count_not_empty", "percent_empty", "percent_not_empty")
    private val MATH = listOf("sum", "average", "median", "min", "max", "range")
    private val DATES = listOf("earliest", "latest")

    fun choicesFor(def: PropertyDef): List<String> = when {
        def.type == PropertyType.Checkbox -> listOf("count_all", "checked", "unchecked", "percent_checked")
        def.type == PropertyType.Number -> COMMON + MATH
        def.type == PropertyType.Date || def.type.isTime -> COMMON + DATES
        def.type == PropertyType.Rollup -> when (rollupKind(def.rollupFunction)) { "number" -> COMMON + MATH; "date" -> COMMON + DATES; else -> COMMON }
        else -> COMMON
    }

    private fun percent(part: Int, total: Int) = "${if (total == 0) 0 else floor(part * 100.0 / total + 0.5).toInt()}%"

    fun run(kind: String, def: PropertyDef, values: List<JsonElement?>, zone: ZoneId): String {
        val filled = values.filter { !isEmptyValue(def, it) }
        val total = values.size
        val checked = values.count { it.bool == true }
        val plain = if (def.type == PropertyType.Rollup) filled.map(::rollupPlain) else filled
        val picks by lazy { if (def.type == PropertyType.MultiSelect || def.type == PropertyType.Person) filled.flatMap { it.list.orEmpty() } else filled }
        return when (kind) {
            "count_all" -> "$total"
            "count_values" -> "${picks.size}"
            "count_unique" -> "${picks.map { it.toString() }.toSet().size}"
            "count_empty" -> "${total - filled.size}"
            "count_not_empty" -> "${filled.size}"
            "percent_empty" -> percent(total - filled.size, total)
            "percent_not_empty" -> percent(filled.size, total)
            "checked" -> "$checked"
            "unchecked" -> "${total - checked}"
            "percent_checked" -> percent(checked, total)
            "earliest" -> formatDate(plain.mapNotNull(::parseDateValue).minByOrNull { it.start }, zone)
            "latest" -> formatDate(plain.mapNotNull(::parseDateValue).maxByOrNull { it.start }, zone)
            else -> math(kind, plain.mapNotNull { it.num }.sorted())
        }
    }

    private fun math(kind: String, n: List<Double>): String {
        if (n.isEmpty()) return ""
        val middle = n.size / 2
        val result = when (kind) {
            "sum" -> n.sum()
            "average" -> n.sum() / n.size
            "median" -> if (n.size % 2 == 1) n[middle] else (n[middle - 1] + n[middle]) / 2
            "min" -> n.first()
            "max" -> n.last()
            "range" -> n.last() - n.first()
            else -> return ""
        }
        return numberText(floor(result * 100 + 0.5) / 100)
    }
}
